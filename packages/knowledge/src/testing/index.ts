/**
 * Contract tests for knowledge stores. Runner-agnostic: pass `describe` and `it` from vitest, jest or
 * `node:test`. The store must accept vectors of 3 dimensions. Tests use fresh random tenants, so they can
 * share a database.
 */
import assert from "node:assert/strict";
import { createId } from "@assistkit/server";
import type { ConversationNamespace } from "@assistkit/server";
import type { KnowledgeNamespace, KnowledgeStore, NewPassage, StoredDocument } from "@assistkit/knowledge";

export interface KnowledgeContractApi {
  readonly describe: (name: string, body: () => void) => unknown;
  readonly it: (name: string, body: () => Promise<void>) => unknown;
}

const MODEL = "test/model";

function conversation(overrides: Partial<ConversationNamespace> = {}): ConversationNamespace {
  return { kind: "conversation", tenantId: createId("t"), userId: "u1", conversationId: "c1", ...overrides };
}

function document(id: string, overrides: Partial<StoredDocument> = {}): StoredDocument {
  return { id, name: `${id}.txt`, format: "text", bytes: 10, createdAt: "2026-01-01T00:00:00.000Z", model: MODEL, ...overrides };
}

function passage(ordinal: number, text: string, embedding: readonly number[]): NewPassage {
  return { ordinal, text, embedding, location: `Page ${ordinal + 1}` };
}

const X = [1, 0, 0];
const Y = [0, 1, 0];

/** Verifies a KnowledgeStore implementation, including that no namespace can see another's documents. */
export function knowledgeStoreContract(name: string, api: KnowledgeContractApi, factory: () => KnowledgeStore | Promise<KnowledgeStore>): void {
  const { describe, it } = api;
  const search = (store: KnowledgeStore, namespaces: readonly KnowledgeNamespace[], embedding: readonly number[] = X, limit = 10) =>
    store.search({ namespaces, embedding, model: MODEL, limit });

  describe(`${name}: KnowledgeStore contract`, () => {
    it("stores a document and returns it unchanged", async () => {
      const store = await factory();
      const space = conversation();
      const stored = document("d1", { url: "/d1", hash: "abc", bytes: 5_000_000_000 });
      await store.putDocument(space, stored, [passage(0, "zero", X), passage(1, "one", Y)]);
      assert.deepEqual(await store.getDocument(space, "d1"), stored);
      assert.deepEqual(await store.getPassages(space, "d1", { from: 1, limit: 5 }), [{ ordinal: 1, text: "one", location: "Page 2" }]);
      assert.equal((await store.getPassages(space, "d1", { from: 0, limit: 1 })).length, 1);
    });

    it("lists documents oldest first", async () => {
      const store = await factory();
      const space = conversation();
      await store.putDocument(space, document("new", { createdAt: "2026-02-01T00:00:00.000Z" }), [passage(0, "n", X)]);
      await store.putDocument(space, document("old"), [passage(0, "o", X)]);
      assert.deepEqual((await store.listDocuments(space)).map((item) => item.id), ["old", "new"]);
    });

    it("ranks by similarity and honours the limit", async () => {
      const store = await factory();
      const space = conversation();
      await store.putDocument(space, document("d1"), [passage(0, "far", Y), passage(1, "near", [2, 0.1, 0]), passage(2, "middle", [1, 1, 0])]);
      const hits = await search(store, [space], X, 2);
      assert.deepEqual(hits.map((hit) => hit.text), ["near", "middle"]);
      assert.ok(Math.abs((hits[1]?.score ?? 0) - Math.SQRT1_2) < 1e-4);
      assert.equal(hits[0]?.document.name, "d1.txt");
    });

    it("replaces every passage of a document", async () => {
      const store = await factory();
      const space = conversation();
      await store.putDocument(space, document("d1"), [passage(0, "a", X), passage(1, "b", X)]);
      await store.putDocument(space, document("d1", { name: "renamed.txt" }), [passage(0, "c", X)]);
      assert.deepEqual((await search(store, [space])).map((hit) => hit.text), ["c"]);
      assert.deepEqual((await store.getPassages(space, "d1", { from: 0, limit: 10 })).map((item) => item.text), ["c"]);
      assert.equal((await store.listDocuments(space))[0]?.name, "renamed.txt");
    });

    it("isolates tenants, users and conversations", async () => {
      const store = await factory();
      const owner = conversation();
      await store.putDocument(owner, document("secret"), [passage(0, "secret", X)]);
      const others: KnowledgeNamespace[] = [
        { ...owner, tenantId: createId("t") },
        { ...owner, userId: "u2" },
        { ...owner, conversationId: "c2" },
        { kind: "shared" },
        { kind: "shared", tenantId: owner.tenantId },
      ];
      for (const other of others) {
        assert.equal(await store.getDocument(other, "secret"), null);
        assert.deepEqual(await store.getPassages(other, "secret", { from: 0, limit: 10 }), []);
        assert.equal((await store.listDocuments(other)).some((item) => item.id === "secret"), false);
        assert.equal((await search(store, [other])).some((hit) => hit.text === "secret"), false);
        assert.equal(await store.deleteDocument(other, "secret"), false);
        if (other.kind === "conversation") await store.deleteNamespace(other);
      }
      assert.equal((await search(store, [owner])).length, 1);
    });

    it("keeps equal ids in different conversations apart", async () => {
      const store = await factory();
      const first = conversation();
      const second = { ...first, conversationId: "c2" };
      await store.putDocument(first, document("same"), [passage(0, "first", X)]);
      await store.putDocument(second, document("same"), [passage(0, "second", X)]);
      assert.deepEqual((await search(store, [first])).map((hit) => hit.text), ["first"]);
      assert.equal((await search(store, [first, second])).length, 2);
    });

    it("lists shared documents with their tenant", async () => {
      const store = await factory();
      const tenantId = createId("t");
      const id = createId("doc");
      await store.putDocument({ kind: "shared", tenantId }, document(id), [passage(0, "s", X)]);
      const uploaded = conversation();
      await store.putDocument(uploaded, document("upload"), [passage(0, "u", X)]);
      const shared = await store.listShared();
      assert.equal(shared.find((entry) => entry.document.id === id)?.namespace.tenantId, tenantId);
      assert.equal(shared.some((entry) => entry.document.id === "upload"), false);
      assert.equal(await store.deleteDocument({ kind: "shared", tenantId }, id), true);
    });

    it("ignores documents indexed with another model", async () => {
      const store = await factory();
      const space = conversation();
      await store.putDocument(space, document("d1", { model: "other/model" }), [passage(0, "a", X)]);
      assert.deepEqual(await search(store, [space]), []);
    });

    it("deletes documents and whole conversations", async () => {
      const store = await factory();
      const space = conversation();
      await store.putDocument(space, document("d1"), [passage(0, "a", X)]);
      await store.putDocument(space, document("d2"), [passage(0, "b", X)]);
      assert.equal(await store.deleteDocument(space, "d1"), true);
      assert.equal(await store.deleteDocument(space, "d1"), false);
      assert.deepEqual((await search(store, [space])).map((hit) => hit.text), ["b"]);
      await store.deleteNamespace(space);
      assert.deepEqual(await store.listDocuments(space), []);
      assert.deepEqual(await search(store, [space]), []);
    });

    it("finds exact terms, most matches first, if it supports them", async () => {
      const store = await factory();
      if (!store.searchTerms) return;
      const space = conversation();
      const other = { ...space, conversationId: "c2" };
      await store.putDocument(space, document("d1"), [passage(0, "nothing here", X), passage(1, "Part KX-4471 and 100%", Y), passage(2, "part kx-4471", X), passage(3, "KX_4471", X)]);
      await store.putDocument(space, document("d2", { model: "other/model" }), [passage(0, "KX-4471", X)]);
      await store.putDocument(other, document("d3"), [passage(0, "KX-4471 elsewhere", X)]);
      const find = async (terms: readonly string[], limit = 10) => (await store.searchTerms?.({ namespaces: [space], embedding: X, model: MODEL, limit, terms }))?.map((hit) => hit.text);
      assert.deepEqual(await find(["kx-4471"]), ["part kx-4471", "Part KX-4471 and 100%"]);
      assert.deepEqual(await find(["KX-4471", "100%"]), ["Part KX-4471 and 100%", "part kx-4471"]);
      assert.deepEqual(await find(["KX-4471", "100%"], 1), ["Part KX-4471 and 100%"]);
      // Terms are text, not patterns.
      assert.deepEqual(await find(["%"]), ["Part KX-4471 and 100%"]);
      assert.deepEqual(await find([".*"]), []);
      assert.deepEqual(await find([]), []);
    });

    it("returns nothing for an empty list of namespaces", async () => {
      assert.deepEqual(await search(await factory(), []), []);
    });
  });
}
