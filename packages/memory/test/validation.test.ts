import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Scope } from "@assistkit/server";
import { postgresSchema, postgresStore, redisStore, sqliteStore, mongoStore } from "@assistkit/memory";

describe("input validation shared by all stores", () => {
  const store = sqliteStore({ database: new DatabaseSync(":memory:") });
  const scope: Scope = { tenantId: "t", userId: "u" };

  it("rejects ids that are not short safe strings", async () => {
    await store.initialize();
    for (const id of ["", "a b", "x".repeat(129), "../x", "a;drop", { $ne: null } as unknown as string]) {
      await expect(store.getConversation(scope, id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      await expect(store.createConversation(scope, { id })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("rejects malformed scopes", async () => {
    for (const bad of [{ tenantId: "", userId: "u" }, { tenantId: "t", userId: { $gt: "" } }, null] as unknown as Scope[]) {
      await expect(store.listFacts(bad)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
  });

  it("rejects invalid cursors", async () => {
    await expect(store.listConversations(scope, { limit: 5, cursor: "not-a-cursor" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("refuses identifiers that could change SQL or keys", () => {
    expect(() => postgresSchema({ schema: 'public"; drop table x; --' })).toThrow(/plain identifier/);
    expect(() => postgresStore({ client: { query: () => Promise.resolve({ rows: [] }) }, tablePrefix: "a-b" })).toThrow(/plain identifier/);
    expect(() => sqliteStore({ database: new DatabaseSync(":memory:"), tablePrefix: "x y" })).toThrow(/plain identifier/);
    expect(() => mongoStore({ db: { collection: () => ({}) as never }, collectionPrefix: "$where" })).toThrow(/plain identifier/);
    expect(() => redisStore({ client: { call: () => Promise.resolve(null) }, keyPrefix: "a{b}" })).toThrow(/must not contain/);
    expect(() => redisStore({ client: {} as never })).toThrow(/ioredis or node-redis/);
  });

  it("postgresSchema is idempotent DDL with no destructive statements", () => {
    const ddl = postgresSchema();
    expect(ddl).not.toMatch(/\b(DROP|TRUNCATE|ALTER)\b|DELETE FROM/i);
    for (const statement of ddl.split(";").map((part) => part.trim()).filter(Boolean)) {
      expect(statement).toMatch(/^CREATE (TABLE|INDEX) IF NOT EXISTS/);
    }
  });
});
