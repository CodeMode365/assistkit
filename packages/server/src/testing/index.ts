/**
 * Contract test suites for storage adapters. Runner-agnostic: pass `describe` and `it` from
 * vitest, jest or `node:test`. Each test uses a fresh random tenant, so suites can share one
 * database with other data and with each other.
 *
 * ```ts
 * import { describe, it } from "vitest";
 * import { conversationStoreContract } from "@assistkit/server/testing";
 * conversationStoreContract("postgres", { describe, it }, () => postgresStore({ client: pool }));
 * ```
 */
import assert from "node:assert/strict";
import { createId, isAssistantError, type ErrorCode } from "@assistkit/core";
// The package's own entry, by name, so the bundled subpath shares one module instance with it.
import type { ConversationStore, MemoryStore, NewMessage, PendingRun, Scope } from "@assistkit/server";

export interface ContractTestApi {
  readonly describe: (name: string, body: () => void) => unknown;
  readonly it: (name: string, body: () => Promise<void>) => unknown;
}

export type StoreFactory<T> = () => T | Promise<T>;

export interface ContractOptions {
  /** Set when the store drops old messages beyond a cap (the cap must be at least 20). */
  readonly trimsMessages?: boolean | undefined;
}

function freshScope(userId = "user-1"): Scope {
  return { tenantId: `t_${createId().slice(0, 12)}`, userId };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rejectsWithCode(promise: Promise<unknown>, code: ErrorCode): Promise<void> {
  await assert.rejects(promise, (error: unknown) => isAssistantError(error) && error.code === code);
}

function isIsoDate(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && value.endsWith("Z");
}

const PENDING: PendingRun = {
  runId: "run_1",
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:15:00.000Z",
  step: 2,
  toolCallsUsed: 3,
  calls: [{ toolCallId: "call_1", toolName: "cancel_order", arguments: '{"id":"42"}', description: "Cancel order 42" }],
};

/** Verifies a ConversationStore implementation against the behaviour the runtime relies on. */
export function conversationStoreContract(name: string, api: ContractTestApi, factory: StoreFactory<ConversationStore>, options: ContractOptions = {}): void {
  const { describe, it } = api;
  describe(`ConversationStore contract: ${name}`, () => {
    it("creates and reads conversations", async () => {
      const store = await factory();
      const scope = freshScope();
      const created = await store.createConversation(scope, { id: "conv-a", title: "Order help", metadata: { channel: "web", nested: { n: 1 } } });
      assert.equal(created.id, "conv-a");
      assert.equal(created.tenantId, scope.tenantId);
      assert.equal(created.userId, scope.userId);
      assert.equal(created.title, "Order help");
      assert.deepEqual(created.metadata, { channel: "web", nested: { n: 1 } });
      assert.equal(created.lastSeq, 0);
      assert.ok(isIsoDate(created.createdAt) && isIsoDate(created.updatedAt), "timestamps are ISO-8601 UTC strings");
      assert.equal(created.summary, undefined);
      assert.equal(created.pending, undefined);
      assert.deepEqual(await store.getConversation(scope, "conv-a"), created);

      const generated = await store.createConversation(scope);
      assert.match(generated.id, /^[A-Za-z0-9_-]{1,128}$/);
      assert.equal(generated.title, undefined);
      assert.equal(await store.getConversation(scope, "missing"), null);
    });

    it("rejects duplicate ids with CONFLICT", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "dup" });
      await rejectsWithCode(store.createConversation(scope, { id: "dup" }), "CONFLICT");
    });

    it("isolates users and tenants", async () => {
      const store = await factory();
      const alice = freshScope("alice");
      const bob: Scope = { tenantId: alice.tenantId, userId: "bob" };
      const otherTenant: Scope = { tenantId: `${alice.tenantId}x`, userId: "alice" };
      await store.createConversation(alice, { id: "shared", title: "alice" });
      await store.appendMessages(alice, "shared", [{ role: "user", content: "alice secret" }]);
      await store.createConversation(bob, { id: "shared", title: "bob" });

      for (const intruder of [bob, otherTenant]) {
        assert.deepEqual(await store.getMessages(intruder, "shared"), [], "messages are not visible across scopes");
        assert.equal((await store.listConversations(intruder, { limit: 10 })).items.some((item) => item.title === "alice"), false);
      }
      assert.equal(await store.getConversation(otherTenant, "shared"), null);
      assert.equal(await store.updateConversation(otherTenant, "shared", { title: "hijacked" }), null);
      assert.equal(await store.deleteConversation(otherTenant, "shared"), false);
      await rejectsWithCode(store.appendMessages(otherTenant, "shared", [{ role: "user", content: "x" }]), "NOT_FOUND");
      await store.clearMessages(otherTenant, "shared");
      assert.equal((await store.getConversation(alice, "shared"))?.title, "alice");
      assert.equal((await store.getMessages(alice, "shared")).length, 1);
      assert.equal((await store.getConversation(bob, "shared"))?.title, "bob");
    });

    it("lists most recently updated first, with cursors", async () => {
      const store = await factory();
      const scope = freshScope();
      for (const id of ["a", "b", "c", "d", "e"]) {
        await store.createConversation(scope, { id });
        await sleep(3);
      }
      await store.appendMessages(scope, "b", [{ role: "user", content: "bump" }]);
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page += 1) {
        const result = await store.listConversations(scope, { limit: 2, ...(cursor !== undefined ? { cursor } : {}) });
        seen.push(...result.items.map((item) => item.id));
        cursor = result.nextCursor;
        if (cursor === undefined) break;
        assert.equal(result.items.length, 2);
      }
      assert.deepEqual(seen, ["b", "e", "d", "c", "a"]);
      assert.deepEqual((await store.listConversations(freshScope(), { limit: 5 })).items, []);
    });

    it("updates title, metadata, summary and pending state", async () => {
      const store = await factory();
      const scope = freshScope();
      const created = await store.createConversation(scope, { id: "u", title: "old", metadata: { a: 1 } });
      await sleep(3);
      const updated = await store.updateConversation(scope, "u", {
        title: "new",
        metadata: { b: 2 },
        summary: { text: "Summary so far", throughSeq: 4 },
        pending: PENDING,
      });
      assert.ok(updated);
      assert.equal(updated.title, "new");
      assert.deepEqual(updated.metadata, { b: 2 });
      assert.deepEqual(updated.summary, { text: "Summary so far", throughSeq: 4 });
      assert.deepEqual(updated.pending, PENDING);
      assert.ok(updated.updatedAt > created.updatedAt, "updatedAt advances");
      assert.deepEqual(await store.getConversation(scope, "u"), updated);

      const kept = await store.updateConversation(scope, "u", { title: "newer" });
      assert.deepEqual(kept?.summary, updated.summary, "fields absent from the patch are kept");
      assert.deepEqual(kept.pending, PENDING);
      const cleared = await store.updateConversation(scope, "u", { summary: null, pending: null });
      assert.equal(cleared?.summary, undefined);
      assert.equal(cleared?.pending, undefined);
      assert.equal(cleared?.title, "newer");
      assert.equal(await store.updateConversation(scope, "missing", { title: "x" }), null);
    });

    it("appends messages with consecutive sequence numbers and keeps every field", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "m" });
      const batch: NewMessage[] = [
        { role: "user", content: "What is the status of order 42?", metadata: { source: "widget" } },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_1", name: "order_status", arguments: '{"id":"42"}' }],
          usage: { inputTokens: 12, outputTokens: 3, totalTokens: 15 },
        },
        { role: "tool", content: '{"status":"shipped"}', toolCallId: "call_1", toolName: "order_status" },
        { role: "tool", content: "failed", toolCallId: "call_2", toolName: "refund", isError: true },
      ];
      const stored = await store.appendMessages(scope, "m", batch);
      assert.deepEqual(
        stored.map((message) => message.seq),
        [1, 2, 3, 4],
      );
      for (const message of stored) {
        assert.match(message.id, /^[A-Za-z0-9_-]{1,128}$/);
        assert.ok(isIsoDate(message.createdAt));
      }
      assert.deepEqual(stored[0]?.metadata, { source: "widget" });
      assert.deepEqual(stored[1]?.toolCalls, [{ id: "call_1", name: "order_status", arguments: '{"id":"42"}' }]);
      assert.deepEqual(stored[1].usage, { inputTokens: 12, outputTokens: 3, totalTokens: 15 });
      assert.equal(stored[2]?.toolCallId, "call_1");
      assert.equal(stored[2].toolName, "order_status");
      assert.equal(stored[2].isError, undefined);
      assert.equal(stored[3]?.isError, true);

      const read = await store.getMessages(scope, "m");
      assert.deepEqual(read, stored);
      const more = await store.appendMessages(scope, "m", [{ role: "user", content: "thanks", id: "client-id-1", createdAt: "2026-02-03T04:05:06.007Z" }]);
      assert.equal(more[0]?.seq, 5);
      assert.equal(more[0].id, "client-id-1");
      assert.equal(more[0].createdAt, "2026-02-03T04:05:06.007Z");
      assert.equal((await store.getConversation(scope, "m"))?.lastSeq, 5);
      assert.deepEqual(await store.appendMessages(scope, "m", []), []);
      await rejectsWithCode(store.appendMessages(scope, "missing", [{ role: "user", content: "x" }]), "NOT_FOUND");
    });

    it("never assigns the same sequence number twice under concurrency", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "race" });
      await Promise.all(
        Array.from({ length: 8 }, (_unused, index) =>
          store.appendMessages(scope, "race", [
            { role: "user", content: `q${index}` },
            { role: "assistant", content: `a${index}` },
          ]),
        ),
      );
      const seqs = (await store.getMessages(scope, "race")).map((message) => message.seq);
      assert.deepEqual(seqs, Array.from({ length: 16 }, (_unused, index) => index + 1));
      // Each pair stays adjacent: an append is atomic.
      const messages = await store.getMessages(scope, "race");
      for (let index = 0; index < messages.length; index += 2) {
        assert.equal(messages[index]?.content.slice(1), messages[index + 1]?.content.slice(1));
      }
    });

    it("returns the most recent messages for limit and filters by afterSeq", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "w" });
      await store.appendMessages(
        scope,
        "w",
        Array.from({ length: 10 }, (_unused, index) => ({ role: "user" as const, content: `m${index + 1}` })),
      );
      const contents = async (options: { limit?: number; afterSeq?: number }) => (await store.getMessages(scope, "w", options)).map((message) => message.content);
      assert.deepEqual(await contents({ limit: 3 }), ["m8", "m9", "m10"]);
      assert.deepEqual(await contents({ afterSeq: 7 }), ["m8", "m9", "m10"]);
      assert.deepEqual(await contents({ afterSeq: 2, limit: 2 }), ["m9", "m10"]);
      assert.deepEqual(await contents({ afterSeq: 10 }), []);
      assert.deepEqual(await store.getMessages(scope, "missing"), []);
    });

    it("replaces the content and metadata of saved messages, if it supports that", async () => {
      const store = await factory();
      if (!store.updateMessages) return;
      const scope = freshScope();
      await store.createConversation(scope, { id: "r" });
      const saved = await store.appendMessages(scope, "r", [
        { role: "user", content: "one", metadata: { keep: true } },
        { role: "tool", content: "secret", toolCallId: "call_1", toolName: "search", isError: true, metadata: { sources: ["secret"], empty: [] } },
        { role: "assistant", content: "three", metadata: { gone: true } },
        { role: "assistant", content: "four" },
      ]);
      const before = await store.getConversation(scope, "r");
      const [one, two, three, four] = saved.map((message) => message.seq);
      await store.updateMessages(scope, "r", [
        { seq: two ?? 0, content: "removed", metadata: { sources: [], note: "é \"quoted\"" } },
        { seq: three ?? 0, content: "" },
        { seq: four ?? 0, content: "4", metadata: { added: 1 } },
        { seq: 999, content: "nothing there" },
      ]);
      const { metadata: _removed, ...third } = saved[2] ?? {};
      assert.deepEqual(await store.getMessages(scope, "r"), [
        saved[0],
        { ...saved[1], content: "removed", metadata: { sources: [], note: "é \"quoted\"" } },
        { ...third, content: "" },
        { ...saved[3], content: "4", metadata: { added: 1 } },
      ]);
      assert.deepEqual(await store.getConversation(scope, "r"), before, "the conversation itself does not change");
      for (const other of [{ ...scope, userId: "someone-else" }, { ...scope, tenantId: createId("t") }]) await store.updateMessages(other, "r", [{ seq: one ?? 0, content: "hijacked" }]);
      assert.equal((await store.getMessages(scope, "r"))[0]?.content, "one");
      const next = await store.appendMessages(scope, "r", [{ role: "user", content: "five" }]);
      assert.equal(next[0]?.seq, (four ?? 0) + 1);
    });

    it("clears messages and the summary but keeps the conversation and its sequence", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "c", title: "keep me" });
      await store.appendMessages(scope, "c", [{ role: "user", content: "one" }, { role: "assistant", content: "two" }]);
      await store.updateConversation(scope, "c", { summary: { text: "s", throughSeq: 2 }, pending: PENDING });
      await store.clearMessages(scope, "c");
      const record = await store.getConversation(scope, "c");
      assert.equal(record?.title, "keep me");
      assert.equal(record.summary, undefined);
      assert.equal(record.pending, undefined);
      assert.deepEqual(await store.getMessages(scope, "c"), []);
      const next = await store.appendMessages(scope, "c", [{ role: "user", content: "three" }]);
      assert.ok((next[0]?.seq ?? 0) > 2, "sequence numbers are never reused");
      await store.clearMessages(scope, "missing");
    });

    it("deletes conversations with their messages", async () => {
      const store = await factory();
      const scope = freshScope();
      await store.createConversation(scope, { id: "d" });
      await store.appendMessages(scope, "d", [{ role: "user", content: "bye" }]);
      assert.equal(await store.deleteConversation(scope, "d"), true);
      assert.equal(await store.getConversation(scope, "d"), null);
      assert.deepEqual(await store.getMessages(scope, "d"), []);
      assert.equal(await store.deleteConversation(scope, "d"), false);
      const again = await store.createConversation(scope, { id: "d" });
      assert.equal(again.lastSeq, 0, "a re-created conversation starts fresh");
      assert.deepEqual(await store.getMessages(scope, "d"), []);
    });

    it("returns copies that callers cannot use to change stored data", async () => {
      const store = await factory();
      const scope = freshScope();
      const record = await store.createConversation(scope, { id: "copy", metadata: { a: 1 } });
      (record.metadata as Record<string, unknown>)["a"] = 2;
      const [message] = await store.appendMessages(scope, "copy", [{ role: "user", content: "x", metadata: { b: 1 } }]);
      (message?.metadata as Record<string, unknown>)["b"] = 2;
      assert.deepEqual((await store.getConversation(scope, "copy"))?.metadata, { a: 1 });
      assert.deepEqual((await store.getMessages(scope, "copy"))[0]?.metadata, { b: 1 });
    });

    if (options.trimsMessages !== true) {
      it("keeps long histories", async () => {
        const store = await factory();
        const scope = freshScope();
        await store.createConversation(scope, { id: "long" });
        for (let batch = 0; batch < 5; batch += 1) {
          await store.appendMessages(scope, "long", Array.from({ length: 50 }, (_unused, index) => ({ role: "user" as const, content: `${batch}-${index}` })));
        }
        const all = await store.getMessages(scope, "long");
        assert.equal(all.length, 250);
        assert.equal(all.at(-1)?.seq, 250);
      });
    }
  });
}

/** Verifies a MemoryStore (long-term facts) implementation. */
export function memoryStoreContract(name: string, api: ContractTestApi, factory: StoreFactory<MemoryStore>): void {
  const { describe, it } = api;
  describe(`MemoryStore contract: ${name}`, () => {
    it("adds and lists facts newest first", async () => {
      const store = await factory();
      const scope = freshScope();
      const first = await store.addFact(scope, { content: "Prefers email", metadata: { source: "chat" } });
      assert.match(first.id, /^[A-Za-z0-9_-]{1,128}$/);
      assert.equal(first.content, "Prefers email");
      assert.deepEqual(first.metadata, { source: "chat" });
      assert.ok(isIsoDate(first.createdAt));
      await store.addFact(scope, { content: "Lives in Oslo" });
      await store.addFact(scope, { content: "Has a dog" });
      assert.deepEqual(
        (await store.listFacts(scope)).map((fact) => fact.content),
        ["Has a dog", "Lives in Oslo", "Prefers email"],
      );
      assert.deepEqual(
        (await store.listFacts(scope, { limit: 2 })).map((fact) => fact.content),
        ["Has a dog", "Lives in Oslo"],
      );
      const listed = (await store.listFacts(scope)).find((fact) => fact.id === first.id);
      assert.deepEqual(listed, first);
    });

    it("isolates users and tenants", async () => {
      const store = await factory();
      const alice = freshScope("alice");
      const bob: Scope = { tenantId: alice.tenantId, userId: "bob" };
      const otherTenant: Scope = { tenantId: `${alice.tenantId}x`, userId: "alice" };
      const fact = await store.addFact(alice, { content: "alice only" });
      assert.deepEqual(await store.listFacts(bob), []);
      assert.deepEqual(await store.listFacts(otherTenant), []);
      assert.equal(await store.deleteFact(bob, fact.id), false);
      await store.clearFacts(otherTenant);
      assert.equal((await store.listFacts(alice)).length, 1);
    });

    it("deletes one fact or all facts of a scope", async () => {
      const store = await factory();
      const scope = freshScope();
      const keep = await store.addFact(scope, { content: "keep" });
      const drop = await store.addFact(scope, { content: "drop" });
      assert.equal(await store.deleteFact(scope, drop.id), true);
      assert.equal(await store.deleteFact(scope, drop.id), false);
      assert.deepEqual((await store.listFacts(scope)).map((fact) => fact.id), [keep.id]);
      await store.clearFacts(scope);
      assert.deepEqual(await store.listFacts(scope), []);
      await store.addFact(scope, { content: "after clear" });
      assert.equal((await store.listFacts(scope)).length, 1);
    });
  });
}
