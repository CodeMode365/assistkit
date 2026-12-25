import { setImmediate as nextTurn } from "node:timers/promises";
import { AssistantConfigurationError, createId, isAssistantError, KnowledgeRetrievalError } from "@assistkit/server";
import type { KnowledgeNamespace, KnowledgeStore, NewPassage, SearchHit, SearchQuery, SharedNamespace, StoredDocument, StoredPassage, TermQuery } from "./types.js";

/** The part of `pg.Pool` (or any compatible client) the store uses. */
export interface PgvectorClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

export interface PgvectorSchemaOptions {
  /** Vector size of the embedding model, for example 1536. */
  readonly dimensions: number;
  /** Database schema. Default "public". */
  readonly schema?: string | undefined;
  /** Table name prefix. Default "assistkit_". Applications with different `sources` need different prefixes. */
  readonly tablePrefix?: string | undefined;
}

export interface PgvectorStoreOptions extends PgvectorSchemaOptions {
  /** A pool or client. The store never closes it. */
  readonly client: PgvectorClient;
  /** Create the extension, tables and indexes in `initialize()` (idempotent, non-destructive). Default true. */
  readonly migrate?: boolean | undefined;
}

/** SQL identifiers come from configuration, never from requests; still, only plain names are allowed. */
function identifier(value: string, field: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(value)) {
    throw new AssistantConfigurationError(`${field} must be a plain identifier (letters, digits, underscore; at most 41 characters).`);
  }
  return value;
}

function tables(options: PgvectorSchemaOptions) {
  if (!Number.isInteger(options.dimensions) || options.dimensions < 1 || options.dimensions > 16_000) {
    throw new AssistantConfigurationError("pgvectorStore: dimensions must be an integer from 1 to 16000.");
  }
  const schema = identifier(options.schema ?? "public", "schema");
  const prefix = identifier(options.tablePrefix ?? "assistkit_", "tablePrefix");
  return { schema, prefix, documents: `"${schema}"."${prefix}documents"`, passages: `"${schema}"."${prefix}passages"` };
}

/** DDL for `pgvectorStore`. `initialize()` runs it unless `migrate: false`. Every statement is idempotent. */
export function pgvectorSchema(options: PgvectorSchemaOptions): string {
  const t = tables(options);
  return `
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS ${t.documents} (
  kind text NOT NULL,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  conversation_id text NOT NULL,
  id text NOT NULL,
  revision text NOT NULL,
  name text NOT NULL,
  format text NOT NULL,
  bytes bigint NOT NULL,
  url text,
  model text NOT NULL,
  hash text,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (kind, tenant_id, user_id, conversation_id, id)
);
CREATE TABLE IF NOT EXISTS ${t.passages} (
  kind text NOT NULL,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  conversation_id text NOT NULL,
  document_id text NOT NULL,
  revision text NOT NULL,
  ordinal integer NOT NULL,
  location text,
  content text NOT NULL,
  embedding vector(${options.dimensions}) NOT NULL,
  PRIMARY KEY (kind, tenant_id, user_id, conversation_id, document_id, revision, ordinal),
  FOREIGN KEY (kind, tenant_id, user_id, conversation_id, document_id)
    REFERENCES ${t.documents} (kind, tenant_id, user_id, conversation_id, id) ON DELETE CASCADE
);
`;
}

/** Empty strings stand for "not applicable": key columns cannot be NULL, and real ids are never empty. */
function keyOf(namespace: KnowledgeNamespace): [string, string, string, string] {
  if (namespace.kind === "shared") {
    if (namespace.tenantId === "") throw new KnowledgeRetrievalError("tenantId must not be empty.");
    return ["shared", namespace.tenantId ?? "", "", ""];
  }
  const { tenantId, userId, conversationId } = namespace;
  if (tenantId === "" || userId === "" || conversationId === "") throw new KnowledgeRetrievalError("Conversation namespaces need tenantId, userId and conversationId.");
  return ["conversation", tenantId, userId, conversationId];
}

const KEY = "kind = $1 AND tenant_id = $2 AND user_id = $3 AND conversation_id = $4";
const DOCUMENT_COLUMNS = "d.id, d.name, d.format, d.bytes, d.url, d.model, d.hash, d.created_at";

function toDocument(row: Record<string, unknown>): StoredDocument {
  const created = row["created_at"];
  return {
    id: String(row["id"]),
    name: String(row["name"]),
    format: String(row["format"]),
    bytes: Number(row["bytes"]),
    model: String(row["model"]),
    createdAt: (created instanceof Date ? created : new Date(String(created))).toISOString(),
    ...(typeof row["url"] === "string" ? { url: row["url"] } : {}),
    ...(typeof row["hash"] === "string" ? { hash: row["hash"] } : {}),
  };
}

function toPassage(row: Record<string, unknown>): StoredPassage {
  return { ordinal: Number(row["ordinal"]), text: String(row["content"]), ...(typeof row["location"] === "string" ? { location: row["location"] } : {}) };
}

/** pgvector stores single precision, which nine significant digits represent exactly. */
const vectorLiteral = (vector: readonly number[]): string => `[${vector.map((value) => Number(value.toPrecision(9))).join(",")}]`;

/** Numbers written before other requests get a turn: a long document with large vectors has millions. */
const NUMBERS_PER_TURN = 50_000;

/** The passages as a JSON array, built in steps so that the server stays responsive. */
async function passagesJson(passages: readonly NewPassage[]): Promise<string> {
  const rows: string[] = [];
  let numbers = 0;
  for (const passage of passages) {
    rows.push(JSON.stringify({ o: passage.ordinal, l: passage.location ?? null, c: passage.text, e: vectorLiteral(passage.embedding) }));
    numbers += passage.embedding.length;
    if (numbers < NUMBERS_PER_TURN) continue;
    numbers = 0;
    await nextTurn();
  }
  return `[${rows.join(",")}]`;
}

/**
 * Knowledge store on PostgreSQL with the pgvector extension. Search is exact: it compares the query with
 * every passage of the given namespaces.
 */
export class PgvectorStore implements KnowledgeStore {
  readonly #client: PgvectorClient;
  readonly #options: PgvectorStoreOptions;
  readonly #t: ReturnType<typeof tables>;

  constructor(options: PgvectorStoreOptions) {
    this.#t = tables(options);
    this.#client = options.client;
    this.#options = options;
  }

  async initialize({ dimensions }: { readonly dimensions: number }): Promise<void> {
    if (dimensions !== this.#options.dimensions) {
      throw new AssistantConfigurationError(`The embedding model returns ${dimensions} dimensions, but pgvectorStore is configured for ${this.#options.dimensions}. Set \`dimensions: ${dimensions}\`.`);
    }
    if (this.#options.migrate !== false) {
      // Concurrent CREATE ... IF NOT EXISTS can collide. A multi-statement query is one transaction, so the
      // lock is held until the DDL commits. The literal holds only validated plain identifiers. The
      // extension is per database, so its lock is not specific to a schema.
      const lock = `SELECT pg_advisory_xact_lock(hashtext('assistkit:pgvector'));`;
      await this.#query("initialize", lock + pgvectorSchema(this.#options));
    }
    const rows = await this.#query("initialize", "SELECT atttypmod AS size FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'embedding'", [this.#t.passages]);
    const size = Number(rows[0]?.["size"]);
    if (size !== dimensions) {
      throw new AssistantConfigurationError(`Table ${this.#t.passages} holds vectors of ${size} dimensions, but the embedding model returns ${dimensions}. Use another \`tablePrefix\` for the new model.`);
    }
  }

  async #query(operation: string, sql: string, values?: unknown[]): Promise<Record<string, unknown>[]> {
    try {
      return (await this.#client.query(sql, values)).rows;
    } catch (error) {
      if (isAssistantError(error)) throw error;
      // The driver error stays in `cause`: its message can contain document text.
      throw new KnowledgeRetrievalError(`Knowledge store operation "${operation}" failed.`, { cause: error });
    }
  }

  async putDocument(namespace: KnowledgeNamespace, document: StoredDocument, passages: readonly NewPassage[]): Promise<void> {
    const rows = await passagesJson(passages);
    // One statement, so it is atomic on a pool as well. Passages belong to a revision and readers join on
    // the document's current one, so they never see passages of two versions. `json`, because one `jsonb`
    // array holds at most 256 MB, which a long document with large vectors exceeds.
    await this.#query(
      "putDocument",
      `WITH doc AS (
         INSERT INTO ${this.#t.documents} (kind, tenant_id, user_id, conversation_id, id, revision, name, format, bytes, url, model, hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (kind, tenant_id, user_id, conversation_id, id) DO UPDATE SET revision = excluded.revision, name = excluded.name, format = excluded.format,
           bytes = excluded.bytes, url = excluded.url, model = excluded.model, hash = excluded.hash, created_at = excluded.created_at
         RETURNING revision
       ), old AS (
         DELETE FROM ${this.#t.passages} WHERE ${KEY} AND document_id = $5 AND revision <> $6
       )
       INSERT INTO ${this.#t.passages} (kind, tenant_id, user_id, conversation_id, document_id, revision, ordinal, location, content, embedding)
       SELECT $1, $2, $3, $4, $5, doc.revision, (p->>'o')::integer, p->>'l', p->>'c', (p->>'e')::vector
       FROM doc, json_array_elements($14::json) AS p`,
      [
        ...keyOf(namespace),
        document.id,
        createId("rev"),
        document.name,
        document.format,
        document.bytes,
        document.url ?? null,
        document.model,
        document.hash ?? null,
        document.createdAt,
        rows,
      ],
    );
  }

  async getDocument(namespace: KnowledgeNamespace, id: string): Promise<StoredDocument | null> {
    const rows = await this.#query("getDocument", `SELECT ${DOCUMENT_COLUMNS} FROM ${this.#t.documents} d WHERE ${KEY} AND id = $5`, [...keyOf(namespace), id]);
    return rows[0] ? toDocument(rows[0]) : null;
  }

  async listDocuments(namespace: KnowledgeNamespace): Promise<StoredDocument[]> {
    const rows = await this.#query("listDocuments", `SELECT ${DOCUMENT_COLUMNS} FROM ${this.#t.documents} d WHERE ${KEY} ORDER BY created_at, id`, keyOf(namespace));
    return rows.map(toDocument);
  }

  async listShared(): Promise<{ namespace: SharedNamespace; document: StoredDocument }[]> {
    const rows = await this.#query("listShared", `SELECT ${DOCUMENT_COLUMNS}, d.tenant_id FROM ${this.#t.documents} d WHERE kind = 'shared'`);
    return rows.map((row) => ({ namespace: { kind: "shared", ...(row["tenant_id"] !== "" ? { tenantId: String(row["tenant_id"]) } : {}) }, document: toDocument(row) }));
  }

  async deleteDocument(namespace: KnowledgeNamespace, id: string): Promise<boolean> {
    return (await this.#query("deleteDocument", `DELETE FROM ${this.#t.documents} WHERE ${KEY} AND id = $5 RETURNING id`, [...keyOf(namespace), id])).length > 0;
  }

  async deleteNamespace(namespace: KnowledgeNamespace): Promise<void> {
    await this.#query("deleteNamespace", `DELETE FROM ${this.#t.documents} WHERE ${KEY}`, keyOf(namespace));
  }

  async getPassages(namespace: KnowledgeNamespace, id: string, options: { readonly from: number; readonly limit: number }): Promise<StoredPassage[]> {
    const rows = await this.#query(
      "getPassages",
      `SELECT p.ordinal, p.location, p.content FROM ${this.#t.passages} p
       JOIN ${this.#t.documents} d USING (kind, tenant_id, user_id, conversation_id)
       WHERE ${KEY} AND d.id = $5 AND p.document_id = d.id AND p.revision = d.revision AND p.ordinal >= $6 ORDER BY p.ordinal LIMIT $7`,
      [...keyOf(namespace), id, options.from, options.limit],
    );
    return rows.map(toPassage);
  }

  search(query: SearchQuery): Promise<SearchHit[]> {
    return this.#search("search", query);
  }

  async searchTerms(query: TermQuery): Promise<SearchHit[]> {
    return query.terms.length === 0 ? [] : this.#search("searchTerms", query, query.terms);
  }

  async #search(operation: string, query: SearchQuery, terms?: readonly string[]): Promise<SearchHit[]> {
    if (query.namespaces.length === 0) return [];
    const values: unknown[] = [vectorLiteral(query.embedding), query.model, query.limit];
    const scopes = query.namespaces.map((namespace) => {
      const at = values.push(...keyOf(namespace)) - 3;
      return `($${at}, $${at + 1}, $${at + 2}, $${at + 3})`;
    });
    // strpos compares text, so a term is never read as a pattern.
    const matches = terms?.map((term) => `(strpos(lower(p.content), lower($${values.push(term)}::text)) > 0)`) ?? [];
    const rows = await this.#query(
      operation,
      `SELECT ${DOCUMENT_COLUMNS}, p.ordinal, p.location, p.content, 1 - (p.embedding <=> $1::vector) AS score
       FROM ${this.#t.passages} p
       JOIN ${this.#t.documents} d ON (d.kind, d.tenant_id, d.user_id, d.conversation_id, d.id) = (p.kind, p.tenant_id, p.user_id, p.conversation_id, p.document_id)
         AND d.revision = p.revision
       WHERE (p.kind, p.tenant_id, p.user_id, p.conversation_id) IN (${scopes.join(", ")}) AND d.model = $2${matches.length > 0 ? ` AND (${matches.join(" OR ")})` : ""}
       ORDER BY ${matches.length > 0 ? `${matches.map((match) => `${match}::integer`).join(" + ")} DESC, ` : ""}p.embedding <=> $1::vector LIMIT $3`,
      values,
    );
    return rows.map((row) => ({ ...toPassage(row), document: toDocument(row), score: Number(row["score"]) }));
  }
}

export function pgvectorStore(options: PgvectorStoreOptions): PgvectorStore {
  return new PgvectorStore(options);
}
