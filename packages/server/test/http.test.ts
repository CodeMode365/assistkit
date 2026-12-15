import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { readSSE, SESSION_HEADER, type ChatResponseBody, type StreamEvent } from "@assistkit/core";
import { createMockProvider, type MockProvider } from "@assistkit/core/testing";
import { createAssistant, createTool, ProviderError, type AssistantConfig, type Principal } from "@assistkit/server";
import { createAssistantHandler, SessionTokens, type AssistantHandlerOptions } from "@assistkit/server/http";
import { createNodeHandler, toNodeHandler } from "@assistkit/server/node";

const SECRET = "test-secret-test-secret-test-secret-0123";
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

/** Test identity: the `x-test-user` header stands in for a real session cookie. */
function authenticate({ request }: { request: Request }): Principal | null {
  const user = request.headers.get("x-test-user");
  return user ? { userId: user, tenantId: request.headers.get("x-test-tenant") ?? "acme" } : null;
}

async function serve(config: Partial<AssistantConfig> = {}, options: Partial<AssistantHandlerOptions> = {}, provider: MockProvider = createMockProvider()) {
  const assistant = createAssistant({ name: "Helper", provider, ...config });
  await assistant.initialize();
  const server = createServer(createNodeHandler(assistant, { basePath: "/api/assistant", authenticate, anonymous: { secret: SECRET }, ...options }));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/assistant`;
  const call = (path: string, init: RequestInit & { user?: string; tenant?: string; json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    if (init.user !== undefined) headers.set("x-test-user", init.user);
    if (init.tenant !== undefined) headers.set("x-test-tenant", init.tenant);
    if (init.json !== undefined) headers.set("content-type", "application/json");
    return fetch(`${base}${path}`, { ...init, headers, ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}) });
  };
  return { assistant, provider, base, call };
}

async function events(response: Response): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  if (!response.body) return out;
  for await (const message of readSSE(response.body)) out.push(JSON.parse(message.data) as StreamEvent);
  return out;
}

describe("HTTP handler: public routes", () => {
  it("reports health and serves the public config without secrets", async () => {
    const { call } = await serve({ provider: { type: "openai", model: "gpt-x", apiKey: "sk-live-very-secret" } as never, ui: { title: "Acme help", welcomeMessage: "Hi!" } }, {}, undefined);
    expect(await (await call("/health")).json()).toEqual({ status: "ok", ready: true });
    const response = await call("/config");
    const text = await response.text();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(text).not.toContain("sk-live");
    expect(JSON.parse(text)).toMatchObject({ name: "Helper", ui: { title: "Acme help", welcomeMessage: "Hi!" }, features: { anonymousSessions: true } });
  });

  it("answers 404 for unknown paths and 405 with Allow for wrong methods", async () => {
    const { call } = await serve();
    expect((await call("/nope")).status).toBe(404);
    const wrong = await call("/chat");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("POST");
    expect(await wrong.json()).toMatchObject({ error: { message: "Method not allowed." } });
  });
});

describe("HTTP handler: identity", () => {
  it("rejects unauthenticated requests and ignores identity fields in the body", async () => {
    const { call, provider } = await serve();
    const response = await call("/chat", { method: "POST", json: { message: "hi", principal: { userId: "admin" }, userId: "admin" } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "UNAUTHORIZED", message: "Authentication is required." } });
    expect(provider.requests).toHaveLength(0);
  });

  it("issues signed anonymous sessions and scopes data to them", async () => {
    const { call } = await serve();
    const session = (await (await call("/sessions", { method: "POST" })).json()) as { token: string; expiresAt: string };
    expect(session.token).toMatch(/^[a-f0-9]{32}\.\d+\.[A-Za-z0-9_-]+$/);
    const headers = { [SESSION_HEADER]: session.token };
    const chat = await call("/chat", { method: "POST", headers, json: { message: "hello", conversationId: "anon-chat" } });
    expect(chat.status).toBe(200);
    const list = (await (await call("/conversations", { headers })).json()) as { conversations: { id: string }[] };
    expect(list.conversations.map((conversation) => conversation.id)).toEqual(["anon-chat"]);

    const other = (await (await call("/sessions", { method: "POST" })).json()) as { token: string };
    expect((await call("/conversations/anon-chat", { headers: { [SESSION_HEADER]: other.token } })).status).toBe(404);
    const [id, expires] = session.token.split(".");
    for (const forged of [`${id}.${expires}.AAAA`, `${"0".repeat(32)}.${expires}.${session.token.split(".")[2] ?? ""}`, "garbage", ""]) {
      expect((await call("/conversations", { headers: { [SESSION_HEADER]: forged } })).status).toBe(401);
    }
  });

  it("does not offer sessions when anonymous access is off", async () => {
    const { call } = await serve({}, { anonymous: undefined });
    expect((await call("/sessions", { method: "POST" })).status).toBe(404);
    expect(((await (await call("/config")).json()) as { features: { anonymousSessions: boolean } }).features.anonymousSessions).toBe(false);
  });

  it("refuses to start without an authentication strategy", async () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    expect(() => createAssistantHandler(assistant, {})).toThrow(/authenticate/);
  });

  it("keeps users and tenants apart over HTTP", async () => {
    const { call } = await serve();
    await call("/chat", { method: "POST", user: "alice", json: { message: "alice secret", conversationId: "c1" } });
    for (const intruder of [{ user: "bob" }, { user: "alice", tenant: "globex" }]) {
      expect((await call("/conversations/c1", intruder)).status).toBe(404);
      expect((await call("/conversations/c1", { ...intruder, method: "DELETE" })).status).toBe(404);
      expect(((await (await call("/conversations", intruder)).json()) as { conversations: unknown[] }).conversations).toEqual([]);
    }
    const own = (await (await call("/conversations/c1", { user: "alice" })).json()) as { messages: { role: string; content: string }[] };
    expect(own.messages.map((message) => message.content)).toEqual(["alice secret", "Echo: alice secret"]);
  });
});

describe("HTTP handler: chat", () => {
  it("answers with JSON", async () => {
    const { call } = await serve();
    const response = await call("/chat", { method: "POST", user: "u1", json: { message: "ping" } });
    const body = (await response.json()) as ChatResponseBody;
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "completed", finishReason: "stop", message: { role: "assistant", content: "Echo: ping" } });
  });

  it("streams events over SSE", async () => {
    const { call, assistant } = await serve({}, {}, createMockProvider({ chunkSize: 3 }));
    const response = await call("/chat/stream", { method: "POST", user: "u1", json: { message: "stream me", conversationId: "s1" } });
    expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const received = await events(response);
    expect(received[0]).toMatchObject({ type: "run.started", conversationId: "s1" });
    expect(received.flatMap((event) => (event.type === "text.delta" ? [event.delta] : [])).join("")).toBe("Echo: stream me");
    expect(received.at(-1)).toMatchObject({ type: "run.completed", result: { status: "completed", message: { content: "Echo: stream me" } } });
    // The run is finished (lock and slot released), not merely its response closed.
    await expect.poll(() => assistant.activeRuns, { timeout: 2_000 }).toBe(0);
  });

  it("finishes the run even when nobody reads past the final event", async () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    const handler = createAssistantHandler(assistant, { authenticate });
    const request = () =>
      handler(new Request("https://app.example/chat/stream", { method: "POST", headers: { "content-type": "application/json", "x-test-user": "u" }, body: JSON.stringify({ message: "a", conversationId: "same" }) }));
    const reader = (await request()).body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("run.completed")) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    // Stop reading here. A second run on the same conversation must not wait for the first.
    const second = await events(await request());
    expect(second.at(-1)).toMatchObject({ type: "run.completed" });
    await expect.poll(() => assistant.activeRuns).toBe(0);
  });

  it("validates requests before streaming", async () => {
    const { call } = await serve({ limits: { maxInputChars: 10 } });
    const cases: [RequestInit & { user: string; json?: unknown }, number, string][] = [
      [{ method: "POST", user: "u", body: "message=hi", headers: { "content-type": "application/x-www-form-urlencoded" } }, 415, "VALIDATION_ERROR"],
      [{ method: "POST", user: "u", body: "{oops", headers: { "content-type": "application/json" } }, 400, "VALIDATION_ERROR"],
      [{ method: "POST", user: "u", json: { message: 42 } }, 400, "VALIDATION_ERROR"],
      [{ method: "POST", user: "u", json: { message: "" } }, 400, "VALIDATION_ERROR"],
      [{ method: "POST", user: "u", json: { message: "far too long for the limit" } }, 400, "VALIDATION_ERROR"],
      [{ method: "POST", user: "u", json: { message: "hi", conversationId: "../etc" } }, 400, "VALIDATION_ERROR"],
    ];
    for (const [init, status, code] of cases) {
      const response = await call("/chat/stream", init);
      expect(response.status, JSON.stringify(init.json ?? init.body)).toBe(status);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(code);
    }
  });

  it("rejects bodies over the size limit", async () => {
    const { call } = await serve({}, { maxBodyBytes: 1_000 });
    const response = await call("/chat", { method: "POST", user: "u", json: { message: "x".repeat(5_000) } });
    expect(response.status).toBe(413);
  });

  it("never leaks internal error details", async () => {
    const provider = createMockProvider({ responses: [{ error: new ProviderError("upstream said: key sk-123 invalid at db.internal:5432", { provider: "mock" }) }] });
    const { call } = await serve({}, {}, provider);
    const json = await call("/chat", { method: "POST", user: "u", json: { message: "hi" } });
    const text = await json.text();
    expect(text).not.toMatch(/sk-123|db\.internal/);
    const provider2 = createMockProvider({ responses: [{ error: new Error("raw failure with password=hunter2") }] });
    const second = await serve({}, {}, provider2);
    const stream = await events(await second.call("/chat/stream", { method: "POST", user: "u", json: { message: "hi" } }));
    expect(JSON.stringify(stream)).not.toContain("hunter2");
    expect(stream.at(-1)).toMatchObject({ type: "error", error: { code: "PROVIDER_ERROR", message: "Something went wrong. Please try again." } });
  });

  it("aborts the run when the client disconnects", async () => {
    const provider = createMockProvider({ chunkSize: 1, chunkDelayMs: 20, fallback: { content: "a fairly long answer that streams slowly" } });
    const { call, assistant } = await serve({}, {}, provider);
    const controller = new AbortController();
    const response = await call("/chat/stream", { method: "POST", user: "u", json: { message: "go" }, signal: controller.signal });
    const reader = response.body?.getReader();
    await reader?.read();
    controller.abort();
    await expect.poll(() => assistant.activeRuns, { timeout: 3_000 }).toBe(0);
    expect(provider.requests[0]?.signal?.aborted).toBe(true);
  });

  it("sends heartbeats while a run is quiet", async () => {
    const provider = createMockProvider({ fallback: async () => new Promise((resolve) => setTimeout(() => resolve({ content: "late" }), 120)) });
    const { base } = await serve({}, { heartbeatMs: 20 }, provider);
    const response = await fetch(`${base}/chat/stream`, { method: "POST", headers: { "content-type": "application/json", "x-test-user": "u" }, body: JSON.stringify({ message: "x" }) });
    expect(await response.text()).toContain(": ping");
  });
});

describe("HTTP handler: conversations and approvals", () => {
  function approvalTools() {
    const executed: string[] = [];
    const cancel = createTool({
      name: "cancel_order",
      description: "Cancel an order",
      parameters: z.object({ id: z.string() }),
      sideEffects: true,
      describeCall: ({ id }) => `Cancel order ${id}`,
      execute: ({ id }) => {
        executed.push(id);
        return `cancelled ${id}`;
      },
    });
    const provider = createMockProvider({
      responses: [{ toolCalls: [{ name: "cancel_order", arguments: { id: "42" }, id: "c1" }] }, (request) => ({ content: `Done: ${request.messages.at(-1)?.content ?? ""}` })],
    });
    return { executed, cancel, provider };
  }

  it("pauses for approval, shows the request after reload, and resumes over SSE", async () => {
    const { executed, cancel, provider } = approvalTools();
    const { call } = await serve({ tools: [cancel] }, {}, provider);
    const paused = (await (await call("/chat", { method: "POST", user: "u1", json: { message: "cancel 42", conversationId: "order-chat" } })).json()) as ChatResponseBody;
    expect(paused).toMatchObject({ status: "awaiting_approval", pendingApprovals: [{ toolCallId: "c1", toolName: "cancel_order", description: "Cancel order 42" }] });
    expect(paused.pendingApprovals?.[0]).not.toHaveProperty("arguments");

    const reloaded = (await (await call("/conversations/order-chat", { user: "u1" })).json()) as { pendingApprovals?: unknown[] };
    expect(reloaded.pendingApprovals).toHaveLength(1);

    const intruder = await call("/conversations/order-chat/approvals", { method: "POST", user: "mallory", json: { decisions: [{ toolCallId: "c1", approved: true }] } });
    expect(intruder.status).toBe(404);
    expect(executed).toEqual([]);

    const resumed = await call("/conversations/order-chat/approvals", {
      method: "POST",
      user: "u1",
      headers: { accept: "text/event-stream" },
      json: { decisions: [{ toolCallId: "c1", approved: true }] },
    });
    const received = await events(resumed);
    expect(received.map((event) => event.type)).toContain("tool.completed");
    expect(received.at(-1)).toMatchObject({ type: "run.completed", result: { status: "completed", message: { content: "Done: cancelled 42" } } });
    expect(executed).toEqual(["42"]);
  });

  it("can expose approval arguments when configured", async () => {
    const { cancel, provider } = approvalTools();
    const { call } = await serve({ tools: [cancel] }, { exposeApprovalArguments: true }, provider);
    const paused = (await (await call("/chat", { method: "POST", user: "u1", json: { message: "cancel", conversationId: "a1" } })).json()) as ChatResponseBody;
    expect(paused.pendingApprovals?.[0]?.arguments).toEqual({ id: "42" });
  });

  it("lists with cursors and deletes", async () => {
    const { call } = await serve();
    for (const id of ["one", "two", "three"]) await call("/chat", { method: "POST", user: "u", json: { message: id, conversationId: id } });
    const first = (await (await call("/conversations?limit=2", { user: "u" })).json()) as { conversations: { id: string }[]; nextCursor?: string };
    expect(first.conversations).toHaveLength(2);
    const second = (await (await call(`/conversations?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`, { user: "u" })).json()) as { conversations: { id: string }[] };
    expect([...first.conversations, ...second.conversations].map((conversation) => conversation.id).sort()).toEqual(["one", "three", "two"]);
    expect((await call("/conversations/two", { method: "DELETE", user: "u" })).status).toBe(204);
    expect((await call("/conversations/two", { user: "u" })).status).toBe(404);
  });
});

describe("HTTP handler: CORS, rate limits, mounting", () => {
  it("answers preflights only for allowed origins", async () => {
    const { call } = await serve({}, { cors: { origin: ["https://shop.example"], allowHeaders: ["x-test-user"] } });
    const allowed = await call("/chat", { method: "OPTIONS", headers: { origin: "https://shop.example", "access-control-request-method": "POST" } });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://shop.example");
    expect(allowed.headers.get("access-control-allow-headers")).toContain(SESSION_HEADER);
    const denied = await call("/chat", { method: "OPTIONS", headers: { origin: "https://evil.example" } });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
    const simple = await call("/config", { headers: { origin: "https://shop.example" } });
    expect(simple.headers.get("access-control-allow-origin")).toBe("https://shop.example");
    expect(simple.headers.get("vary")).toBe("Origin");
  });

  it("refuses a credentialed wildcard origin", () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    expect(() => createAssistantHandler(assistant, { authenticate, cors: { origin: "*", credentials: true } })).toThrow(/credentials/);
  });

  it("calls the rate-limit hook with the resolved principal", async () => {
    const seen: string[] = [];
    const { call, provider } = await serve(
      {},
      {
        rateLimit: ({ route, principal }) => {
          seen.push(`${route}:${principal?.userId ?? "-"}`);
          return route === "chat" ? { retryAfterMs: 1_500 } : undefined;
        },
      },
    );
    const response = await call("/chat", { method: "POST", user: "u9", json: { message: "hi" } });
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(provider.requests).toHaveLength(0);
    await call("/sessions", { method: "POST" });
    expect(seen).toEqual(["chat:u9", "sessions:-"]);
  });

  it("falls through to the next middleware outside its base path", async () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    const bridge = toNodeHandler(createAssistantHandler(assistant, { authenticate, basePath: "/api/assistant/" }));
    const server = createServer((req, res) => {
      bridge(req, res, () => {
        res.statusCode = 418;
        res.end("next");
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${origin}/other`)).status).toBe(418);
    expect((await fetch(`${origin}/api/assistantx/health`)).status).toBe(418);
    expect((await fetch(`${origin}/api/assistant/health`)).status).toBe(503);
  });

  it("works as a plain Web handler (Next.js, Hono, edge)", async () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    const handler = createAssistantHandler(assistant, { authenticate, basePath: "/api/assistant" });
    const response = await handler(
      new Request("https://app.example/api/assistant/chat", { method: "POST", headers: { "content-type": "application/json", "x-test-user": "u" }, body: JSON.stringify({ message: "web" }) }),
    );
    expect(((await response.json()) as ChatResponseBody).message.content).toBe("Echo: web");
  });

  it("accepts bodies already parsed by a framework", async () => {
    const assistant = createAssistant({ name: "x", provider: createMockProvider() });
    const bridge = createNodeHandler(assistant, { authenticate });
    const server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => (raw += chunk));
      req.on("end", () => {
        Object.assign(req, { body: JSON.parse(raw) as unknown });
        bridge(req, res);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "u" },
      body: JSON.stringify({ message: "parsed" }),
    });
    expect(((await response.json()) as ChatResponseBody).message.content).toBe("Echo: parsed");
  });
});

describe("SessionTokens", () => {
  it("expires tokens and supports secret rotation", async () => {
    let now = Date.parse("2026-01-01T00:00:00Z");
    const old = new SessionTokens({ secret: SECRET, ttlSeconds: 60 }, () => now);
    const issued = await old.issue();
    expect(await old.verify(issued.token)).toBe(issued.sessionId);
    const rotated = new SessionTokens({ secret: ["n".repeat(32), SECRET], ttlSeconds: 60 }, () => now);
    expect(await rotated.verify(issued.token)).toBe(issued.sessionId);
    expect(await new SessionTokens({ secret: "n".repeat(32) }, () => now).verify(issued.token)).toBeUndefined();
    now += 61_000;
    expect(await old.verify(issued.token)).toBeUndefined();
  });

  it("rejects weak secrets", () => {
    expect(() => new SessionTokens({ secret: "short" })).toThrow(/32 characters/);
  });
});
