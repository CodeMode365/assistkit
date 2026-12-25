import { ConflictError, NotFoundError, createId } from "@assistkit/server";
import type {
  ConversationRecord,
  ConversationStore,
  CreateConversationInput,
  GetMessagesOptions,
  ListOptions,
  MemoryFact,
  MemoryStore,
  MessageUpdate,
  NewMessage,
  Page,
  Scope,
  StoredMessage,
  UpdateConversationPatch,
} from "@assistkit/server";
import {
  assertId,
  assertScope,
  buildConversation,
  buildFact,
  buildMessage,
  clampLimit,
  decodeCursor,
  DEFAULT_MAX_FACTS,
  encodeCursor,
  guard,
  prepareMessages,
  sqlIdentifier,
  storageError,
  toJson,
  type ConversationRow,
} from "./shared.js";

/** The part of `pg.Pool` (or any compatible client, such as `@neondatabase/serverless`) the store uses. */
export interface PostgresClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

export interface PostgresStoreOptions {
  /** A pool or client. The store never closes it unless `closeClient` is set. */
  readonly client: PostgresClient & { end?: () => Promise<void> };
  /** Database schema. Default "public". */
  readonly schema?: string | undefined;
  /** Table name prefix. Default "assistkit_". */
  readonly tablePrefix?: string | undefined;
  /** Create tables and indexes in `initialize()` (idempotent, non-destructive). Default true. */
  readonly migrate?: boolean | undefined;
  /** Facts kept per user; older ones are deleted. Default 200. */
  readonly maxFactsPerScope?: number | undefined;
  /** Call `client.end()` in `close()`. Default false. */
  readonly closeClient?: boolean | undefined;
}

function tables(options: { schema?: string | undefined; tablePrefix?: string | undefined }) {
  const schema = sqlIdentifier(options.schema ?? "public", "schema");
  const prefix = sqlIdentifier(options.tablePrefix ?? "assistkit_", "tablePrefix");
  const name = (table: string) => `"${schema}"."${prefix}${table}"`;
  return { schema, prefix, conversations: name("conversations"), messages: name("messages"), facts: name("facts") };
}

/**
 * DDL for the PostgreSQL store. `initialize()` runs it unless `migrate: false`; export it into your
 * own migration tool otherwise. Every statement is idempotent.
 */
export function postgresSchema(options: { schema?: string; tablePrefix?: string } = {}): string {
  const t = tables(options);
  return `
CREATE TABLE IF NOT EXISTS ${t.conversations} (
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  id text NOT NULL,
  title text,
  metadata jsonb,
  summary jsonb,
  pending jsonb,
  last_seq integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id, id)
);
CREATE INDEX IF NOT EXISTS "${t.prefix}conversations_recent" ON ${t.conversations} (tenant_id, user_id, updated_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS ${t.messages} (
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  conversation_id text NOT NULL,
  seq integer NOT NULL,
  id text NOT NULL,
  role text NOT NULL,
  content text NOT NULL,
  extras jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id, conversation_id, seq),
  FOREIGN KEY (tenant_id, user_id, conversation_id) REFERENCES ${t.conversations} (tenant_id, user_id, id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ${t.facts} (
  position bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  id text NOT NULL,
  content text NOT NULL,
  metadata jsonb,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, user_id, id)
);
CREATE INDEX IF NOT EXISTS "${t.prefix}facts_recent" ON ${t.facts} (tenant_id, user_id, position DESC);
`;
}

const CONVERSATION_COLUMNS = "id, title, metadata, summary, pending, last_seq, created_at, updated_at";

function conversationRow(row: Record<string, unknown>): ConversationRow {
  return {
    id: String(row["id"]),
    title: row["title"],
    metadata: row["metadata"],
    summary: row["summary"],
    pending: row["pending"],
    lastSeq: row["last_seq"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
  };
}

function messageRow(row: Record<string, unknown>): StoredMessage {
  return buildMessage({
    seq: Number(row["seq"]),
    id: String(row["id"]),
    role: String(row["role"]),
    content: String(row["content"]),
    createdAt: row["created_at"],
    extras: row["extras"],
  });
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505";
}

/**
 * Conversation and long-term memory store on PostgreSQL. Appends are a single statement that
 * increments `last_seq` under the conversation's row lock, so concurrent writers from any
 * number of server instances get consecutive, unique sequence numbers.
 */
export class PostgresStore implements ConversationStore, MemoryStore {
  readonly #client: PostgresStoreOptions["client"];
  readonly #options: PostgresStoreOptions;
  readonly #t: ReturnType<typeof tables>;
  readonly #maxFacts: number;

  constructor(options: PostgresStoreOptions) {
    this.#client = options.client;
    this.#options = options;
    this.#t = tables(options);
    this.#maxFacts = options.maxFactsPerScope ?? DEFAULT_MAX_FACTS;
  }

  async initialize(): Promise<void> {
    if (this.#options.migrate === false) return;
    // Several instances may start at once, and concurrent CREATE ... IF NOT EXISTS can still collide.
    // A multi-statement query runs as one transaction, so the advisory lock is held until the DDL commits.
    // Schema and prefix are validated plain identifiers, so embedding them in the literal is safe.
    const lock = `SELECT pg_advisory_xact_lock(hashtext('assistkit:${this.#t.schema}:${this.#t.prefix}'));`;
    await guard("initialize", () => this.#client.query(lock + postgresSchema({ schema: this.#t.schema, tablePrefix: this.#t.prefix })));
  }

  async close(): Promise<void> {
    if (this.#options.closeClient === true) await this.#client.end?.();
  }

  async #query(operation: string, text: string, values: unknown[]): Promise<Record<string, unknown>[]> {
    return guard(operation, async () => (await this.#client.query(text, values)).rows);
  }

  async createConversation(scope: Scope, input: CreateConversationInput = {}): Promise<ConversationRecord> {
    assertScope(scope);
    const id = input.id ?? createId("conv");
    assertId(id);
    const now = new Date().toISOString();
    try {
      const rows = await this.#client.query(
        `INSERT INTO ${this.#t.conversations} (tenant_id, user_id, id, title, metadata, last_seq, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, 0, $6, $6) RETURNING ${CONVERSATION_COLUMNS}`,
        [scope.tenantId, scope.userId, id, input.title ?? null, toJson(input.metadata), now],
      );
      const row = rows.rows[0];
      if (!row) throw new Error("INSERT returned no row");
      return buildConversation(scope, conversationRow(row));
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError(`Conversation ${id} already exists.`);
      throw storageError("createConversation", error);
    }
  }

  async getConversation(scope: Scope, id: string): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    const rows = await this.#query("getConversation", `SELECT ${CONVERSATION_COLUMNS} FROM ${this.#t.conversations} WHERE tenant_id = $1 AND user_id = $2 AND id = $3`, [
      scope.tenantId,
      scope.userId,
      id,
    ]);
    return rows[0] ? buildConversation(scope, conversationRow(rows[0])) : null;
  }

  async listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>> {
    assertScope(scope);
    const limit = clampLimit(options.limit);
    const cursor = decodeCursor(options.cursor);
    const values: unknown[] = [scope.tenantId, scope.userId, limit + 1];
    let where = "tenant_id = $1 AND user_id = $2";
    if (cursor) {
      values.push(cursor.updatedAt, cursor.id);
      where += " AND (updated_at, id) < ($4::timestamptz, $5)";
    }
    const rows = await this.#query(
      "listConversations",
      `SELECT ${CONVERSATION_COLUMNS} FROM ${this.#t.conversations} WHERE ${where} ORDER BY updated_at DESC, id DESC LIMIT $3`,
      values,
    );
    const items = rows.slice(0, limit).map((row) => buildConversation(scope, conversationRow(row)));
    const last = items.at(-1);
    return rows.length > limit && last ? { items, nextCursor: encodeCursor({ updatedAt: last.updatedAt, id: last.id }) } : { items };
  }

  async updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    const values: unknown[] = [scope.tenantId, scope.userId, id, new Date().toISOString()];
    // Never moves updated_at backwards, so keyset cursors stay consistent.
    const sets = ["updated_at = GREATEST(updated_at, $4::timestamptz)"];
    const add = (column: string, value: unknown, cast = "") => {
      values.push(value);
      sets.push(`${column} = $${values.length}${cast}`);
    };
    if (patch.title !== undefined) add("title", patch.title);
    if (patch.metadata !== undefined) add("metadata", toJson(patch.metadata), "::jsonb");
    if (patch.summary !== undefined) add("summary", toJson(patch.summary), "::jsonb");
    if (patch.pending !== undefined) add("pending", toJson(patch.pending), "::jsonb");
    const rows = await this.#query(
      "updateConversation",
      `UPDATE ${this.#t.conversations} SET ${sets.join(", ")}
       WHERE tenant_id = $1 AND user_id = $2 AND id = $3 RETURNING ${CONVERSATION_COLUMNS}`,
      values,
    );
    return rows[0] ? buildConversation(scope, conversationRow(rows[0])) : null;
  }

  async deleteConversation(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    const rows = await this.#query("deleteConversation", `DELETE FROM ${this.#t.conversations} WHERE tenant_id = $1 AND user_id = $2 AND id = $3 RETURNING id`, [
      scope.tenantId,
      scope.userId,
      id,
    ]);
    return rows.length > 0;
  }

  async appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const now = new Date().toISOString();
    const prepared = prepareMessages(messages, now);
    if (prepared.length === 0) {
      if (!(await this.getConversation(scope, id))) throw new NotFoundError(`Conversation ${id} was not found.`);
      return [];
    }
    const documents = JSON.stringify(prepared.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt, extras: message.extras ?? null })));
    const rows = await this.#query(
      "appendMessages",
      `WITH conv AS (
         UPDATE ${this.#t.conversations}
         SET last_seq = last_seq + $4, updated_at = GREATEST(updated_at, $5::timestamptz)
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3
         RETURNING last_seq
       )
       INSERT INTO ${this.#t.messages} (tenant_id, user_id, conversation_id, seq, id, role, content, extras, created_at)
       SELECT $1, $2, $3, (conv.last_seq - $4 + m.ord)::integer, m.doc->>'id', m.doc->>'role', m.doc->>'content',
              NULLIF(m.doc->'extras', 'null'::jsonb), (m.doc->>'createdAt')::timestamptz
       FROM conv, jsonb_array_elements($6::jsonb) WITH ORDINALITY AS m(doc, ord)
       RETURNING seq, id, role, content, extras, created_at`,
      [scope.tenantId, scope.userId, id, prepared.length, now, documents],
    );
    if (rows.length === 0) throw new NotFoundError(`Conversation ${id} was not found.`);
    return rows.map(messageRow).sort((a, b) => a.seq - b.seq);
  }

  async getMessages(scope: Scope, id: string, options: GetMessagesOptions = {}): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const values: unknown[] = [scope.tenantId, scope.userId, id, options.afterSeq ?? 0];
    let sql = `SELECT seq, id, role, content, extras, created_at FROM ${this.#t.messages}
      WHERE tenant_id = $1 AND user_id = $2 AND conversation_id = $3 AND seq > $4`;
    if (options.limit !== undefined) {
      values.push(Math.max(0, Math.trunc(options.limit)));
      sql = `SELECT * FROM (${sql} ORDER BY seq DESC LIMIT $5) recent`;
    }
    const rows = await this.#query("getMessages", `${sql} ORDER BY seq ASC`, values);
    return rows.map(messageRow);
  }

  async updateMessages(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void> {
    assertScope(scope);
    assertId(id);
    if (updates.length === 0) return;
    const changes = JSON.stringify(updates.map((update) => ({ seq: update.seq, content: update.content, metadata: update.metadata ?? null })));
    await this.#query(
      "updateMessages",
      `UPDATE ${this.#t.messages} m
       SET content = u.doc->>'content',
           extras = NULLIF(COALESCE(m.extras, '{}'::jsonb) - 'metadata' || CASE WHEN u.doc->'metadata' = 'null'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object('metadata', u.doc->'metadata') END, '{}'::jsonb)
       FROM jsonb_array_elements($4::jsonb) AS u(doc)
       WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.conversation_id = $3 AND m.seq = (u.doc->>'seq')::integer`,
      [scope.tenantId, scope.userId, id, changes],
    );
  }

  async clearMessages(scope: Scope, id: string): Promise<void> {
    assertScope(scope);
    assertId(id);
    await this.#query(
      "clearMessages",
      `WITH conv AS (
         UPDATE ${this.#t.conversations} SET summary = NULL, pending = NULL, updated_at = GREATEST(updated_at, $4::timestamptz)
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3 RETURNING id
       )
       DELETE FROM ${this.#t.messages} WHERE tenant_id = $1 AND user_id = $2 AND conversation_id IN (SELECT id FROM conv)`,
      [scope.tenantId, scope.userId, id, new Date().toISOString()],
    );
  }

  async addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact> {
    assertScope(scope);
    const id = createId("fact");
    const rows = await this.#query(
      "addFact",
      `INSERT INTO ${this.#t.facts} (tenant_id, user_id, id, content, metadata, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
       RETURNING id, content, metadata, created_at`,
      [scope.tenantId, scope.userId, id, fact.content, toJson(fact.metadata), new Date().toISOString()],
    );
    await this.#query(
      "addFact",
      `DELETE FROM ${this.#t.facts} WHERE tenant_id = $1 AND user_id = $2 AND position NOT IN (
         SELECT position FROM ${this.#t.facts} WHERE tenant_id = $1 AND user_id = $2 ORDER BY position DESC LIMIT $3)`,
      [scope.tenantId, scope.userId, this.#maxFacts],
    );
    const row = rows[0];
    if (!row) throw new NotFoundError("Fact was not stored.");
    return buildFact({ id: String(row["id"]), content: String(row["content"]), metadata: row["metadata"], createdAt: row["created_at"] });
  }

  async listFacts(scope: Scope, options: { readonly limit?: number | undefined } = {}): Promise<MemoryFact[]> {
    assertScope(scope);
    const values: unknown[] = [scope.tenantId, scope.userId];
    let sql = `SELECT id, content, metadata, created_at FROM ${this.#t.facts} WHERE tenant_id = $1 AND user_id = $2 ORDER BY position DESC`;
    if (options.limit !== undefined) {
      values.push(Math.max(0, Math.trunc(options.limit)));
      sql += " LIMIT $3";
    }
    const rows = await this.#query("listFacts", sql, values);
    return rows.map((row) => buildFact({ id: String(row["id"]), content: String(row["content"]), metadata: row["metadata"], createdAt: row["created_at"] }));
  }

  async deleteFact(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    const rows = await this.#query("deleteFact", `DELETE FROM ${this.#t.facts} WHERE tenant_id = $1 AND user_id = $2 AND id = $3 RETURNING id`, [scope.tenantId, scope.userId, id]);
    return rows.length > 0;
  }

  async clearFacts(scope: Scope): Promise<void> {
    assertScope(scope);
    await this.#query("clearFacts", `DELETE FROM ${this.#t.facts} WHERE tenant_id = $1 AND user_id = $2`, [scope.tenantId, scope.userId]);
  }
}

export function postgresStore(options: PostgresStoreOptions): PostgresStore {
  return new PostgresStore(options);
}
