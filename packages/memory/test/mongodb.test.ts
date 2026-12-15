import { MongoClient } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";
import { mongoStore, type MongoStore } from "@assistkit/memory";
import { serviceUrl } from "./services.js";

const url = serviceUrl("MONGODB");

describe.skipIf(url === undefined)("MongoStore (live server)", () => {
  // A private database per run, dropped afterwards.
  const client = new MongoClient(url ?? "mongodb://unused", { maxPoolSize: 4 });
  const db = client.db(`assistkit_test_${process.pid}_${Date.now()}`);
  let store: MongoStore;

  beforeAll(async () => {
    await client.connect();
    store = mongoStore({ db });
    await store.initialize();
  });

  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  conversationStoreContract("MongoStore", { describe, it }, () => store);
  memoryStoreContract("MongoStore", { describe, it }, () => store);

  it("initialize is idempotent", async () => {
    await store.initialize();
    await mongoStore({ db }).initialize();
  });

  it("stores operator-like metadata as data", async () => {
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "ops", metadata: { $where: "sleep(1000)", "a.b": { $gt: "" } } });
    expect((await store.getConversation(scope, "ops"))?.metadata).toEqual({ $where: "sleep(1000)", "a.b": { $gt: "" } });
    const raw = await db.collection("assistkit_conversations").findOne({ id: "ops" });
    expect(typeof raw?.["metadata"]).toBe("string");
  });

  it("never shows messages of a deleted conversation in its re-created namesake", async () => {
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "again" });
    await store.appendMessages(scope, "again", [{ role: "user", content: "old" }]);
    // Simulate a crash between the two deletes: remove only the conversation document.
    await db.collection("assistkit_conversations").deleteOne({ tenantId: "t", userId: "u", id: "again" });
    await store.createConversation(scope, { id: "again" });
    expect(await store.getMessages(scope, "again")).toEqual([]);
    expect((await store.appendMessages(scope, "again", [{ role: "user", content: "new" }]))[0]?.seq).toBe(1);
  });
});
