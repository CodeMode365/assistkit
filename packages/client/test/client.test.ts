import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createMockProvider, type MockProvider } from "@assistkit/core/testing";
import { createAssistant, createTool, type AssistantConfig, type Principal } from "@assistkit/server";
import type { AssistantHandlerOptions } from "@assistkit/server/http";
import { createNodeHandler } from "@assistkit/server/node";
import { createAssistantClient, createChatStore, type ChatState, type StorageLike, type StreamEvent } from "@assistkit/client";

const SECRET = "client-test-secret-client-test-secret-01";
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

function memory(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) };
}

const authenticate = ({ request }: { request: Request }): Principal | null => {
  const header = request.headers.get("authorization");
  return header?.startsWith("Bearer ") ? { userId: header.slice(7) } : null;
};

async function live(config: Partial<AssistantConfig> = {}, options: Partial<AssistantHandlerOptions> = {}, provider: MockProvider = createMockProvider()) {
  const assistant = createAssistant({ name: "Live", provider, ...config });
  await assistant.initialize();
  const paths: string[] = [];
  const handler = createNodeHandler(assistant, { basePath: "/api/assistant", anonymous: { secret: SECRET }, ...options });
  const server = createServer((req, res) => {
    paths.push(`${req.method ?? ""} ${req.url ?? ""}`);
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { assistant, provider, paths, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/assistant` };
}

function track(store: { subscribe(listener: () => void): () => void; getState(): ChatState }): ChatState["status"][] {
  const statuses: ChatState["status"][] = [store.getState().status];
  store.subscribe(() => {
    const status = store.getState().status;
    if (statuses.at(-1) !== status) statuses.push(status);
  });
  return statuses;
}

describe("AssistantClient against a live handler", () => {
  it("reads config and health", async () => {
    const { endpoint } = await live({ ui: { title: "Help" } });
    const client = createAssistantClient({ endpoint, anonymous: { storage: null } });
    expect(await client.getConfig()).toMatchObject({ name: "Live", ui: { title: "Help" }, features: { anonymousSessions: true } });
    expect(await client.health()).toEqual({ status: "ok", ready: true });
  });

  it("obtains one anonymous session on demand and reuses it", async () => {
    const { endpoint, paths } = await live();
    const storage = memory();
    const client = createAssistantClient({ endpoint, anonymous: { storage } });
    const [a, b] = await Promise.all([client.sendMessage({ message: "one" }), client.sendMessage({ message: "two" })]);
    expect([a.message.content, b.message.content]).toEqual(["Echo: one", "Echo: two"]);
    await client.sendMessage({ message: "three" });
    expect(paths.filter((path) => path.endsWith("/sessions"))).toHaveLength(1);
    expect([...storage.values.values()][0]).toMatch(/^[a-f0-9]{32}\./);
  });

  it("uses host authentication headers instead of sessions", async () => {
    const { endpoint, paths } = await live({}, { authenticate, anonymous: undefined });
    const client = createAssistantClient({ endpoint, headers: async () => ({ authorization: "Bearer user-7" }) });
    await client.sendMessage({ message: "hi", conversationId: "mine" });
    expect((await client.conversations.list()).conversations.map((conversation) => conversation.id)).toEqual(["mine"]);
    expect(paths.some((path) => path.endsWith("/sessions"))).toBe(false);
    const stranger = createAssistantClient({ endpoint, anonymous: false });
    await expect(stranger.sendMessage({ message: "hi" })).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 });
  });

  it("streams events and reports server validation errors with their safe message", async () => {
    const { endpoint } = await live({}, {}, createMockProvider({ chunkSize: 2 }));
    const client = createAssistantClient({ endpoint, anonymous: { storage: null } });
    const received: StreamEvent[] = [];
    for await (const event of client.streamMessage({ message: "hello" })) received.push(event);
    expect(received.map((event) => event.type)).toEqual(["run.started", ...Array<string>(6).fill("text.delta"), "run.completed"]);
    await expect(client.sendMessage({ message: "x", conversationId: "bad id" })).rejects.toMatchObject({ code: "VALIDATION_ERROR", status: 400 });
  });

  it("aborts a stream and the server run", async () => {
    const provider = createMockProvider({ chunkSize: 1, chunkDelayMs: 15, fallback: { content: "a slow and rather long answer" } });
    const { endpoint, assistant } = await live({}, {}, provider);
    const client = createAssistantClient({ endpoint, anonymous: { storage: null } });
    const controller = new AbortController();
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const event of client.streamMessage({ message: "go" }, { signal: controller.signal })) {
          seen.push(event.type);
          if (event.type === "text.delta") controller.abort();
        }
      })(),
    ).rejects.toMatchObject({ code: "ABORTED" });
    expect(seen).toContain("text.delta");
    await expect.poll(() => assistant.activeRuns, { timeout: 3_000 }).toBe(0);
  });

  it("treats a stream that ends early as a network error", async () => {
    const body = 'event: run.started\ndata: {"type":"run.started","runId":"r"}\n\n';
    const client = createAssistantClient({
      endpoint: "https://example.test/api",
      anonymous: false,
      fetch: () => Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } })),
    });
    await expect(
      (async () => {
        for await (const _event of client.streamMessage({ message: "x" })) {
          // Drain.
        }
      })(),
    ).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  });

  it("maps unreachable servers and non-JSON errors", async () => {
    const offline = createAssistantClient({ endpoint: "http://127.0.0.1:9/api", anonymous: false });
    await expect(offline.getConfig()).rejects.toMatchObject({ code: "NETWORK_ERROR" });
    const proxy = createAssistantClient({ endpoint: "https://example.test", anonymous: false, fetch: () => Promise.resolve(new Response("<html>Bad gateway</html>", { status: 502 })) });
    await expect(proxy.getConfig()).rejects.toMatchObject({ code: "INTERNAL_ERROR", status: 502, message: "Request failed with status 502." });
  });
});

describe("ChatStore against a live handler", () => {
  it("sends, streams and remembers the conversation", async () => {
    const { endpoint } = await live({}, {}, createMockProvider({ chunkSize: 4 }));
    const storage = memory();
    const client = createAssistantClient({ endpoint, anonymous: { storage } });
    const store = createChatStore(client, { persist: storage, context: () => ({ page: "/pricing" }) });
    const statuses = track(store);
    await store.send("  hello there  ");
    const state = store.getState();
    expect(statuses).toEqual(["idle", "submitting", "streaming", "idle"]);
    expect(state.messages.map((message) => [message.role, message.content, message.status])).toEqual([
      ["user", "hello there", "complete"],
      ["assistant", "Echo: hello there", "complete"],
    ]);
    expect(state.conversationId).toMatch(/^conv_/);

    const reloaded = createChatStore(client, { persist: storage });
    await reloaded.restore();
    expect(reloaded.getState().messages.map((message) => message.content)).toEqual(["hello there", "Echo: hello there"]);
    expect(reloaded.getState().conversationId).toBe(state.conversationId);
  });

  it("splits text around tool calls like the server stores it and tracks tool activity", async () => {
    const lookup = createTool({ name: "lookup_order", description: "Look up", parameters: z.object({}), execute: () => "shipped" });
    const provider = createMockProvider({ responses: [{ content: "Checking.", toolCalls: [{ name: "lookup_order", id: "t1" }] }, { content: "It shipped." }] });
    const { endpoint } = await live({ tools: [lookup] }, {}, provider);
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage: null } }));
    await store.send("where is my order?");
    expect(store.getState().messages.map((message) => message.content)).toEqual(["where is my order?", "Checking.", "It shipped."]);
    expect(store.getState().tools).toEqual([{ toolCallId: "t1", toolName: "lookup_order", status: "success" }]);
  });

  it("waits for approval and continues after it", async () => {
    const executed: string[] = [];
    const refund = createTool({
      name: "refund",
      description: "Refund",
      parameters: z.object({ amount: z.number() }),
      permission: "approval",
      describeCall: ({ amount }) => `Refund $${amount}`,
      execute: ({ amount }) => {
        executed.push(String(amount));
        return "refunded";
      },
    });
    const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "refund", arguments: { amount: 20 }, id: "r1" }] }, { content: "Refund issued." }] });
    const { endpoint } = await live({ tools: [refund] }, {}, provider);
    const storage = memory();
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage } }), { persist: storage });
    await store.send("refund me");
    expect(store.getState()).toMatchObject({ status: "awaiting_approval", pendingApprovals: [{ toolCallId: "r1", description: "Refund $20" }] });

    // A reload shows the same pending request.
    const reloaded = createChatStore(createAssistantClient({ endpoint, anonymous: { storage } }), { persist: storage });
    await reloaded.restore();
    expect(reloaded.getState()).toMatchObject({ status: "awaiting_approval", pendingApprovals: [{ toolCallId: "r1" }] });

    await reloaded.respondToApprovals([{ toolCallId: "r1", approved: true }]);
    expect(executed).toEqual(["20"]);
    expect(reloaded.getState()).toMatchObject({ status: "idle", pendingApprovals: [] });
    expect(reloaded.getState().messages.at(-1)?.content).toBe("Refund issued.");
  });

  it("stops a run and keeps the partial answer", async () => {
    const provider = createMockProvider({ chunkSize: 1, chunkDelayMs: 15, fallback: { content: "a long streamed answer" } });
    const { endpoint, assistant } = await live({}, {}, provider);
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage: null } }));
    const unsubscribe = store.subscribe(() => {
      const last = store.getState().messages.at(-1);
      if (last?.role === "assistant" && last.content.length >= 3) store.stop();
    });
    await store.send("go");
    unsubscribe();
    const last = store.getState().messages.at(-1);
    expect(store.getState().status).toBe("idle");
    expect(last?.status).toBe("stopped");
    expect(last?.content.length).toBeLessThan("a long streamed answer".length);
    await expect.poll(() => assistant.activeRuns, { timeout: 3_000 }).toBe(0);
  });

  it("reports errors and retries", async () => {
    const provider = createMockProvider({ responses: [{ error: new Error("upstream exploded with token sk-1") }] });
    const { endpoint } = await live({}, {}, provider);
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage: null } }));
    await store.send("hello");
    expect(store.getState()).toMatchObject({ status: "error", error: { code: "PROVIDER_ERROR" } });
    expect(JSON.stringify(store.getState())).not.toContain("sk-1");
    await store.retry();
    expect(store.getState().status).toBe("idle");
    expect(store.getState().messages.map((message) => message.content)).toEqual(["hello", "Echo: hello"]);
  });

  it("works without streaming, ignores sends while busy and starts new conversations", async () => {
    const { endpoint } = await live();
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage: null } }), { stream: false });
    const first = store.send("one");
    await store.send("ignored while busy");
    await first;
    expect(store.getState().messages.map((message) => message.content)).toEqual(["one", "Echo: one"]);
    const previous = store.getState().conversationId;
    store.startNew();
    expect(store.getState()).toMatchObject({ messages: [], conversationId: undefined, status: "idle" });
    await store.send("two");
    expect(store.getState().conversationId).not.toBe(previous);
  });

  it("starts fresh when a remembered conversation belongs to someone else", async () => {
    const { endpoint } = await live();
    const storage = memory();
    storage.setItem("assistkit:conversation:" + endpoint, "someone-elses");
    const store = createChatStore(createAssistantClient({ endpoint, anonymous: { storage: null } }), { persist: storage });
    await store.restore();
    expect(store.getState()).toMatchObject({ status: "idle", conversationId: undefined, messages: [], error: undefined });
    expect(storage.values.size).toBe(0);
  });
});
