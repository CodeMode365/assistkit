import { AssistantError, FILENAME_HEADER, isAbortError, isAssistantError, isStreamEvent, NetworkError, OperationAbortedError, readSSE, SESSION_HEADER } from "@assistkit/core";
import type {
  ApprovalDecisionBody,
  ChatRequestBody,
  ChatResponseBody,
  ConversationListDTO,
  ConversationWithMessagesDTO,
  DocumentDTO,
  DocumentListDTO,
  ErrorCode,
  HealthResponseBody,
  PublicAssistantConfig,
  SessionResponseBody,
  StreamEvent,
} from "@assistkit/core";

/** The subset of the Web Storage API the client uses (`localStorage`, `sessionStorage`, or your own). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type HeadersSource = HeadersInit | (() => HeadersInit | Promise<HeadersInit>);

export interface AnonymousOptions {
  /** Where the session token is kept. Default: `localStorage` when available, otherwise memory. `null` = memory only. */
  readonly storage?: StorageLike | null | undefined;
  readonly storageKey?: string | undefined;
}

export interface AssistantClientOptions {
  /** The handler's mount path or URL, for example "/api/assistant". */
  readonly endpoint: string;
  /** Extra headers on every request, for example `Authorization`. A function is called per request. */
  readonly headers?: HeadersSource | undefined;
  /** Default "same-origin". Use "include" for cookie auth across origins (with CORS credentials on the server). */
  readonly credentials?: RequestCredentials | undefined;
  readonly fetch?: typeof fetch | undefined;
  /**
   * Anonymous sessions: when the server answers 401 and offers sessions, the client obtains a signed
   * token from `POST /sessions`, stores it and retries once. Default true; `false` disables it.
   */
  readonly anonymous?: boolean | AnonymousOptions | undefined;
}

export interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface ApprovalDecision {
  readonly toolCallId: string;
  readonly approved: boolean;
  readonly reason?: string | undefined;
}

/** A file to attach: a browser `File`, or any `Blob` with a `name`. */
export type UploadFile = Blob & { readonly name: string };

export interface AssistantClient {
  readonly endpoint: string;
  getConfig(options?: RequestOptions): Promise<PublicAssistantConfig>;
  health(options?: RequestOptions): Promise<HealthResponseBody>;
  createSession(options?: RequestOptions): Promise<SessionResponseBody>;
  sendMessage(input: ChatRequestBody, options?: RequestOptions): Promise<ChatResponseBody>;
  /** Server-Sent Events of one run. Ends after `run.completed` or `error`. Abort with `options.signal`. */
  streamMessage(input: ChatRequestBody, options?: RequestOptions): AsyncIterable<StreamEvent>;
  respondToApprovals(conversationId: string, body: ApprovalDecisionBody, options?: RequestOptions): Promise<ChatResponseBody>;
  streamApprovals(conversationId: string, body: ApprovalDecisionBody, options?: RequestOptions): AsyncIterable<StreamEvent>;
  readonly conversations: {
    list(options?: RequestOptions & { readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<ConversationListDTO>;
    get(id: string, options?: RequestOptions & { readonly limit?: number | undefined }): Promise<ConversationWithMessagesDTO>;
    delete(id: string, options?: RequestOptions): Promise<void>;
  };
  /** Documents attached to one conversation. The server must have uploads enabled (`features.uploads` in the config). */
  readonly documents: {
    /** Resolves once the document can be searched. Creates the conversation if it does not exist yet. */
    upload(conversationId: string, file: UploadFile, options?: RequestOptions): Promise<DocumentDTO>;
    list(conversationId: string, options?: RequestOptions): Promise<DocumentListDTO>;
    delete(conversationId: string, documentId: string, options?: RequestOptions): Promise<void>;
  };
}

interface RequestInitOptions {
  readonly method: string;
  /** Sent as JSON. */
  readonly body?: unknown;
  /** Sent as is, instead of `body`. */
  readonly file?: UploadFile | undefined;
  readonly accept?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "CONFIGURATION_ERROR",
  "VALIDATION_ERROR",
  "PROVIDER_ERROR",
  "PROVIDER_AUTH_ERROR",
  "RATE_LIMITED",
  "CONTEXT_LIMIT",
  "NETWORK_ERROR",
  "TOOL_EXECUTION_ERROR",
  "TOOL_PERMISSION_DENIED",
  "MEMORY_STORAGE_ERROR",
  "KNOWLEDGE_RETRIEVAL_ERROR",
  "EXECUTION_TIMEOUT",
  "BUDGET_EXCEEDED",
  "ABORTED",
  "OUTPUT_VALIDATION_ERROR",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PAYLOAD_TOO_LARGE",
  "OVERLOADED",
  "SHUTTING_DOWN",
  "INTERNAL_ERROR",
]);

/** Replaces unpaired surrogates, which `encodeURIComponent` refuses. */
function wellFormed(text: string): string {
  return text.replace(/\p{Surrogate}/gu, "\uFFFD");
}

function memoryStorage(): StorageLike {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

/** `localStorage` if it exists and works (it throws in some private modes), otherwise memory. */
export function defaultStorage(): StorageLike {
  try {
    const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (storage) {
      const probe = "__assistkit_probe__";
      storage.setItem(probe, "1");
      storage.removeItem(probe);
      return storage;
    }
  } catch {
    // Storage is disabled (private mode, sandboxed iframe): fall back to memory.
  }
  return memoryStorage();
}

/** Turns an HTTP error response into an AssistantError carrying the server's safe code and message. */
async function errorFromResponse(response: Response): Promise<AssistantError> {
  let code: ErrorCode = response.status === 401 ? "UNAUTHORIZED" : response.status === 404 ? "NOT_FOUND" : "INTERNAL_ERROR";
  let message = `Request failed with status ${response.status}.`;
  try {
    const body = (await response.json()) as { error?: { code?: unknown; message?: unknown } };
    if (typeof body.error?.code === "string" && ERROR_CODES.has(body.error.code)) code = body.error.code as ErrorCode;
    if (typeof body.error?.message === "string") message = body.error.message;
  } catch {
    // Not a JSON error body (a proxy page, for example): keep the status-based error.
  }
  const retryAfter = Number(response.headers.get("retry-after"));
  return new AssistantError(message, {
    code,
    status: response.status,
    expose: true,
    retryable: response.status === 429 || response.status === 503,
    ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { details: { retryAfterMs: retryAfter * 1000 } } : {}),
  });
}

function wrapFailure(error: unknown, signal: AbortSignal | undefined): unknown {
  if (signal?.aborted === true || isAbortError(error)) return new OperationAbortedError();
  if (isAssistantError(error)) return error;
  return new NetworkError("Could not reach the assistant. Check your connection and try again.", { cause: error, expose: true });
}

/** Creates a browser-safe client for an assistant served by `@assistkit/server/http`. */
export function createAssistantClient(options: AssistantClientOptions): AssistantClient {
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const anonymous = options.anonymous === false ? undefined : options.anonymous === true || options.anonymous === undefined ? {} : options.anonymous;
  const storage = anonymous ? (anonymous.storage === null ? memoryStorage() : (anonymous.storage ?? defaultStorage())) : undefined;
  const tokenKey = anonymous?.storageKey ?? `assistkit:session:${endpoint}`;
  let sessionRequest: Promise<string | undefined> | undefined;

  async function headers(extra: Record<string, string>): Promise<Headers> {
    const source = typeof options.headers === "function" ? await options.headers() : options.headers;
    const result = new Headers(source);
    for (const [name, value] of Object.entries(extra)) result.set(name, value);
    const token = storage?.getItem(tokenKey);
    if (token) result.set(SESSION_HEADER, token);
    return result;
  }

  async function newSession(signal: AbortSignal | undefined): Promise<SessionResponseBody> {
    const response = await fetchImpl(`${endpoint}/sessions`, {
      method: "POST",
      headers: await headers({ accept: "application/json" }),
      credentials: options.credentials ?? "same-origin",
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw await errorFromResponse(response);
    const body = (await response.json()) as SessionResponseBody;
    storage?.setItem(tokenKey, body.token);
    return body;
  }

  /** One shared session request, so parallel 401s do not create several sessions. */
  function renewSession(signal: AbortSignal | undefined): Promise<string | undefined> {
    sessionRequest ??= newSession(signal)
      .then((body) => body.token)
      .catch(() => undefined)
      .finally(() => {
        sessionRequest = undefined;
      });
    return sessionRequest;
  }

  async function request(path: string, init: RequestInitOptions): Promise<Response> {
    const send = async (): Promise<Response> =>
      fetchImpl(`${endpoint}${path}`, {
        method: init.method,
        headers: await headers({
          accept: init.accept ?? "application/json",
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          // Header values are Latin-1 only, so the name is URI-encoded.
          ...(init.file ? { "content-type": "application/octet-stream", [FILENAME_HEADER]: encodeURIComponent(wellFormed(init.file.name)) } : {}),
        }),
        credentials: options.credentials ?? "same-origin",
        ...(init.file ? { body: init.file } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
      });
    try {
      let response = await send();
      if (response.status === 401 && anonymous) {
        storage?.removeItem(tokenKey);
        if ((await renewSession(init.signal)) !== undefined) response = await send();
      }
      if (!response.ok) throw await errorFromResponse(response);
      return response;
    } catch (error) {
      throw wrapFailure(error, init.signal);
    }
  }

  async function getJson<T>(path: string, init: RequestInitOptions): Promise<T> {
    const response = await request(path, init);
    try {
      return (await response.json()) as T;
    } catch (error) {
      throw wrapFailure(error, init.signal);
    }
  }

  async function* events(path: string, body: unknown, signal: AbortSignal | undefined): AsyncGenerator<StreamEvent> {
    const response = await request(path, { method: "POST", body, accept: "text/event-stream", signal });
    if (!response.body || !(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      throw new NetworkError("The assistant did not answer with an event stream.", { expose: true });
    }
    try {
      for await (const message of readSSE(response.body, signal)) {
        let event: unknown;
        try {
          event = JSON.parse(message.data);
        } catch {
          continue;
        }
        if (!isStreamEvent(event)) continue;
        yield event;
        if (event.type === "run.completed" || event.type === "error") return;
      }
    } catch (error) {
      throw wrapFailure(error, signal);
    }
    // Reaching this line means the stream ended without a final event.
    throw new NetworkError("The connection to the assistant closed before the answer was complete.", { expose: true });
  }

  const encode = encodeURIComponent;

  return {
    endpoint,
    getConfig: (requestOptions = {}) => getJson<PublicAssistantConfig>("/config", { method: "GET", signal: requestOptions.signal }),
    health: async (requestOptions = {}) => {
      try {
        const response = await fetchImpl(`${endpoint}/health`, { headers: await headers({ accept: "application/json" }), ...(requestOptions.signal ? { signal: requestOptions.signal } : {}) });
        return (await response.json()) as HealthResponseBody;
      } catch (error) {
        throw wrapFailure(error, requestOptions.signal);
      }
    },
    createSession: async (requestOptions = {}) => {
      try {
        return await newSession(requestOptions.signal);
      } catch (error) {
        throw wrapFailure(error, requestOptions.signal);
      }
    },
    sendMessage: (input, requestOptions = {}) => getJson<ChatResponseBody>("/chat", { method: "POST", body: input, signal: requestOptions.signal }),
    streamMessage: (input, requestOptions = {}) => events("/chat/stream", input, requestOptions.signal),
    respondToApprovals: (conversationId, body, requestOptions = {}) =>
      getJson<ChatResponseBody>(`/conversations/${encode(conversationId)}/approvals`, { method: "POST", body, signal: requestOptions.signal }),
    streamApprovals: (conversationId, body, requestOptions = {}) => events(`/conversations/${encode(conversationId)}/approvals`, body, requestOptions.signal),
    conversations: {
      list: (listOptions = {}) => {
        const params = new URLSearchParams();
        if (listOptions.limit !== undefined) params.set("limit", String(listOptions.limit));
        if (listOptions.cursor !== undefined) params.set("cursor", listOptions.cursor);
        const query = params.toString();
        return getJson<ConversationListDTO>(`/conversations${query ? `?${query}` : ""}`, { method: "GET", signal: listOptions.signal });
      },
      get: (id, getOptions = {}) =>
        getJson<ConversationWithMessagesDTO>(`/conversations/${encode(id)}${getOptions.limit !== undefined ? `?limit=${getOptions.limit}` : ""}`, {
          method: "GET",
          signal: getOptions.signal,
        }),
      delete: async (id, deleteOptions = {}) => {
        await request(`/conversations/${encode(id)}`, { method: "DELETE", signal: deleteOptions.signal });
      },
    },
    documents: {
      upload: (conversationId, file, uploadOptions = {}) =>
        getJson<DocumentDTO>(`/conversations/${encode(conversationId)}/documents`, { method: "POST", file, signal: uploadOptions.signal }),
      list: (conversationId, listOptions = {}) =>
        getJson<DocumentListDTO>(`/conversations/${encode(conversationId)}/documents`, { method: "GET", signal: listOptions.signal }),
      delete: async (conversationId, documentId, deleteOptions = {}) => {
        await request(`/conversations/${encode(conversationId)}/documents/${encode(documentId)}`, { method: "DELETE", signal: deleteOptions.signal });
      },
    },
  };
}
