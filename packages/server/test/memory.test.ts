import { describe, expect, it } from "vitest";
import { ConflictError, NotFoundError, createAssistant, InMemoryStore, type Scope } from "@assistkit/server";
import { createMockProvider } from "@assistkit/core/testing";

const alice: Scope = { tenantId: "t", userId: "alice" };
const bob: Scope = { tenantId: "t", userId: "bob" };

describe("InMemoryStore", () => {
  it("creates, lists with cursors, updates and deletes conversations per scope", async () => {
    let now = 1_000;
    const store = new InMemoryStore({ now: () => now });
    for (const id of ["a", "b", "c"]) {
      await store.createConversation(alice, { id, title: id });
      now += 10;
    }
    await expect(store.createConversation(alice, { id: "a" })).rejects.toBeInstanceOf(ConflictError);
    const first = await store.listConversations(alice, { limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(["c", "b"]);
    const second = await store.listConversations(alice, { limit: 2, cursor: first.nextCursor });
    expect(second.items.map((item) => item.id)).toEqual(["a"]);
    expect(second.nextCursor).toBeUndefined();
    expect((await store.listConversations(bob, { limit: 10 })).items).toEqual([]);
    expect(await store.updateConversation(bob, "a", { title: "x" })).toBeNull();
    expect(await store.deleteConversation(bob, "a")).toBe(false);
    expect(await store.deleteConversation(alice, "a")).toBe(true);
  });

  it("assigns sequence numbers, returns the most recent messages and caps history", async () => {
    const store = new InMemoryStore({ maxMessagesPerConversation: 3 });
    await store.createConversation(alice, { id: "c" });
    await expect(store.appendMessages(bob, "c", [{ role: "user", content: "x" }])).rejects.toBeInstanceOf(NotFoundError);
    await store.appendMessages(alice, "c", [1, 2, 3, 4].map((index) => ({ role: "user" as const, content: `m${index}` })));
    const all = await store.getMessages(alice, "c");
    expect(all.map((message) => [message.seq, message.content])).toEqual([
      [2, "m2"],
      [3, "m3"],
      [4, "m4"],
    ]);
    expect((await store.getMessages(alice, "c", { limit: 1 })).map((message) => message.content)).toEqual(["m4"]);
    expect((await store.getMessages(alice, "c", { afterSeq: 3 })).map((message) => message.content)).toEqual(["m4"]);
  });

  it("returns copies so callers cannot mutate stored state", async () => {
    const store = new InMemoryStore();
    await store.createConversation(alice, { id: "c", metadata: { a: 1 } });
    const record = await store.getConversation(alice, "c");
    (record?.metadata as Record<string, unknown>)["a"] = 2;
    expect((await store.getConversation(alice, "c"))?.metadata).toEqual({ a: 1 });
  });

  it("evicts the least recently updated conversations beyond the bound", async () => {
    let now = 0;
    const store = new InMemoryStore({ maxConversations: 2, now: () => (now += 1) });
    await store.createConversation(alice, { id: "a" });
    await store.createConversation(alice, { id: "b" });
    await store.appendMessages(alice, "a", [{ role: "user", content: "touch" }]);
    await store.createConversation(alice, { id: "c" });
    expect(await store.getConversation(alice, "b")).toBeNull();
    expect(await store.getConversation(alice, "a")).not.toBeNull();
  });

  it("expires idle conversations lazily", async () => {
    let now = 0;
    const store = new InMemoryStore({ ttlMs: 100, now: () => now });
    await store.createConversation(alice, { id: "c" });
    now = 101;
    expect(await store.getConversation(alice, "c")).toBeNull();
  });

  it("bounds facts per scope", async () => {
    const store = new InMemoryStore({ maxFactsPerScope: 2 });
    for (const content of ["one", "two", "three"]) await store.addFact(alice, { content });
    expect((await store.listFacts(alice)).map((fact) => fact.content).sort()).toEqual(["three", "two"]);
    expect(await store.listFacts(bob)).toEqual([]);
  });
});

describe("summarisation", () => {
  it("summarises older messages and sends only the summary plus recent history", async () => {
    const summarizer = createMockProvider({ fallback: { content: "User Ada asked about lamps." } });
    const provider = createMockProvider();
    const assistant = createAssistant({
      name: "s",
      provider,
      memory: { summarize: { enabled: true, triggerMessages: 6, keepRecentMessages: 2, provider: summarizer } },
    });
    const principal = { userId: "ada" };
    for (const message of ["one", "two", "three"]) await assistant.chat({ message, conversationId: "c", principal });
    expect(summarizer.requests).toHaveLength(1);
    expect(summarizer.requests[0]?.messages[1]?.content).toContain("user: one");
    const conversation = await assistant.conversations.get(principal, "c");
    expect(conversation?.summary).toEqual({ text: "User Ada asked about lamps.", throughSeq: 4 });

    await assistant.chat({ message: "four", conversationId: "c", principal });
    const request = provider.requests.at(-1);
    const system = request?.messages[0]?.content ?? "";
    expect(system).toContain("<summary>\nUser Ada asked about lamps.\n</summary>");
    expect(request?.messages.slice(1).map((message) => message.content)).toEqual(["three", "Echo: three", "four"]);
  });

  it("keeps working when summarisation fails", async () => {
    const summarizer = createMockProvider({ fallback: { error: new Error("summary model down") } });
    const assistant = createAssistant({ name: "s", provider: createMockProvider(), memory: { summarize: { enabled: true, triggerMessages: 2, provider: summarizer } } });
    const result = await assistant.chat({ message: "hi", conversationId: "c", principal: { userId: "u" } });
    expect(result.content).toBe("Echo: hi");
  });
});
