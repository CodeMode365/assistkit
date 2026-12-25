import {
  abortReason,
  AssistantConfigurationError,
  AssistantError,
  AuthenticationError,
  encodeSSE,
  encodeSSEComment,
  FILENAME_HEADER,
  isAssistantError,
  NotFoundError,
  PayloadTooLargeError,
  SESSION_HEADER,
  throwIfAborted,
  toSafeError,
  ValidationError,
} from "@assistkit/core";
import type { ConversationListDTO, ConversationWithMessagesDTO, DocumentListDTO, ErrorBody, HealthResponseBody, SessionResponseBody, StreamEvent } from "@assistkit/core";
import { TooManyRequestsError } from "../rate-limit.js";
import { z } from "zod";
import type { Assistant } from "../assistant.js";
import { zodIssues } from "../config/schema.js";
import type { AssistantEvent } from "../events.js";
import { errorFields, type Logger } from "../logger.js";
import type { Principal } from "../scope.js";
import type { AssistantStream } from "../stream.js";
import { SessionTokens, type SessionTokenOptions } from "./session.js";
import { approvalDTO, chatResponse, conversationDTO, documentDTO, messageDTOs, streamEvent, type WireOptions } from "./wire.js";

export type RouteName =
  | "health"
  | "config"
  | "sessions"
  | "chat"
  | "chat.stream"
  | "conversations.list"
  | "conversations.get"
  | "conversations.delete"
  | "approvals"
  | "documents.list"
  | "documents.upload"
  | "documents.delete";

export interface AuthenticateInput {
  readonly request: Request;
  readonly route: RouteName;
}

export interface RateLimitInput {
  readonly request: Request;
  readonly route: RouteName;
  /** Undefined only for `POST /sessions`, which runs before a session exists. */
  readonly principal: Principal | undefined;
}

/** `true`/`undefined` lets the request through; `false` or `{ retryAfterMs }` answers 429. */
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- hooks that only count requests return nothing.
export type RateLimitDecision = boolean | undefined | void | { readonly retryAfterMs?: number | undefined };

export interface CorsOptions {
  /** Allowed origins: exact strings, or a predicate. `"*"` is refused together with `credentials`. */
  readonly origin: string | readonly string[] | ((origin: string) => boolean);
  /** Send `Access-Control-Allow-Credentials: true` (cookies). Default false. */
  readonly credentials?: boolean | undefined;
  /** Extra request headers to allow, for example a custom auth header. */
  readonly allowHeaders?: readonly string[] | undefined;
  /** Preflight cache lifetime. Default 600. */
  readonly maxAgeSeconds?: number | undefined;
}

export interface AnonymousSessionOptions extends SessionTokenOptions {
  /** Tenant for anonymous visitors. Default: the assistant's `defaultTenantId`. */
  readonly tenantId?: string | undefined;
}

export interface AssistantHandlerOptions {
  /**
   * Resolves the caller from the request (cookie, bearer token, your session). Return `null` for an
   * unauthenticated request. The request body is never consulted for identity.
   */
  readonly authenticate?: ((input: AuthenticateInput) => Principal | null | undefined | Promise<Principal | null | undefined>) | undefined;
  /** Allows visitors without an account, identified by signed session tokens. Off by default. */
  readonly anonymous?: AnonymousSessionOptions | undefined;
  /** Path the handler is mounted at, for example "/api/assistant". Default "". */
  readonly basePath?: string | undefined;
  readonly cors?: CorsOptions | undefined;
  /** Called after authentication on every route except health and config. */
  readonly rateLimit?: ((input: RateLimitInput) => RateLimitDecision | Promise<RateLimitDecision>) | undefined;
  /** Largest accepted JSON request body. Default 256 KiB. Uploads have their own limit, `uploads.maxFileBytes`. */
  readonly maxBodyBytes?: number | undefined;
  /** SSE comment interval while a run streams. Default 15000. */
  readonly heartbeatMs?: number | undefined;
  /** Include parsed tool arguments in approval requests sent to the browser. Default false. */
  readonly exposeApprovalArguments?: boolean | undefined;
  /** Send tool start/finish events (names and status only) to the browser. Default true. */
  readonly toolEvents?: boolean | undefined;
  /** Logger for request failures. Default: the assistant's logger. */
  readonly logger?: Logger | undefined;
}

export interface AssistantHandler {
  (request: Request): Promise<Response>;
  /** The normalised mount path. */
  readonly basePath: string;
  /** Whether a request path belongs to this handler (for frameworks that fall through). */
  handles(pathname: string): boolean;
}

const chatBody = z.object({
  message: z.string(),
  conversationId: z.string().max(200).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

const approvalBody = z.object({
  decisions: z
    .array(z.object({ toolCallId: z.string().min(1).max(200), approved: z.boolean(), reason: z.string().max(1_000).optional() }))
    .min(1)
    .max(50),
  context: z.record(z.string(), z.unknown()).optional(),
});

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

class MethodNotAllowedError extends AssistantError {
  readonly allow: string;
  constructor(allow: string) {
    super("Method not allowed.", { code: "NOT_FOUND", status: 405, expose: true });
    this.allow = allow;
  }
}

class UnsupportedMediaTypeError extends AssistantError {
  constructor(expected: string) {
    super(`Content-Type must be ${expected}.`, { code: "VALIDATION_ERROR", status: 415, expose: true });
  }
}

function normaliseBasePath(value: string | undefined): string {
  if (value === undefined || value === "" || value === "/") return "";
  const trimmed = value.replace(/\/+$/, "");
  if (!/^\/[A-Za-z0-9._~\-/]*$/.test(trimmed)) throw new AssistantConfigurationError("basePath must be a path such as /api/assistant.");
  return trimmed;
}

/** Reads the body, giving up as soon as it exceeds `maxBytes`. */
async function readBytes(request: Request, maxBytes: number, signal: AbortSignal = request.signal): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new PayloadTooLargeError();
  if (!request.body) throw new ValidationError("A request body is required.");
  throwIfAborted(signal);
  const reader = request.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  // Ends a read that waits for a stalled client. The stream may already have failed, which the read reports.
  const onAbort = (): void => void reader.cancel(abortReason(signal)).catch(() => undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      // A cancelled stream looks like one that ended.
      throwIfAborted(signal);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) throw new UnsupportedMediaTypeError("application/json");
  const bytes = await readBytes(request, maxBytes);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new ValidationError("The request body is not valid JSON.");
  }
}

/** Header values are ASCII, so the client sends the name URI-encoded. */
function uploadName(request: Request): string {
  try {
    return decodeURIComponent(request.headers.get(FILENAME_HEADER) ?? "");
  } catch {
    throw new ValidationError(`The ${FILENAME_HEADER} header is not valid URI encoding.`);
  }
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ValidationError("The request body is invalid.", { issues: zodIssues(result.error) });
  return result.data;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...headers } });
}

function wantsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/event-stream");
}

/**
 * Creates the HTTP API of an assistant as a Web-standard `(Request) => Promise<Response>` handler.
 * Works as is in Next.js route handlers, Hono, Bun, Deno and Cloudflare Workers; use
 * `@assistkit/server/node` for `node:http`, Express and Fastify.
 */
export function createAssistantHandler(assistant: Assistant, options: AssistantHandlerOptions): AssistantHandler {
  if (options.authenticate === undefined && options.anonymous === undefined) {
    throw new AssistantConfigurationError("createAssistantHandler needs `authenticate`, `anonymous`, or both. No default trusts the request.");
  }
  const basePath = normaliseBasePath(options.basePath);
  const sessions = options.anonymous ? new SessionTokens(options.anonymous) : undefined;
  const maxBodyBytes = options.maxBodyBytes ?? 256 * 1024;
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const wire: WireOptions = { approvalArguments: options.exposeApprovalArguments === true, toolEvents: options.toolEvents !== false };
  const logger = (): Logger => options.logger ?? assistant.logger;
  const cors = options.cors;
  if (cors) {
    const origins = typeof cors.origin === "function" ? [] : typeof cors.origin === "string" ? [cors.origin] : cors.origin;
    if (cors.credentials === true && origins.includes("*")) throw new AssistantConfigurationError("cors.origin '*' cannot be combined with credentials.");
  }

  function corsHeaders(request: Request): Record<string, string> {
    const origin = request.headers.get("origin");
    if (!cors || origin === null) return {};
    const allowed =
      typeof cors.origin === "function" ? cors.origin(origin) : (typeof cors.origin === "string" ? [cors.origin] : cors.origin).some((entry) => entry === "*" || entry === origin);
    if (!allowed) return {};
    const wildcard = typeof cors.origin !== "function" && cors.origin.includes("*") && cors.credentials !== true;
    return {
      "access-control-allow-origin": wildcard ? "*" : origin,
      ...(cors.credentials === true ? { "access-control-allow-credentials": "true" } : {}),
      vary: "Origin",
    };
  }

  function errorResponse(error: unknown, request: Request, route: RouteName | undefined): Response {
    const safe = toSafeError(error);
    if (safe.status >= 500 && !(isAssistantError(error) && error.code === "SHUTTING_DOWN")) {
      logger().error({ ...errorFields(error), route }, "assistant request failed");
    }
    const headers: Record<string, string> = { ...corsHeaders(request) };
    if (error instanceof MethodNotAllowedError) headers["allow"] = error.allow;
    if (error instanceof TooManyRequestsError && error.retryAfterMs !== undefined) headers["retry-after"] = String(Math.ceil(error.retryAfterMs / 1000));
    const body: ErrorBody = { error: { code: safe.code, message: safe.message } };
    return json(safe.status === 499 ? 400 : safe.status, body, headers);
  }

  async function principalFor(request: Request, route: RouteName): Promise<Principal> {
    const authenticated = await options.authenticate?.({ request, route });
    if (authenticated) return authenticated;
    if (sessions) {
      const sessionId = await sessions.verify(request.headers.get(SESSION_HEADER));
      if (sessionId !== undefined) {
        return { userId: `anon:${sessionId}`, ...(options.anonymous?.tenantId !== undefined ? { tenantId: options.anonymous.tenantId } : {}), attributes: { anonymous: true } };
      }
    }
    throw new AuthenticationError();
  }

  async function limit(request: Request, route: RouteName, principal: Principal | undefined): Promise<void> {
    if (!options.rateLimit) return;
    const decision = await options.rateLimit({ request, route, principal });
    if (decision === undefined || decision === true) return;
    throw new TooManyRequestsError(decision === false ? undefined : decision.retryAfterMs);
  }

  function sse(request: Request, run: AssistantStream, first: AssistantEvent, iterator: AsyncGenerator<AssistantEvent>): Response {
    const encoder = new TextEncoder();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let pending: AssistantEvent | undefined = first;
    const stop = (): void => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      heartbeat = undefined;
    };
    // After the final event the run still has to finish (release its conversation lock and
    // concurrency slot). Do it here, so it never depends on the consumer reading further.
    const drain = async (): Promise<void> => {
      try {
        for (;;) {
          const step = await iterator.next();
          if (step.done === true) return;
        }
      } catch (error) {
        logger().warn(errorFields(error), "assistant run cleanup failed");
      }
    };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        heartbeat = setInterval(() => {
          controller.enqueue(encoder.encode(encodeSSEComment("ping")));
        }, heartbeatMs);
        // Do not keep a Node process alive just for the heartbeat.
        (heartbeat as { unref?: () => void }).unref?.();
      },
      async pull(controller) {
        // Loop until something is written: events without a browser form must not stall the stream.
        for (;;) {
          let event: AssistantEvent;
          if (pending) {
            event = pending;
            pending = undefined;
          } else {
            const step = await iterator.next();
            if (step.done === true) {
              stop();
              controller.close();
              return;
            }
            event = step.value;
          }
          const mapped: StreamEvent | undefined = streamEvent(event, wire);
          if (event.type === "error") logFailure(event.error);
          if (!mapped) continue;
          controller.enqueue(encoder.encode(encodeSSE({ event: mapped.type, data: JSON.stringify(mapped) })));
          if (mapped.type === "run.completed" || mapped.type === "error") {
            stop();
            controller.close();
            await drain();
          }
          return;
        }
      },
      async cancel() {
        stop();
        run.abort();
        await iterator.return(undefined);
      },
    });
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
        "x-content-type-options": "nosniff",
        ...corsHeaders(request),
      },
    });
  }

  function logFailure(error: AssistantError): void {
    if (error.status >= 500 && error.code !== "SHUTTING_DOWN" && error.code !== "ABORTED") logger().error(errorFields(error), "assistant run failed");
  }

  /** Starts the run and waits for its first event, so early failures get a real HTTP status. */
  async function streamRun(request: Request, run: AssistantStream): Promise<Response> {
    const iterator: AsyncGenerator<AssistantEvent> = run[Symbol.asyncIterator]();
    const first = await iterator.next();
    if (first.done === true) throw new AssistantError("The run ended without events.");
    if (first.value.type === "error") {
      await iterator.return(undefined);
      throw first.value.error;
    }
    return sse(request, run, first.value, iterator);
  }

  async function route(request: Request, path: string): Promise<{ route: RouteName; response: Response } | undefined> {
    const method = request.method.toUpperCase();
    const segments = path.split("/").filter((segment) => segment !== "");
    const [first, second, third, fourth] = segments;
    const only = (allowed: string): void => {
      if (method !== allowed) throw new MethodNotAllowedError(allowed);
    };

    if (segments.length === 1 && first === "health") {
      only("GET");
      const state = assistant.state;
      const body: HealthResponseBody =
        state === "ready" ? { status: "ok", ready: true } : state === "shutting_down" || state === "closed" ? { status: "shutting_down", ready: false } : { status: "starting", ready: false };
      return { route: "health", response: json(body.ready ? 200 : 503, body, corsHeaders(request)) };
    }
    if (segments.length === 1 && first === "config") {
      only("GET");
      const uploads = await assistant.documents.uploadsEnabled();
      return { route: "config", response: json(200, assistant.getPublicConfig({ anonymousSessions: sessions !== undefined, uploads }), corsHeaders(request)) };
    }
    if (segments.length === 1 && first === "sessions") {
      if (!sessions) return undefined;
      only("POST");
      await limit(request, "sessions", undefined);
      const issued = await sessions.issue();
      const body: SessionResponseBody = { token: issued.token, expiresAt: issued.expiresAt };
      return { route: "sessions", response: json(201, body, corsHeaders(request)) };
    }
    if (first === "chat" && (segments.length === 1 || (segments.length === 2 && second === "stream"))) {
      const name: RouteName = segments.length === 1 ? "chat" : "chat.stream";
      only("POST");
      const principal = await principalFor(request, name);
      await limit(request, name, principal);
      const body = parse(chatBody, await readJson(request, maxBodyBytes));
      const input = { message: body.message, conversationId: body.conversationId, principal, clientContext: body.context, signal: request.signal };
      if (name === "chat") {
        const result = await assistant.chat(input);
        return { route: name, response: json(200, chatResponse(result, wire), corsHeaders(request)) };
      }
      return { route: name, response: await streamRun(request, assistant.stream(input)) };
    }
    if (first === "conversations" && segments.length === 1) {
      only("GET");
      const principal = await principalFor(request, "conversations.list");
      await limit(request, "conversations.list", principal);
      const url = new URL(request.url);
      const limitParam = Number(url.searchParams.get("limit") ?? "20");
      const page = await assistant.conversations.list(principal, {
        limit: Number.isFinite(limitParam) ? limitParam : 20,
        cursor: url.searchParams.get("cursor") ?? undefined,
      });
      const body: ConversationListDTO = { conversations: page.items.map(conversationDTO), ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}) };
      return { route: "conversations.list", response: json(200, body, corsHeaders(request)) };
    }
    if (first === "conversations" && second !== undefined && segments.length === 2) {
      if (method === "GET") {
        const principal = await principalFor(request, "conversations.get");
        await limit(request, "conversations.get", principal);
        const record = await assistant.conversations.get(principal, second);
        if (!record) throw new NotFoundError("Conversation not found.");
        const limitParam = Number(new URL(request.url).searchParams.get("limit") ?? "100");
        const messages = await assistant.conversations.messages(principal, second, { limit: Math.min(Math.max(Number.isFinite(limitParam) ? limitParam : 100, 1), 500) });
        const pending = record.pending && Date.parse(record.pending.expiresAt) > Date.now() ? record.pending.calls.map((call) => approvalDTO(call, wire)) : [];
        const body: ConversationWithMessagesDTO = {
          ...conversationDTO(record),
          messages: messageDTOs(messages),
          ...(pending.length > 0 ? { pendingApprovals: pending } : {}),
          ...(await savedDocuments(principal, second)),
        };
        return { route: "conversations.get", response: json(200, body, corsHeaders(request)) };
      }
      if (method === "DELETE") {
        const principal = await principalFor(request, "conversations.delete");
        await limit(request, "conversations.delete", principal);
        if (!(await assistant.conversations.delete(principal, second))) throw new NotFoundError("Conversation not found.");
        return { route: "conversations.delete", response: new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeaders(request) } }) };
      }
      throw new MethodNotAllowedError("GET, DELETE");
    }
    if (first === "conversations" && second !== undefined && third === "approvals" && segments.length === 3) {
      only("POST");
      const principal = await principalFor(request, "approvals");
      await limit(request, "approvals", principal);
      const body = parse(approvalBody, await readJson(request, maxBodyBytes));
      const streaming = wantsEventStream(request);
      const run = assistant.resumeWithApprovals({
        conversationId: second,
        principal,
        decisions: body.decisions,
        clientContext: body.context,
        signal: request.signal,
        stream: streaming,
      });
      if (streaming) return { route: "approvals", response: await streamRun(request, run) };
      return { route: "approvals", response: json(200, chatResponse(await run.result(), wire), corsHeaders(request)) };
    }
    if (first === "conversations" && second !== undefined && third === "documents" && assistant.documents.supported()) {
      if (segments.length === 3 && method === "GET") {
        const principal = await principalFor(request, "documents.list");
        await limit(request, "documents.list", principal);
        const body: DocumentListDTO = { documents: (await assistant.documents.list(principal, second)).map(documentDTO) };
        return { route: "documents.list", response: json(200, body, corsHeaders(request)) };
      }
      if (segments.length === 3 && method === "POST") {
        const principal = await principalFor(request, "documents.upload");
        await limit(request, "documents.upload", principal);
        // Not a type a plain HTML form can send, so other sites cannot post files with the user's cookies.
        if (!/^application\/octet-stream\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) throw new UnsupportedMediaTypeError("application/octet-stream");
        const document = await assistant.documents.upload(principal, second, {
          name: uploadName(request),
          data: (maxBytes, signal) => readBytes(request, maxBytes, signal),
          signal: request.signal,
        });
        return { route: "documents.upload", response: json(201, documentDTO(document), corsHeaders(request)) };
      }
      if (segments.length === 3) throw new MethodNotAllowedError("GET, POST");
      if (fourth !== undefined && segments.length === 4) {
        only("DELETE");
        const principal = await principalFor(request, "documents.delete");
        await limit(request, "documents.delete", principal);
        if (!(await assistant.documents.delete(principal, second, fourth))) throw new NotFoundError("Document not found.");
        return { route: "documents.delete", response: new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeaders(request) } }) };
      }
    }
    return undefined;
  }

  /** The conversation is readable without its documents, so a failing document store must not hide it. */
  async function savedDocuments(principal: Principal, conversationId: string): Promise<Pick<ConversationWithMessagesDTO, "documents">> {
    if (!assistant.documents.supported()) return {};
    try {
      return { documents: (await assistant.documents.list(principal, conversationId)).map(documentDTO) };
    } catch (error) {
      logger().error({ ...errorFields(error), conversationId }, "listing the documents of a conversation failed");
      return {};
    }
  }

  const handles = (pathname: string): boolean => basePath === "" || pathname === basePath || pathname.startsWith(`${basePath}/`);

  const handler = async (request: Request): Promise<Response> => {
    let name: RouteName | undefined;
    try {
      const { pathname } = new URL(request.url);
      if (!handles(pathname)) throw new NotFoundError();
      if (request.method.toUpperCase() === "OPTIONS") {
        const headers = corsHeaders(request);
        if (cors && headers["access-control-allow-origin"] !== undefined) {
          headers["access-control-allow-methods"] = "GET, POST, DELETE, OPTIONS";
          headers["access-control-allow-headers"] = ["content-type", "authorization", SESSION_HEADER, FILENAME_HEADER, ...(cors.allowHeaders ?? [])].join(", ");
          headers["access-control-max-age"] = String(cors.maxAgeSeconds ?? 600);
        }
        return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...headers } });
      }
      const matched = await route(request, pathname.slice(basePath.length));
      if (!matched) throw new NotFoundError();
      name = matched.route;
      return matched.response;
    } catch (error) {
      return errorResponse(error, request, name);
    }
  };
  return Object.assign(handler, { basePath, handles });
}
