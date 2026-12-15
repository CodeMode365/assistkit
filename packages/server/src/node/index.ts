/**
 * Bridges the Web-standard handler from `@assistkit/server/http` to `node:http` style
 * `(req, res)` servers: plain `http.createServer`, Express, Connect and Fastify (`reply.hijack()`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { Assistant } from "../assistant.js";
import { createAssistantHandler, type AssistantHandler, type AssistantHandlerOptions } from "../http/handler.js";
import { errorFields, type Logger } from "../logger.js";

export type NodeRequestHandler = (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => void;

export interface NodeBridgeOptions {
  readonly logger?: Logger | undefined;
}

type MaybeParsed = IncomingMessage & { originalUrl?: string; body?: unknown };

function requestBody(req: MaybeParsed): RequestInit["body"] {
  const method = (req.method ?? "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return undefined;
  // A body parser (express.json, Fastify) may have consumed the stream already.
  if (req.body !== undefined && (req.readableEnded || req.complete)) {
    if (typeof req.body === "string") return req.body;
    if (req.body instanceof Uint8Array) return new Uint8Array(req.body);
    return JSON.stringify(req.body);
  }
  return Readable.toWeb(req) as ReadableStream<Uint8Array>;
}

function requestHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (name.startsWith(":") || value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else headers.set(name, value);
  }
  return headers;
}

async function writeResponse(response: Response, res: ServerResponse): Promise<void> {
  res.statusCode = response.status;
  const cookies = response.headers.getSetCookie();
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") res.setHeader(name, value);
  });
  if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  if (!response.body) {
    res.end();
    return;
  }
  res.flushHeaders();
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const onClose = (): void => {
    reader.cancel().catch(() => {
      // The stream may already be finished; nothing else to release.
    });
  };
  res.once("close", onClose);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const resume = (): void => {
            res.off("drain", resume);
            res.off("close", resume);
            resolve();
          };
          res.once("drain", resume);
          res.once("close", resume);
        });
      }
      if (res.destroyed) break;
    }
    res.end();
  } finally {
    res.off("close", onClose);
  }
}

/** Adapts a Web handler to `(req, res, next?)`. With `next`, paths outside `basePath` fall through. */
export function toNodeHandler(handler: AssistantHandler, options: NodeBridgeOptions = {}): NodeRequestHandler {
  return (req, res, next) => {
    const raw = req as MaybeParsed;
    const path = raw.originalUrl ?? req.url ?? "/";
    const url = new URL(path, "http://localhost");
    if (next && !handler.handles(url.pathname)) {
      next();
      return;
    }
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    const run = async (): Promise<void> => {
      const body = requestBody(raw);
      const request = new Request(url, {
        method: req.method ?? "GET",
        headers: requestHeaders(req),
        signal: controller.signal,
        ...(body !== undefined && body !== null ? { body, duplex: "half" as const } : {}),
      });
      await writeResponse(await handler(request), res);
    };
    run().catch((error: unknown) => {
      options.logger?.error(errorFields(error), "assistant node bridge failed");
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." } }));
      } else {
        res.destroy();
      }
    });
  };
}

/** `createAssistantHandler` plus `toNodeHandler` in one call. */
export function createNodeHandler(assistant: Assistant, options: AssistantHandlerOptions): NodeRequestHandler {
  return toNodeHandler(createAssistantHandler(assistant, options), { logger: options.logger ?? assistant.logger });
}
