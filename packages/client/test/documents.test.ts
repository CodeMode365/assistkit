import { createMockProvider, type MockTurn } from "@assistkit/core/testing";
import { createAssistantClient, createChatStore, type StorageLike, type UploadFile } from "@assistkit/client";
import { createKnowledge, type KnowledgeOptions } from "@assistkit/knowledge";
import { createAssistant } from "@assistkit/server";
import { createAssistantHandler } from "@assistkit/server/http";
import { describe, expect, it, vi } from "vitest";

const SECRET = "client-test-secret-client-test-secret-01";
const file = (name: string, content: string): UploadFile => new File([content], name);

function memory(): StorageLike {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) };
}

/** The real handler called in-process. `gate` holds uploads back until it resolves. */
function setup(options: { responses?: MockTurn[]; uploads?: KnowledgeOptions["uploads"]; gate?: Promise<void> } = {}) {
  const knowledge = createKnowledge({
    embedder: { provider: createMockProvider({ embeddingDimensions: 64 }) },
    parsing: { isolation: "inline" },
    uploads: options.uploads ?? { enabled: true, maxFileBytes: 1_000, maxDocuments: 3 },
  });
  const assistant = createAssistant({ name: "Docs", provider: createMockProvider(options.responses ? { responses: options.responses } : {}), knowledge });
  const handler = createAssistantHandler(assistant, { basePath: "/api", anonymous: { secret: SECRET } });
  const requests: string[] = [];
  const client = createAssistantClient({
    endpoint: "http://app.test/api",
    anonymous: { storage: memory() },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      if (request.method === "POST" && request.url.endsWith("/documents")) await options.gate;
      return handler(request);
    },
  });
  return { client, requests };
}

function deferred() {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("client.documents", () => {
  it("uploads, lists and deletes, with a non-ASCII file name", async () => {
    const { client } = setup();
    const document = await client.documents.upload("c1", file("résumé 履歴書.txt", "Hello there"));
    expect(document).toMatchObject({ name: "résumé 履歴書.txt", bytes: 11 });
    expect(await client.documents.list("c1")).toEqual({ documents: [document] });
    await client.documents.delete("c1", document.id);
    expect(await client.documents.list("c1")).toEqual({ documents: [] });
  });

  it("accepts a file name with an unpaired surrogate", async () => {
    const { client } = setup();
    expect((await client.documents.upload("c1", file("bad\uD800.txt", "Hello"))).name).toContain("bad");
  });

  it("reports the server's error", async () => {
    const { client } = setup();
    await expect(client.documents.upload("c1", file("big.txt", "x".repeat(2_000)))).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  });
});

describe("chat store documents", () => {
  it("attaches before the first message, answers with sources, and restores both after a reload", async () => {
    const { client } = setup({ responses: [{ toolCalls: [{ name: "search_documents", arguments: { query: "refund" } }] }, { content: "Ten days [1]." }] });
    const persist = memory();
    const store = createChatStore(client, { persist });
    const attaching = store.attach(file("policy.txt", "Refund takes ten days."));
    expect(store.getState().documents).toMatchObject([{ name: "policy.txt", status: "uploading" }]);
    await attaching;
    expect(store.getState().documents).toMatchObject([{ name: "policy.txt", status: "ready" }]);

    await store.send("How long is a refund?");
    const answer = store.getState().messages.at(-1);
    expect(answer?.sources).toMatchObject([{ number: 1, title: "policy.txt" }]);

    const reloaded = createChatStore(client, { persist });
    await reloaded.restore();
    expect(reloaded.getState().documents).toEqual(store.getState().documents);
    expect(reloaded.getState().messages.at(-1)?.sources).toEqual(answer?.sources);
  });

  it("refuses files over the limits without sending them", async () => {
    const { client, requests } = setup();
    const store = createChatStore(client);
    await store.attach(file("big.txt", "x".repeat(20)), { maxFileBytes: 10 });
    await store.attach(file("extra.txt", "x"), { maxDocuments: 0 });
    expect(store.getState().documents.map((document) => document.error?.code)).toEqual(["PAYLOAD_TOO_LARGE", "CONFLICT"]);
    expect(requests).toEqual([]);
  });

  it("keeps a failed upload with its error, and removes it locally", async () => {
    const { client } = setup();
    const store = createChatStore(client);
    await store.attach(file("empty.txt", ""));
    const [failed] = store.getState().documents;
    expect(failed).toMatchObject({ status: "error", error: { message: expect.any(String) as string } });
    await store.removeDocument(failed!.id);
    expect(store.getState().documents).toEqual([]);
  });

  it("does not send a message while a document uploads", async () => {
    const gate = deferred();
    const { client } = setup({ gate: gate.promise });
    const store = createChatStore(client);
    const attaching = store.attach(file("a.txt", "Hello"));
    await store.send("too early");
    expect(store.getState().messages).toEqual([]);
    gate.resolve();
    await attaching;
    await store.send("now");
    expect(store.getState().messages).toHaveLength(2);
  });

  it("uploads one file at a time and skips a cancelled one", async () => {
    const gate = deferred();
    const { client, requests } = setup({ gate: gate.promise });
    const store = createChatStore(client);
    const first = store.attach(file("a.txt", "Alpha"));
    const second = store.attach(file("b.txt", "Beta"));
    await vi.waitFor(() => expect(requests).toContain("POST /api/conversations/" + store.getState().conversationId! + "/documents"));
    await store.removeDocument(store.getState().documents[1]!.id);
    gate.resolve();
    await Promise.all([first, second]);
    expect(store.getState().documents.map((document) => document.name)).toEqual(["a.txt"]);
    // One 401 before the session exists, then the retry. Nothing for b.txt.
    expect(requests.filter((request) => request.endsWith("/documents"))).toHaveLength(2);
  });

  it("does not leak an unfinished upload into a new conversation", async () => {
    const gate = deferred();
    const { client } = setup({ gate: gate.promise });
    const store = createChatStore(client);
    const attaching = store.attach(file("a.txt", "Alpha"));
    store.startNew();
    gate.resolve();
    await attaching;
    expect(store.getState()).toMatchObject({ documents: [], conversationId: undefined });
    await store.send("hello");
    expect(store.getState().messages).toHaveLength(2);
  });

  it("deletes a document whose upload finished although it was cancelled", async () => {
    const { client } = setup();
    // Ignores the signal: the answer was already on its way when the user cancelled.
    const upload = vi.fn((id: string, sent: UploadFile) => client.documents.upload(id, sent));
    const late = { ...client.documents, upload };
    const store = createChatStore({ ...client, documents: late });
    const attaching = store.attach(file("a.txt", "Alpha"));
    const conversationId = store.getState().conversationId!;
    await vi.waitFor(() => expect(upload).toHaveBeenCalled());
    await store.removeDocument(store.getState().documents[0]!.id);
    await attaching;
    expect(await upload.mock.results[0]?.value).toMatchObject({ name: "a.txt" });
    expect(store.getState().documents).toEqual([]);
    expect(await client.documents.list(conversationId)).toEqual({ documents: [] });
  });

  it("removes the excerpts of a deleted document from the messages", async () => {
    const { client } = setup({ responses: [{ toolCalls: [{ name: "search_documents", arguments: { query: "alpha" } }] }, { content: "Yes [1]" }] });
    const store = createChatStore(client);
    await store.attach(file("a.md", "# Alpha heading\nAlpha excerpt"));
    await store.send("alpha?");
    expect(store.getState().messages.at(-1)?.sources?.[0]?.snippet).toContain("Alpha excerpt");
    expect(store.getState().messages.at(-1)?.sources?.[0]?.location).toBe("Alpha heading");
    await store.removeDocument(store.getState().documents[0]!.id);
    expect(store.getState().messages.at(-1)?.sources?.[0]).toEqual({ number: 1, documentId: expect.any(String) as string, title: "a.md", snippet: "" });
    await store.load(store.getState().conversationId!);
    expect(store.getState().messages.at(-1)?.sources?.[0]).toEqual({ number: 1, documentId: expect.any(String) as string, title: "a.md", snippet: "" });
  });

  it("keeps the document and reports the error when removal fails", async () => {
    const { client } = setup();
    const store = createChatStore({ ...client, documents: { ...client.documents, delete: () => Promise.reject(new Error("offline")) } });
    await store.attach(file("a.txt", "Alpha"));
    await store.removeDocument(store.getState().documents[0]!.id);
    expect(store.getState().documents).toHaveLength(1);
    expect(store.getState().error).toBeDefined();
    store.clearError();
    expect(store.getState().error).toBeUndefined();
  });
});
