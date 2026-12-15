import { Redis } from "ioredis";
import { createClient } from "redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";
import { redisStore } from "@assistkit/memory";
import { serviceUrl } from "./services.js";

const url = serviceUrl("REDIS");

describe.skipIf(url === undefined)("RedisStore (live server)", () => {
  // A private key prefix per run; cleanup deletes only keys under it.
  const prefix = `assistkit-test-${process.pid}-${Date.now()}`;
  const io = new Redis(url ?? "", { lazyConnect: true });
  const node = createClient({ url: url ?? "" });

  beforeAll(async () => {
    await io.connect();
    await node.connect();
  });

  afterAll(async () => {
    let cursor = "0";
    do {
      const [next, keys] = await io.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
      cursor = next;
      if (keys.length > 0) await io.del(...keys);
    } while (cursor !== "0");
    io.disconnect();
    await node.quit();
  });

  conversationStoreContract("RedisStore (ioredis)", { describe, it }, () => redisStore({ client: io, keyPrefix: `${prefix}:io` }));
  memoryStoreContract("RedisStore (ioredis)", { describe, it }, () => redisStore({ client: io, keyPrefix: `${prefix}:io` }));
  conversationStoreContract("RedisStore (node-redis)", { describe, it }, () => redisStore({ client: node, keyPrefix: `${prefix}:node` }));
  memoryStoreContract("RedisStore (node-redis)", { describe, it }, () => redisStore({ client: node, keyPrefix: `${prefix}:node` }));

  it("keeps the last N messages and still answers afterSeq correctly", async () => {
    const store = redisStore({ client: io, keyPrefix: `${prefix}:cap`, maxMessagesPerConversation: 5 });
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "c" });
    await store.appendMessages(scope, "c", Array.from({ length: 8 }, (_unused, index) => ({ role: "user" as const, content: `m${index + 1}` })));
    expect((await store.getMessages(scope, "c")).map((message) => message.seq)).toEqual([4, 5, 6, 7, 8]);
    expect((await store.getMessages(scope, "c", { afterSeq: 6 })).map((message) => message.content)).toEqual(["m7", "m8"]);
    expect((await store.getMessages(scope, "c", { afterSeq: 1, limit: 2 })).map((message) => message.content)).toEqual(["m7", "m8"]);
    await store.clearMessages(scope, "c");
    const next = await store.appendMessages(scope, "c", [{ role: "user", content: "m9" }]);
    expect(next[0]?.seq).toBe(9);
    expect((await store.getMessages(scope, "c", { afterSeq: 2 })).map((message) => message.content)).toEqual(["m9"]);
  });

  it("expires idle conversations and drops them from listings", async () => {
    const store = redisStore({ client: io, keyPrefix: `${prefix}:ttl`, ttlSeconds: 1 });
    const scope = { tenantId: "t", userId: "u" };
    await store.createConversation(scope, { id: "short" });
    expect(await io.ttl(`${prefix}:ttl:{t:u}:conv:short`)).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    expect(await store.getConversation(scope, "short")).toBeNull();
    expect((await store.listConversations(scope, { limit: 10 })).items).toEqual([]);
  });

  it("encodes scope values so they cannot reach another user's keys", async () => {
    const store = redisStore({ client: io, keyPrefix: `${prefix}:enc` });
    const tricky = { tenantId: "a}:{b", userId: "c:conv:x" };
    const plain = { tenantId: "a", userId: "b" };
    await store.createConversation(tricky, { id: "x" });
    expect(await store.getConversation(plain, "x")).toBeNull();
    expect((await store.listConversations(plain, { limit: 10 })).items).toEqual([]);
    expect(await store.getConversation(tricky, "x")).not.toBeNull();
  });
});
