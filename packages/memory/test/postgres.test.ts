import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";
import { postgresStore, type PostgresStore } from "@assistkit/memory";
import { serviceUrl } from "./services.js";

const url = serviceUrl("POSTGRES");

describe.skipIf(url === undefined)("PostgresStore (live database)", () => {
  // A private schema per run: tests never touch other data in the database.
  const schema = `assistkit_test_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  let store: PostgresStore;

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA "${schema}"`);
    store = postgresStore({ client: pool, schema });
    await store.initialize();
  });

  afterAll(async () => {
    // Only the schema this run created.
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  conversationStoreContract("PostgresStore", { describe, it }, () => store);
  memoryStoreContract("PostgresStore", { describe, it }, () => store);

  it("creates the schema once when several instances start together", async () => {
    const race = `${schema}_race`;
    await pool.query(`CREATE SCHEMA "${race}"`);
    try {
      for (let round = 0; round < 3; round += 1) {
        await Promise.all(Array.from({ length: 4 }, () => postgresStore({ client: pool, schema: race, tablePrefix: `r${round}_` }).initialize()));
      }
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${race}" CASCADE`);
    }
  });

  it("initialize is idempotent and keeps data", async () => {
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "survives" });
    await store.initialize();
    expect(await store.getConversation(scope, "survives")).not.toBeNull();
  });

  it("stores hostile strings as data", async () => {
    const scope = { tenantId: "t'; DROP TABLE x; --", userId: "u\u0000\"" };
    await expect(store.createConversation(scope, { id: "c" })).rejects.toMatchObject({ code: "MEMORY_STORAGE_ERROR" });
    const safe = { tenantId: "t'; DROP TABLE x; --", userId: "robert'); --" };
    await store.createConversation(safe, { id: "c", title: "'; DELETE FROM pg_tables; --", metadata: { "$where": "1", "a.b": true } });
    const record = await store.getConversation(safe, "c");
    expect(record?.title).toBe("'; DELETE FROM pg_tables; --");
    expect(record?.metadata).toEqual({ "$where": "1", "a.b": true });
  });

  it("keeps sequence numbers unique across separate pools (server instances)", async () => {
    const other = new pg.Pool({ connectionString: url, max: 4 });
    try {
      const second = postgresStore({ client: other, schema, migrate: false });
      const scope = { tenantId: "multi", userId: "u" };
      await store.createConversation(scope, { id: "shared" });
      await Promise.all(
        Array.from({ length: 10 }, (_unused, index) => (index % 2 === 0 ? store : second).appendMessages(scope, "shared", [{ role: "user", content: String(index) }])),
      );
      expect((await store.getMessages(scope, "shared")).map((message) => message.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    } finally {
      await other.end();
    }
  });
});
