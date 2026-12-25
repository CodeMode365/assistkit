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
  prepareMessages,
  sqlIdentifier,
  storageError,
  toJson,
  type ConversationRow,
  withMetadata,
} from "./shared.js";

export type SqliteValue = string | number | bigint | null;

export interface SqliteStatement {
  run(...params: SqliteValue[]): { readonly changes: number | bigint };
  get(...params: SqliteValue[]): unknown;
  all(...params: SqliteValue[]): unknown[];
}

/** The synchronous API shared by `node:sqlite` (`DatabaseSync`) and `better-sqlite3`. */
export interface SqliteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatement;
  close?(): unknown;
}

export interface SqliteStoreOptions {
  readonly database: SqliteDatabase;
  /** Table name prefix. Default "assistkit_". */
  readonly tablePrefix?: string | undefined;
  /** Create tables in `initialize()` (idempotent). Default true. */
  readonly migrate?: boolean | undefined;
  /** Sets `PRAGMA busy_timeout` in `initialize()` so concurrent processes wait for locks. Default 5000. */
  readonly busyTimeoutMs?: number | undefined;
  readonly maxFactsPerScope?: number | undefined;
  /** Call `database.close()` in `close()`. Default false. */
  readonly closeDatabase?: boolean | undefined;
}

export function sqliteSchema(options: { tablePrefix?: string } = {}): string {
  const p = sqlIdentifier(options.tablePrefix ?? "assistkit_", "tablePrefix");
  return `
CREATE TABLE IF NOT EXISTS "${p}conversations" (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT,
  metadata TEXT,
  summary TEXT,
  pending TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id, id)
);
CREATE INDEX IF NOT EXISTS "${p}conversations_recent" ON "${p}conversations" (tenant_id, user_id, updated_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS "${p}messages" (
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  extras TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, user_id, conversation_id, seq)
);
CREATE TABLE IF NOT EXISTS "${p}facts" (
  position INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  content TEXT NOT NULL,
  metadata TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, user_id, id)
);
CREATE INDEX IF NOT EXISTS "${p}facts_scope" ON "${p}facts" (tenant_id, user_id, position);
`;
}

type Row = Record<string, unknown>;

function conversationRow(row: Row): ConversationRow {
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

function messageRow(row: Row): StoredMessage {
  return buildMessage({
    seq: Number(row["seq"]),
    id: String(row["id"]),
    role: String(row["role"]),
    content: String(row["content"]),
    createdAt: row["created_at"],
    extras: row["extras"],
  });
}

function factRow(row: Row): MemoryFact {
  return buildFact({ id: String(row["id"]), content: String(row["content"]), metadata: row["metadata"], createdAt: row["created_at"] });
}

const COLUMNS = "id, title, metadata, summary, pending, last_seq, created_at, updated_at";

/**
 * Conversation and long-term memory store on SQLite, through `node:sqlite` or `better-sqlite3`.
 * Writes run in `BEGIN IMMEDIATE` transactions, so several processes can share one database file.
 */
export class SqliteStore implements ConversationStore, MemoryStore {
  readonly #db: SqliteDatabase;
  readonly #options: SqliteStoreOptions;
  readonly #p: string;
  readonly #maxFacts: number;
  readonly #statements = new Map<string, SqliteStatement>();

  constructor(options: SqliteStoreOptions) {
    this.#db = options.database;
    this.#options = options;
    this.#p = sqlIdentifier(options.tablePrefix ?? "assistkit_", "tablePrefix");
    this.#maxFacts = options.maxFactsPerScope ?? DEFAULT_MAX_FACTS;
  }

  #table(name: "conversations" | "messages" | "facts"): string {
    return `"${this.#p}${name}"`;
  }

  #run<T>(operation: string, action: () => T): Promise<T> {
    try {
      return Promise.resolve(action());
    } catch (error) {
      return Promise.reject(storageError(operation, error));
    }
  }

  #statement(sql: string): SqliteStatement {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  #transaction<T>(action: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  initialize(): Promise<void> {
    return this.#run("initialize", () => {
      const timeout = Math.max(0, Math.trunc(this.#options.busyTimeoutMs ?? 5_000));
      this.#db.exec(`PRAGMA busy_timeout = ${timeout}`);
      if (this.#options.migrate !== false) this.#db.exec(sqliteSchema({ tablePrefix: this.#p }));
    });
  }

  close(): Promise<void> {
    return this.#run("close", () => {
      this.#statements.clear();
      if (this.#options.closeDatabase === true) this.#db.close?.();
    });
  }

  #get(scope: Scope, id: string): ConversationRecord | null {
    const row = this.#statement(`SELECT ${COLUMNS} FROM ${this.#table("conversations")} WHERE tenant_id = ? AND user_id = ? AND id = ?`).get(scope.tenantId, scope.userId, id) as Row | undefined;
    return row ? buildConversation(scope, conversationRow(row)) : null;
  }

  async createConversation(scope: Scope, input: CreateConversationInput = {}): Promise<ConversationRecord> {
    assertScope(scope);
    const id = input.id ?? createId("conv");
    assertId(id);
    return await this.#run("createConversation", () => {
      const now = new Date().toISOString();
      const result = this.#statement(
        `INSERT INTO ${this.#table("conversations")} (tenant_id, user_id, id, title, metadata, last_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT DO NOTHING`,
      ).run(scope.tenantId, scope.userId, id, input.title ?? null, toJson(input.metadata), now, now);
      if (Number(result.changes) === 0) throw new ConflictError(`Conversation ${id} already exists.`);
      const record = this.#get(scope, id);
      if (!record) throw new NotFoundError(`Conversation ${id} was not found.`);
      return record;
    });
  }

  async getConversation(scope: Scope, id: string): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    return await this.#run("getConversation", () => this.#get(scope, id));
  }

  async listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>> {
    assertScope(scope);
    const limit = clampLimit(options.limit);
    const cursor = decodeCursor(options.cursor);
    return await this.#run("listConversations", () => {
      const base = `SELECT ${COLUMNS} FROM ${this.#table("conversations")} WHERE tenant_id = ? AND user_id = ?`;
      const order = "ORDER BY updated_at DESC, id DESC LIMIT ?";
      const rows = (
        cursor
          ? this.#statement(`${base} AND (updated_at < ? OR (updated_at = ? AND id < ?)) ${order}`).all(
              scope.tenantId,
              scope.userId,
              cursor.updatedAt,
              cursor.updatedAt,
              cursor.id,
              limit + 1,
            )
          : this.#statement(`${base} ${order}`).all(scope.tenantId, scope.userId, limit + 1)
      ) as Row[];
      const items = rows.slice(0, limit).map((row) => buildConversation(scope, conversationRow(row)));
      const last = items.at(-1);
      return rows.length > limit && last ? { items, nextCursor: encodeCursor({ updatedAt: last.updatedAt, id: last.id }) } : { items };
    });
  }

  async updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    return await this.#run("updateConversation", () => {
      const sets = ["updated_at = max(updated_at, ?)"];
      const values: SqliteValue[] = [new Date().toISOString()];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        values.push(patch.title);
      }
      if (patch.metadata !== undefined) {
        sets.push("metadata = ?");
        values.push(toJson(patch.metadata));
      }
      if (patch.summary !== undefined) {
        sets.push("summary = ?");
        values.push(toJson(patch.summary));
      }
      if (patch.pending !== undefined) {
        sets.push("pending = ?");
        values.push(toJson(patch.pending));
      }
      const result = this.#statement(`UPDATE ${this.#table("conversations")} SET ${sets.join(", ")} WHERE tenant_id = ? AND user_id = ? AND id = ?`).run(
        ...values,
        scope.tenantId,
        scope.userId,
        id,
      );
      return Number(result.changes) === 0 ? null : this.#get(scope, id);
    });
  }

  async deleteConversation(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    return await this.#run("deleteConversation", () =>
      this.#transaction(() => {
        this.#statement(`DELETE FROM ${this.#table("messages")} WHERE tenant_id = ? AND user_id = ? AND conversation_id = ?`).run(scope.tenantId, scope.userId, id);
        const result = this.#statement(`DELETE FROM ${this.#table("conversations")} WHERE tenant_id = ? AND user_id = ? AND id = ?`).run(scope.tenantId, scope.userId, id);
        return Number(result.changes) > 0;
      }),
    );
  }

  async appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const now = new Date().toISOString();
    const prepared = prepareMessages(messages, now);
    return await this.#run("appendMessages", () =>
      this.#transaction(() => {
        const updated = this.#statement(
          `UPDATE ${this.#table("conversations")} SET last_seq = last_seq + ?, updated_at = max(updated_at, ?) WHERE tenant_id = ? AND user_id = ? AND id = ? RETURNING last_seq`,
        ).get(prepared.length, now, scope.tenantId, scope.userId, id) as Row | undefined;
        if (!updated) throw new NotFoundError(`Conversation ${id} was not found.`);
        const first = Number(updated["last_seq"]) - prepared.length + 1;
        const insert = this.#statement(
          `INSERT INTO ${this.#table("messages")} (tenant_id, user_id, conversation_id, seq, id, role, content, extras, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        return prepared.map((message, index) => {
          const seq = first + index;
          const extras = toJson(message.extras);
          insert.run(scope.tenantId, scope.userId, id, seq, message.id, message.role, message.content, extras, message.createdAt);
          return buildMessage({ seq, id: message.id, role: message.role, content: message.content, createdAt: message.createdAt, extras });
        });
      }),
    );
  }

  async getMessages(scope: Scope, id: string, options: GetMessagesOptions = {}): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    return await this.#run("getMessages", () => {
      const base = `SELECT seq, id, role, content, extras, created_at FROM ${this.#table("messages")} WHERE tenant_id = ? AND user_id = ? AND conversation_id = ? AND seq > ?`;
      const afterSeq = options.afterSeq ?? 0;
      const rows = (
        options.limit !== undefined
          ? this.#statement(`SELECT * FROM (${base} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`).all(scope.tenantId, scope.userId, id, afterSeq, Math.max(0, Math.trunc(options.limit)))
          : this.#statement(`${base} ORDER BY seq ASC`).all(scope.tenantId, scope.userId, id, afterSeq)
      ) as Row[];
      return rows.map(messageRow);
    });
  }

  async updateMessages(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void> {
    assertScope(scope);
    assertId(id);
    if (updates.length === 0) return;
    return await this.#run("updateMessages", () =>
      this.#transaction(() => {
        const where = "WHERE tenant_id = ? AND user_id = ? AND conversation_id = ? AND seq = ?";
        const read = this.#statement(`SELECT extras FROM ${this.#table("messages")} ${where}`);
        const write = this.#statement(`UPDATE ${this.#table("messages")} SET content = ?, extras = ? ${where}`);
        for (const { seq, content, metadata } of updates) {
          const row = read.get(scope.tenantId, scope.userId, id, seq) as Row | undefined;
          if (row) write.run(content, withMetadata(row["extras"], metadata), scope.tenantId, scope.userId, id, seq);
        }
      }),
    );
  }

  async clearMessages(scope: Scope, id: string): Promise<void> {
    assertScope(scope);
    assertId(id);
    return await this.#run("clearMessages", () =>
      this.#transaction(() => {
        const result = this.#statement(
          `UPDATE ${this.#table("conversations")} SET summary = NULL, pending = NULL, updated_at = max(updated_at, ?) WHERE tenant_id = ? AND user_id = ? AND id = ?`,
        ).run(new Date().toISOString(), scope.tenantId, scope.userId, id);
        if (Number(result.changes) > 0) {
          this.#statement(`DELETE FROM ${this.#table("messages")} WHERE tenant_id = ? AND user_id = ? AND conversation_id = ?`).run(scope.tenantId, scope.userId, id);
        }
      }),
    );
  }

  async addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact> {
    assertScope(scope);
    return await this.#run("addFact", () =>
      this.#transaction(() => {
        const id = createId("fact");
        const createdAt = new Date().toISOString();
        const metadata = toJson(fact.metadata);
        this.#statement(`INSERT INTO ${this.#table("facts")} (tenant_id, user_id, id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
          scope.tenantId,
          scope.userId,
          id,
          fact.content,
          metadata,
          createdAt,
        );
        this.#statement(
          `DELETE FROM ${this.#table("facts")} WHERE tenant_id = ? AND user_id = ? AND position NOT IN (
             SELECT position FROM ${this.#table("facts")} WHERE tenant_id = ? AND user_id = ? ORDER BY position DESC LIMIT ?)`,
        ).run(scope.tenantId, scope.userId, scope.tenantId, scope.userId, this.#maxFacts);
        return buildFact({ id, content: fact.content, metadata, createdAt });
      }),
    );
  }

  async listFacts(scope: Scope, options: { readonly limit?: number | undefined } = {}): Promise<MemoryFact[]> {
    assertScope(scope);
    return await this.#run("listFacts", () => {
      const base = `SELECT id, content, metadata, created_at FROM ${this.#table("facts")} WHERE tenant_id = ? AND user_id = ? ORDER BY position DESC`;
      const rows = (
        options.limit !== undefined
          ? this.#statement(`${base} LIMIT ?`).all(scope.tenantId, scope.userId, Math.max(0, Math.trunc(options.limit)))
          : this.#statement(base).all(scope.tenantId, scope.userId)
      ) as Row[];
      return rows.map(factRow);
    });
  }

  async deleteFact(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    return await this.#run("deleteFact", () => Number(this.#statement(`DELETE FROM ${this.#table("facts")} WHERE tenant_id = ? AND user_id = ? AND id = ?`).run(scope.tenantId, scope.userId, id).changes) > 0);
  }

  async clearFacts(scope: Scope): Promise<void> {
    assertScope(scope);
    return await this.#run("clearFacts", () => {
      this.#statement(`DELETE FROM ${this.#table("facts")} WHERE tenant_id = ? AND user_id = ?`).run(scope.tenantId, scope.userId);
    });
  }
}

export function sqliteStore(options: SqliteStoreOptions): SqliteStore {
  return new SqliteStore(options);
}
