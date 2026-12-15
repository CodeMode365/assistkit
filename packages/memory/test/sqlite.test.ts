import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";
import { SqliteStore, sqliteStore } from "@assistkit/memory";

async function fresh(): Promise<SqliteStore> {
  const store = sqliteStore({ database: new DatabaseSync(":memory:"), closeDatabase: true });
  await store.initialize();
  return store;
}

conversationStoreContract("SqliteStore", { describe, it }, fresh);
memoryStoreContract("SqliteStore", { describe, it }, fresh);

describe("SqliteStore", () => {
  it("initialize is idempotent and keeps existing data", async () => {
    const database = new DatabaseSync(":memory:");
    const store = sqliteStore({ database });
    await store.initialize();
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "keep" });
    await store.initialize();
    await new SqliteStore({ database }).initialize();
    expect(await store.getConversation(scope, "keep")).not.toBeNull();
  });

  it("shares one database between processes through a file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "assistkit-sqlite-"));
    try {
      const file = join(dir, "chat.db");
      const a = sqliteStore({ database: new DatabaseSync(file), closeDatabase: true });
      const b = sqliteStore({ database: new DatabaseSync(file), closeDatabase: true });
      await a.initialize();
      await b.initialize();
      const scope = { tenantId: "t", userId: "u" };
      await a.createConversation(scope, { id: "c" });
      await a.appendMessages(scope, "c", [{ role: "user", content: "from a" }]);
      await b.appendMessages(scope, "c", [{ role: "user", content: "from b" }]);
      expect((await a.getMessages(scope, "c")).map((message) => [message.seq, message.content])).toEqual([
        [1, "from a"],
        [2, "from b"],
      ]);
      await a.close();
      await b.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rolls back a failed append", async () => {
    const database = new DatabaseSync(":memory:");
    let inserts = 0;
    // Fails the second message insert of the next append, after the sequence counter moved.
    const failing = {
      exec: (sql: string) => database.exec(sql),
      prepare: (sql: string) => {
        const statement = database.prepare(sql);
        if (!sql.startsWith('INSERT INTO "assistkit_messages"')) return statement;
        return {
          run: (...params: (string | number | bigint | null)[]) => {
            inserts += 1;
            if (inserts === 3) throw new Error("disk I/O error");
            return statement.run(...params);
          },
          get: (...params: (string | number | bigint | null)[]) => statement.get(...params),
          all: (...params: (string | number | bigint | null)[]) => statement.all(...params),
        };
      },
    };
    const store = sqliteStore({ database: failing });
    await store.initialize();
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "c" });
    await store.appendMessages(scope, "c", [{ role: "user", content: "one" }]);
    await expect(store.appendMessages(scope, "c", [{ role: "user", content: "two" }, { role: "assistant", content: "three" }])).rejects.toMatchObject({
      code: "MEMORY_STORAGE_ERROR",
    });
    expect((await store.getConversation(scope, "c"))?.lastSeq).toBe(1);
    expect((await store.getMessages(scope, "c")).map((message) => message.content)).toEqual(["one"]);
    const next = await store.appendMessages(scope, "c", [{ role: "user", content: "four" }]);
    expect(next[0]?.seq).toBe(2);
  });

  it("wraps database errors without exposing driver details", async () => {
    const database = new DatabaseSync(":memory:");
    const store = sqliteStore({ database });
    // No initialize(): tables are missing.
    const error: unknown = await store.getConversation({ tenantId: "t", userId: "u" }, "c").catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "MEMORY_STORAGE_ERROR", message: 'Storage operation "getConversation" failed.' });
    expect((error as Error).message).not.toContain("no such table");
  });
});
