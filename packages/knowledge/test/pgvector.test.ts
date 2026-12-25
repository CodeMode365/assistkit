import { createMockProvider } from "@assistkit/core/testing";
import { createKnowledge, pgvectorStore, text, type PgvectorStore } from "@assistkit/knowledge";
import { knowledgeStoreContract } from "@assistkit/knowledge/testing";
import type { ConversationNamespace } from "@assistkit/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// See docker-compose.test.yml. vitest.global-setup.ts prints a notice when it is not set.
const url = process.env["ASSISTKIT_TEST_POSTGRES_URL"];

describe("pgvectorStore configuration", () => {
  const client = { query: () => Promise.reject(new Error("must not be called")) };
  it("accepts only plain identifiers and sensible sizes", () => {
    expect(() => pgvectorStore({ client, dimensions: 3, tablePrefix: 'x"; DROP TABLE y; --' })).toThrow("plain identifier");
    expect(() => pgvectorStore({ client, dimensions: 0 })).toThrow("dimensions");
  });
  it("explains a mismatch with the embedding model", async () => {
    await expect(pgvectorStore({ client, dimensions: 3 }).initialize({ dimensions: 8 })).rejects.toThrow("dimensions: 8");
  });
  it("lets other work run while it prepares a large document", async () => {
    let sent: unknown;
    let turns = 0;
    const slow = pgvectorStore({ client: { query: (_sql, values) => ((sent = values?.at(-1)), Promise.resolve({ rows: [] })) }, dimensions: 1_000 });
    const embedding = Array.from({ length: 1_000 }, (_unused, index) => index / 7);
    const saving = slow.putDocument({ kind: "shared" }, { id: "d", name: "d", format: "text", bytes: 1, createdAt: "2026-01-01T00:00:00.000Z", model: "m" }, Array.from({ length: 200 }, (_unused, ordinal) => ({ ordinal, text: 'a "b"', embedding })));
    const count = (): void => {
      turns += 1;
      if (sent === undefined) setImmediate(count);
    };
    setImmediate(count);
    await saving;
    expect(turns).toBeGreaterThanOrEqual(3);
    const rows = JSON.parse(sent as string) as { o: number; c: string }[];
    expect(rows).toHaveLength(200);
    expect(rows[7]).toMatchObject({ o: 7, c: 'a "b"' });
  });
  it("keeps driver messages out of its errors", async () => {
    await expect(pgvectorStore({ client, dimensions: 3 }).listShared()).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR", message: expect.not.stringContaining("must not") as string });
  });
});

describe.skipIf(url === undefined || url === "")("PgvectorStore (live database)", () => {
  // A private schema per run: tests never touch other data in the database.
  const schema = `assistkit_kb_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  let store: PgvectorStore;

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA "${schema}"`);
    store = pgvectorStore({ client: pool, schema, dimensions: 3 });
    await store.initialize({ dimensions: 3 });
  });
  afterAll(async () => {
    // Only the schema this run created.
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  knowledgeStoreContract("pgvector", { describe, it }, () => store);

  it("starts from several instances at once", async () => {
    await Promise.all(Array.from({ length: 4 }, () => pgvectorStore({ client: pool, schema, dimensions: 3, tablePrefix: "race_" }).initialize({ dimensions: 3 })));
  });

  it("refuses a table made for another vector size", async () => {
    await expect(pgvectorStore({ client: pool, schema, dimensions: 4 }).initialize({ dimensions: 4 })).rejects.toThrow("tablePrefix");
  });

  it("never mixes versions while a document is replaced concurrently", async () => {
    const space: ConversationNamespace = { kind: "conversation", tenantId: "race", userId: "u", conversationId: "c" };
    const put = (version: number) =>
      store.putDocument(space, { id: "d", name: "d", format: "text", bytes: 1, createdAt: "2026-01-01T00:00:00.000Z", model: "m" }, Array.from({ length: 20 }, (_unused, ordinal) => ({ ordinal, text: `v${version}`, embedding: [1, 0, 0] })));
    await put(0);
    const writers = Array.from({ length: 10 }, (_unused, index) => put(index + 1));
    for (let round = 0; round < 10; round += 1) {
      const passages = await store.getPassages(space, "d", { from: 0, limit: 100 });
      expect(passages).toHaveLength(20);
      expect(new Set(passages.map((passage) => passage.text)).size).toBe(1);
    }
    await Promise.all(writers);
    expect(await store.getPassages(space, "d", { from: 0, limit: 100 })).toHaveLength(20);
  });

  it("stores more vector data than one jsonb array can hold", async () => {
    const dimensions = 3_072;
    const large = pgvectorStore({ client: pool, schema, dimensions, tablePrefix: "large_" });
    await large.initialize({ dimensions });
    const space: ConversationNamespace = { kind: "conversation", tenantId: "large", userId: "u", conversationId: "c" };
    // 5000 passages of 3072 numbers, each written with all its digits: over 268,435,455 bytes unless shortened.
    const embedding = Array.from({ length: dimensions }, (_unused, index) => Math.sin(index + 1) / 55_555.5);
    const passages = Array.from({ length: 5_000 }, (_unused, ordinal) => ({ ordinal, text: `p${ordinal}`, embedding }));
    await large.putDocument(space, { id: "d", name: "d", format: "text", bytes: 1, createdAt: "2026-01-01T00:00:00.000Z", model: "m" }, passages);
    expect(await large.getPassages(space, "d", { from: 4_999, limit: 5 })).toEqual([{ ordinal: 4_999, text: "p4999" }]);
    const [hit] = await large.search({ namespaces: [space], embedding, model: "m", limit: 1 });
    expect(hit?.score).toBeCloseTo(1, 5);
  }, 120_000);

  it("stores hostile text as data and works end to end", async () => {
    const hostile = `'); DROP TABLE x; -- "quoted" \\ {"a":1} 😀`;
    const knowledge = createKnowledge({
      embedder: { provider: createMockProvider({ embeddingDimensions: 32 }) },
      store: pgvectorStore({ client: pool, schema, dimensions: 32, tablePrefix: "e2e_" }),
      sources: [text({ name: "x", content: hostile })],
      parsing: { isolation: "inline" },
    });
    await knowledge.initialize();
    expect((await knowledge.search({ tenantId: "t" }, "drop table"))[0]?.text).toBe(hostile);
    expect(await knowledge.sync()).toMatchObject({ unchanged: 1, added: 0 });
  });
});
