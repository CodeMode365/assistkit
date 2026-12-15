export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export type MockReply = Response | ((request: RecordedRequest, signal: AbortSignal | undefined) => Response | Promise<Response>);

/** A fetch stand-in that records requests and replays scripted responses in order. */
export function mockFetch(replies: MockReply[]): {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const queue = [...replies];
  return {
    requests,
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value;
      });
      const raw = init?.body;
      const body = typeof raw === "string" ? (JSON.parse(raw) as unknown) : undefined;
      const request: RecordedRequest = { url, method: init?.method ?? "GET", headers, body };
      requests.push(request);
      const next = queue.shift();
      if (!next) throw new Error(`unexpected request to ${url}`);
      const signal = init?.signal ?? undefined;
      if (signal?.aborted) throw signal.reason as Error;
      return typeof next === "function" ? next(request, signal) : next;
    },
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

/** Builds an SSE response; each entry is one event (`data` is JSON-encoded unless it is a string). */
export function sse(events: readonly { event?: string; data: unknown }[], options: { chunkSize?: number } = {}): Response {
  const text = events
    .map((entry) => `${entry.event ? `event: ${entry.event}\n` : ""}data: ${typeof entry.data === "string" ? entry.data : JSON.stringify(entry.data)}\n\n`)
    .join("");
  const bytes = new TextEncoder().encode(text);
  const size = options.chunkSize ?? 17;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += size) controller.enqueue(bytes.slice(offset, offset + size));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A response whose body never ends until the request is aborted. */
export function hangingStream(signal: AbortSignal | undefined, first?: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      if (first) controller.enqueue(new TextEncoder().encode(first));
      signal?.addEventListener("abort", () => {
        controller.error(signal.reason);
      });
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

export async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}

export const NO_RETRY = { maxAttempts: 1 } as const;
export const FAST_RETRY = { maxAttempts: 3, initialDelayMs: 1, maxDelayMs: 5, jitter: false } as const;
