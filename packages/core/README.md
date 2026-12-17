# @assistkit/core

The shared foundation of AssistKit: message and provider types, the error classes, retry and abort
helpers, a Server-Sent Events codec, the wire protocol between server and browser, and a mock model
provider for tests. It has no dependencies and runs in Node.js 22+ and in browsers.

Most applications get this package through `@assistkit/server` (which re-exports all of it) or
`@assistkit/client`. Install it directly to write a provider adapter, share protocol types with your
own code, or use the mock provider in tests.

```sh
npm install @assistkit/core
```

## Writing a provider adapter

An adapter translates between AssistKit's provider-neutral shapes and a vendor API. Implement
`ModelProvider` and pass the instance as `provider` to `createAssistant` from `@assistkit/server`:

```ts
import { DEFAULT_CAPABILITIES, type ModelProvider, type ModelRequest, type ModelResponse } from "@assistkit/core";

export function myProvider(options: { model: string }): ModelProvider {
  const generate = async (request: ModelRequest): Promise<ModelResponse> => {
    // Call your model here with request.messages, request.tools, request.signal ...
    return { content: "Hello!", toolCalls: [], finishReason: "stop", model: request.model ?? options.model };
  };
  return {
    name: "my-llm",
    model: options.model,
    capabilities: () => ({ ...DEFAULT_CAPABILITIES, tools: false }),
    generate,
    async *stream(request) {
      const response = await generate(request);
      yield { type: "text-delta", delta: response.content };
      yield { type: "finish", response };
    },
  };
}
```

| Member | Meaning |
| --- | --- |
| `name`, `model` | Adapter id (used in logs and errors) and default model id |
| `capabilities(model?)` | What the model supports: `streaming`, `tools`, `parallelToolCalls`, `jsonMode`, `jsonSchema`, `temperature`, `topP`, `stop`, `systemMessages`, `embeddings`, `maxContextTokens` |
| `generate(request)` | One model call, resolving to `{ content, toolCalls, finishReason, usage?, model }` |
| `stream(request)` | Async iterable of `text-delta` and `tool-call` events, always ending with one `finish` event that carries the whole response |
| `embed(request)` | Optional: embeddings for `request.input` |

Throw the error classes below (for example `RateLimitError` with `retryAfterMs`) so retries and
user-facing messages work. Honor `request.signal`.

## Errors

Every AssistKit error extends `AssistantError` and carries:

- `code`: a stable string such as `RATE_LIMITED`, `VALIDATION_ERROR`, `TOOL_PERMISSION_DENIED`, `NOT_FOUND`
- `status`: the HTTP status the server sends for it
- `retryable`: whether retry policies may try again
- `expose`: whether `message` is safe to show to an end user
- `details`: extra structured data (never secrets)

Use `isAssistantError(value)` instead of `instanceof`. It checks a global brand, so it works when an ESM
and a CommonJS copy of the package are loaded side by side. `toSafeError(error)` turns any thrown value
into `{ code, message, status, retryable }` that is safe to send to a browser: messages not marked
`expose` are replaced by a generic text.

Classes: `AssistantConfigurationError`, `ValidationError`, `ProviderError`, `ProviderAuthenticationError`,
`RateLimitError`, `ContextLimitError`, `NetworkError`, `ToolExecutionError`, `ToolPermissionError`,
`ToolUserError`, `MemoryStorageError`, `KnowledgeRetrievalError`, `ExecutionTimeoutError`,
`BudgetExceededError`, `OperationAbortedError`, `OutputValidationError`, `AuthenticationError`,
`ForbiddenError`, `NotFoundError`, `ConflictError`, `PayloadTooLargeError`, `ShuttingDownError`,
`OverloadedError`.

## Retry and cancellation

```ts
import { withRetry } from "@assistkit/core";

const data = await withRetry((attempt) => fetchSomething(), {
  policy: { maxAttempts: 4 },
  signal,
  onRetry: ({ attempt, delayMs }) => console.warn(`attempt ${attempt} failed, retrying in ${delayMs} ms`),
});
```

The default policy (`DEFAULT_RETRY_POLICY`) makes 3 attempts with exponential backoff from 500 ms up to
10 s and full jitter. By default only errors marked `retryable` are retried; pass `shouldRetry` to
change that. Also exported: `sleep(ms, signal)`, `anySignal(...signals)`, `deadlineSignal(ms, makeError)`,
`raceAbort(promise, signal)`, `throwIfAborted(signal)`, `isAbortError(value)`.

## Server-Sent Events

```ts
import { encodeSSE, readSSE } from "@assistkit/core";

encodeSSE({ event: "text.delta", data: JSON.stringify({ delta: "Hi" }) }); // "event: text.delta\ndata: ...\n\n"

for await (const message of readSSE(response.body, signal)) {
  console.log(message.event, JSON.parse(message.data));
}
```

`readSSE` handles messages split across chunks, multi-line data and CRLF line endings, and releases the
stream when it finishes, fails or is aborted. `SSEParser` is the incremental parser underneath.

## Wire protocol

Types shared by `@assistkit/server/http` and `@assistkit/client`: `ChatRequestBody`, `ChatResponseBody`,
`StreamEvent` (`run.started`, `text.delta`, `tool.started`, `tool.completed`, `approval.required`,
`run.completed`, `error`), `ConversationDTO`, `MessageDTO`, `ApprovalRequestDTO`, `PublicAssistantConfig`,
`UiConfig` and `ErrorBody`. `isStreamEvent(value)` checks an event received over the network.
`PROTOCOL_VERSION` is `1`; `SESSION_HEADER` is `x-assistkit-session`.

## Ids

`createId(prefix?)` returns a random id from Web Crypto (`conv_3f9a...`). `isSafeId(value)` accepts 1-128
characters from `A-Z a-z 0-9 _ -`, the format AssistKit requires for caller-supplied ids.

## Testing: mock provider

`@assistkit/core/testing` has a deterministic provider, so tests and local development need no API key:

```ts
import { createMockProvider } from "@assistkit/core/testing";

const provider = createMockProvider({
  responses: [
    { toolCalls: [{ name: "get_order", arguments: { id: "42" } }] }, // first model call
    { content: "Order 42 has shipped." }, // second model call
  ],
});
// When the scripted responses run out, the provider echoes the last user message.
// provider.requests lists every request it received, for assertions.
```

Each response can be an object (`content`, `toolCalls`, `finishReason`, `usage`, or `error` to simulate
a failure) or a function `(request, callIndex) => response`. Options: `fallback`, `model`,
`capabilities`, `chunkSize` (characters per streamed delta, default 8), `chunkDelayMs` (default 0) and
`embeddingDimensions` (default 16). `enqueue(...)` adds responses; `reset()` restores the original responses and clears the recorded
requests.
`deterministicEmbedding(text)` returns the same vector for the same text.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/core>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/core/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/core/LICENSE) © 2026 CodeMode365
