import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { readSSE, type StreamEvent } from "@assistkit/core";
import { createMockProvider } from "@assistkit/core/testing";
import { createAssistant, type Principal } from "@assistkit/server";
import { createAssistantHandler } from "@assistkit/server/http";
import { toNodeHandler } from "@assistkit/server/node";

// These tests run the recipes from docs/ARCHITECTURE.md ("Mounting the handler") as written.

const authenticate = ({ request }: { request: Request }): Principal | null => {
  const header = request.headers.get("authorization");
  return header?.startsWith("Bearer ") ? { userId: header.slice(7) } : null;
};

function handler() {
  const assistant = createAssistant({ name: "Framework test", provider: createMockProvider() });
  return createAssistantHandler(assistant, { basePath: "/api/assistant", authenticate, cors: { origin: ["https://shop.example"] } });
}

async function streamed(response: Response): Promise<string> {
  const events: StreamEvent[] = [];
  if (!response.body) throw new Error("no body");
  for await (const message of readSSE(response.body)) events.push(JSON.parse(message.data) as StreamEvent);
  return events.flatMap((event) => (event.type === "text.delta" ? [event.delta] : [])).join("");
}

describe("Fastify recipe", () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  async function start(): Promise<string> {
    const app = Fastify();
    apps.push(app);
    const node = toNodeHandler(handler());
    await app.register(async (scope) => {
      // Leave request bodies unread: the handler parses and size-limits them itself.
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser("*", (_request, _payload, done) => {
        done(null);
      });
      scope.all("/api/assistant/*", (request, reply) => {
        reply.hijack();
        node(request.raw, reply.raw);
      });
    });
    app.get("/other", () => ({ ok: true }));
    return app.listen({ port: 0, host: "127.0.0.1" });
  }

  it("serves JSON, SSE, errors and preflights, and leaves other routes alone", async () => {
    const base = await start();
    const headers = { authorization: "Bearer ana", "content-type": "application/json" };

    const chat = await fetch(`${base}/api/assistant/chat`, { method: "POST", headers, body: JSON.stringify({ message: "hello fastify" }) });
    expect(chat.status).toBe(200);
    expect(await chat.json()).toMatchObject({ message: { content: "Echo: hello fastify" } });

    const stream = await fetch(`${base}/api/assistant/chat/stream`, { method: "POST", headers, body: JSON.stringify({ message: "stream fastify" }) });
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(await streamed(stream)).toBe("Echo: stream fastify");

    const invalid = await fetch(`${base}/api/assistant/chat`, { method: "POST", headers, body: "{" });
    expect(invalid.status).toBe(400);
    const anonymous = await fetch(`${base}/api/assistant/conversations`);
    expect(anonymous.status).toBe(401);

    const preflight = await fetch(`${base}/api/assistant/chat`, {
      method: "OPTIONS",
      headers: { origin: "https://shop.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type,authorization" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://shop.example");

    expect(await (await fetch(`${base}/other`)).json()).toEqual({ ok: true });
  });
});

describe("Hono recipe", () => {
  it("passes the raw Request through", async () => {
    const assistantHandler = handler();
    const app = new Hono();
    app.all("/api/assistant/*", (context) => assistantHandler(context.req.raw));

    const headers = { authorization: "Bearer ana", "content-type": "application/json" };
    const chat = await app.request("/api/assistant/chat", { method: "POST", headers, body: JSON.stringify({ message: "hello hono" }) });
    expect(await chat.json()).toMatchObject({ message: { content: "Echo: hello hono" } });
    const stream = await app.request("/api/assistant/chat/stream", { method: "POST", headers, body: JSON.stringify({ message: "stream hono" }) });
    expect(await streamed(stream)).toBe("Echo: stream hono");
    expect((await app.request("/api/assistant/health")).status).toBe(200);
  });
});
