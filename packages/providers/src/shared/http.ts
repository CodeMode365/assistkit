import {
  abortReason,
  anySignal,
  ContextLimitError,
  deadlineSignal,
  ExecutionTimeoutError,
  isAbortError,
  isAssistantError,
  NetworkError,
  ProviderAuthenticationError,
  ProviderError,
  RateLimitError,
  withRetry,
  type RetryPolicy,
} from "@assistkit/core";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Settings shared by every adapter. */
export interface ProviderBaseOptions {
  readonly model: string;
  readonly apiKey?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Per-request timeout. Default 60000 (streams: time to response headers). */
  readonly timeoutMs?: number | undefined;
  readonly retry?: Partial<RetryPolicy> | undefined;
  /** Custom fetch (proxies, tests). Default: global fetch. */
  readonly fetch?: FetchLike | undefined;
}

export interface HttpContext {
  readonly provider: string;
  readonly fetch: FetchLike;
  readonly timeoutMs: number;
  readonly retry: Partial<RetryPolicy> | undefined;
  /** Recognises "context too long" errors in a provider-specific way. */
  readonly isContextLimit?: ((status: number, message: string, body: unknown) => boolean) | undefined;
}

const CONTEXT_PATTERNS = /context[_ ]length|maximum context|too many tokens|prompt is too long|context window|token limit/i;

export function parseRetryAfter(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - Date.now());
}

function extractMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const error = record["error"];
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    const message = (error as Record<string, unknown>)["message"];
    if (typeof message === "string") return message;
  }
  const message = record["message"];
  return typeof message === "string" ? message : undefined;
}

/** Maps an HTTP error response to the AssistKit error hierarchy. Never includes request headers. */
export async function errorFromResponse(response: Response, context: HttpContext): Promise<Error> {
  let body: unknown;
  let text = "";
  try {
    text = await response.text();
    body = JSON.parse(text) as unknown;
  } catch {
    body = undefined;
  }
  const detail = (extractMessage(body) ?? text.slice(0, 300)) || response.statusText;
  const requestId = response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? undefined;
  const base = { provider: context.provider, statusCode: response.status, requestId };
  const message = `${context.provider} request failed (${response.status}): ${detail}`;
  const status = response.status;
  if (status === 401 || status === 403) return new ProviderAuthenticationError(message, base);
  if (status === 429) return new RateLimitError(message, { ...base, retryAfterMs: parseRetryAfter(response.headers.get("retry-after")) });
  const contextLimit = context.isContextLimit ? context.isContextLimit(status, detail, body) : (status === 400 || status === 413) && CONTEXT_PATTERNS.test(detail);
  if (contextLimit) return new ContextLimitError(message, base);
  const retryable = status === 408 || status === 409 || status >= 500;
  return new ProviderError(message, { ...base, retryable });
}

/**
 * Sends a request with timeout, retry and error mapping. The response body is not read on
 * success; the caller owns it. Streams are retried only until response headers arrive.
 */
export async function send(context: HttpContext, url: string, init: RequestInit & { signal?: AbortSignal | undefined }): Promise<{ response: Response; clear: () => void }> {
  const callerSignal = init.signal ?? undefined;
  return withRetry(
    async () => {
      const deadline = deadlineSignal(context.timeoutMs, () => new ExecutionTimeoutError(`${context.provider} request timed out after ${context.timeoutMs} ms.`, { timeoutMs: context.timeoutMs, retryable: true }));
      const signal = anySignal(callerSignal, deadline.signal) ?? deadline.signal;
      let response: Response;
      try {
        response = await context.fetch(url, { ...init, signal });
      } catch (error) {
        deadline.clear();
        if (callerSignal?.aborted === true) throw abortReason(callerSignal);
        if (deadline.signal.aborted) throw abortReason(deadline.signal);
        if (isAbortError(error)) throw error;
        throw new NetworkError(`${context.provider} could not be reached.`, { cause: error });
      }
      if (!response.ok) {
        deadline.clear();
        throw await errorFromResponse(response, context);
      }
      return { response, clear: deadline.clear };
    },
    {
      policy: context.retry,
      signal: callerSignal,
      shouldRetry: (error) => isAssistantError(error) && error.retryable,
    },
  );
}

export async function postJSON<T>(context: HttpContext, url: string, body: unknown, headers: Record<string, string>, signal: AbortSignal | undefined): Promise<T> {
  const { response, clear } = await send(context, url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  try {
    return (await response.json()) as T;
  } catch (error) {
    if (signal?.aborted === true) throw abortReason(signal);
    throw new ProviderError(`${context.provider} returned a response that is not valid JSON.`, { provider: context.provider, cause: error, retryable: true });
  } finally {
    clear();
  }
}

/**
 * Some APIs report failures inside an open stream as a JSON payload with an `error` member.
 * Returns the error to throw, or undefined when the chunk is not an error.
 */
export function streamError(provider: string, chunk: unknown): ProviderError | undefined {
  if (typeof chunk !== "object" || chunk === null || !("error" in chunk)) return undefined;
  const detail = extractMessage(chunk) ?? "unknown error";
  return new ProviderError(`${provider} stream failed: ${detail}`, { provider, retryable: true });
}

export function joinURL(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function requireApiKey(provider: string, apiKey: string | undefined): string {
  if (!apiKey || apiKey.trim() === "") {
    throw new ProviderAuthenticationError(`${provider}: apiKey is missing. Pass provider.apiKey (for example from an environment variable).`, { provider });
  }
  return apiKey;
}

export function safeJSON(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
