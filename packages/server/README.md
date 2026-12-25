# @assistkit/server

The server runtime for AssistKit: build an AI assistant from one config object, give it tools, keep
conversations, pause for human approval, and expose it to browsers over HTTP with streaming. Tool calls
are validated and authorized in your code, and every stored conversation is scoped to a tenant and user.

It works with any model through `@assistkit/providers` (OpenAI, Anthropic, Gemini, OpenRouter, Ollama,
OpenAI-compatible) or your own `ModelProvider`, and with any Node.js framework through a Web-standard
request handler. This package re-exports everything from `@assistkit/core`.

```sh
npm install @assistkit/server @assistkit/providers zod
```

Requires Node.js 22+ and Zod 4.

## Quick start

```ts
import { z } from "zod";
import { createAssistant, createTool } from "@assistkit/server";
import { orders } from "./orders.js"; // your own data access

const getOrder = createTool({
  name: "get_order",
  description: "Look up an order by its id",
  parameters: z.object({ orderId: z.string() }),
  // Scope data access to the caller: the model chooses orderId, your code chooses whose orders.
  execute: async ({ orderId }, ctx) => orders.find(orderId, { userId: ctx.scope.userId }),
});

const assistant = createAssistant({
  name: "Acme support",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
  instructions: "You help Acme customers with their orders.",
  tools: [getOrder],
});

// Connects stores and loads the provider. The first chat() does it too, but calling it at startup
// surfaces errors early and makes the HTTP /health route report ready.
await assistant.initialize();

const result = await assistant.chat({
  message: "Where is order 42?",
  conversationId: "c_123",
  principal: { userId: "user_1", tenantId: "acme" },
});
console.log(result.content);
```

`chat()` returns `content`, `status` (`completed` or `awaiting_approval`), `toolCalls`,
`pendingApprovals`, `usage`, `steps`, `finishReason` and `durationMs`. Leave out `conversationId` for a
one-off question with no history.

### Streaming

```ts
const stream = assistant.stream({ message: "Summarise my last order", conversationId, principal });

for await (const event of stream) {
  if (event.type === "text.delta") process.stdout.write(event.delta);
  if (event.type === "tool.started") console.log(`\n[calling ${event.toolName}]`);
}
const result = await stream.result();
```

Events: `run.started`, `step.started`, `text.delta`, `tool.started`, `tool.completed`,
`approval.required`, `step.completed`, `run.completed`, `error`. `stream.text()` yields only the text,
`stream.result()` alone runs the stream to the end, and `stream.abort()` cancels the run: provider
requests and tools receive the abort signal.

## Identity and scope

A `Principal` (`userId`, optional `tenantId`, `roles`, `permissions`, `attributes`) says who is asking.
It always comes from your server code, never from a request body. Conversations, long-term memory and
approvals are stored per tenant and user: another user's conversation id behaves like a missing one.
Without a principal, a run uses the user `anonymous` in the `default` tenant.

## Tools

```ts
const cancelOrder = createTool({
  name: "cancel_order",
  description: "Cancel an order that has not shipped",
  parameters: z.object({ orderId: z.string() }),
  sideEffects: true, // so it needs approval
  requires: ["orders:write"], // the principal must hold these permissions
  authorize: ({ principal, context }) => principal !== undefined,
  describeCall: ({ orderId }) => `Cancel order ${orderId}`, // shown to the approver
  execute: async ({ orderId }, ctx) => orders.cancel(orderId, { userId: ctx.scope.userId, signal: ctx.signal }),
});
```

| Field | Default | Meaning |
| --- | --- | --- |
| `name`, `description`, `parameters`, `execute` | required | `parameters` is a Zod schema; arguments are validated before `execute` runs |
| `permission` | `"approval"` if `sideEffects`, else `"auto"` | `auto` runs when the model asks; `approval` waits for a decision; `disabled` is never offered |
| `requires` | none | Permissions the principal must all hold |
| `authorize(ctx)` | none | Extra check before every call; return `false` to deny |
| `timeoutMs` | `limits.toolTimeoutMs` (30 s) | Per call |
| `idempotent`, `retry` | off | Retries apply only to idempotent tools |
| `parallel` | `true` | `false` runs the step's tool calls one at a time |
| `output` | none | Zod schema the result must match |
| `formatResult(result)` | `JSON.stringify` | Text the model sees |

`execute` receives the validated arguments and a context with `principal`, `scope`, `conversationId`,
`context` (trusted app context), `services` (the assistant's `services` config, for example database
clients), `signal` (aborts on cancel or timeout), `logger`, `state` (shared by the tools of one run) and
`attempt`.

Failures go back to the model as a tool error, so it can recover or explain. Throw `ToolUserError` for a
message the model may see; other errors reach the model as a generic message and are logged. Model output
never runs as code: only the `execute` of a registered tool runs, and permissions are checked in code on
every call.

Add tools at runtime with `assistant.tools.register(tool)`, `.unregister(name)`, `.list()`, `.has(name)`.
`toolPolicy` overrides permissions per tool name or turns off execution or side effects for a whole
assistant.

## Approvals

When the model calls a tool that needs approval, the run pauses and returns
`status: "awaiting_approval"` with `pendingApprovals` (`toolCallId`, `toolName`, `description`). Resume it
with the user's decisions:

```ts
const resumed = await assistant
  .resumeWithApprovals({ conversationId, principal, decisions: [{ toolCallId, approved: true }] })
  .result();
```

The pause is stored with the conversation, so another server instance sharing the store can resume it.
Pending approvals expire after `approvals.timeoutMs` (default 15 minutes). A run without a
`conversationId` cannot pause, so an approval-gated call is denied instead.

To decide in code instead of asking a person, set `approvals.handler`:
`(request) => ({ approved: boolean, reason? })`. If the handler throws, the call is denied.

## Memory

| Setting | Default | Meaning |
| --- | --- | --- |
| `memory.store` | in-memory | Conversation history. Use `@assistkit/memory` for PostgreSQL, SQLite, Redis or MongoDB |
| `memory.maxMessages` | `50` | History messages loaded per run |
| `memory.maxHistoryTokens` | `8000` | Approximate token budget for that history |
| `memory.longTerm` | off | `{ enabled: true }` keeps facts about each user across conversations and offers the model a `save_user_memory` tool |
| `memory.summarize` | off | `{ enabled: true }` summarises older messages once 40 are unsummarised, keeping the last 10 |
| `memory.semantic` | off | A `SemanticMemory` for recall of earlier exchanges |

The in-memory store loses everything on restart; it suits development and tests.

Manage data directly, always scoped to a principal: `assistant.conversations.create/get/list/messages/
rename/delete/clear` and `assistant.memory.remember/list/forget/clear`.

## Answers from documents

Pass a `knowledge` base from `@assistkit/knowledge` (or your own `KnowledgeBase`) and the model can search documents
and cite them: `result.sources` lists the passages an answer refers to. `assistant.documents.upload/list/delete/file`
manage the files of one conversation. See the
[`@assistkit/knowledge` README](https://github.com/CodeMode365/assistkit/tree/main/packages/knowledge#readme).

## HTTP API

`@assistkit/server/http` turns an assistant into a Web-standard handler, `(Request) => Promise<Response>`.
`@assistkit/client` and `@assistkit/react` talk to it.

```ts
import { createAssistantHandler } from "@assistkit/server/http";

const handler = createAssistantHandler(assistant, {
  basePath: "/api/assistant",
  authenticate: async ({ request }) => {
    const user = await getUserFromSession(request); // your auth
    return user ? { userId: user.id, tenantId: user.orgId } : null; // null answers 401
  },
});
```

Mount it:

```ts
// Next.js App Router: app/api/assistant/[...path]/route.ts
export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };

// Hono
app.all("/api/assistant/*", (c) => handler(c.req.raw));

// Express, Connect or node:http, through @assistkit/server/node
import { createNodeHandler } from "@assistkit/server/node";
app.use(createNodeHandler(assistant, { basePath: "/api/assistant", authenticate }));
```

With Express, other paths fall through to `next()`, and a body already parsed by `express.json()` is
accepted. For Fastify, use `toNodeHandler(handler)` inside an encapsulated plugin that leaves the body
unread, and call `reply.hijack()`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | 200 `{ status: "ok" }` once `initialize()` has finished; 503 while starting or shutting down |
| `GET` | `/config` | Public config: name, `ui` settings, enabled features. Never secrets |
| `POST` | `/sessions` | Issue an anonymous session token (when `anonymous` is set) |
| `POST` | `/chat` | Send a message, JSON answer |
| `POST` | `/chat/stream` | Send a message, Server-Sent Events |
| `GET` | `/conversations` | The caller's conversations (cursor pagination) |
| `GET` | `/conversations/:id` | One conversation with its messages and pending approvals |
| `DELETE` | `/conversations/:id` | Delete a conversation |
| `POST` | `/conversations/:id/approvals` | Approve or deny pending tool calls |
| `GET`, `POST` | `/conversations/:id/documents` | List attached documents, or upload one (403 while `uploads.enabled` is off) |
| `DELETE` | `/conversations/:id/documents/:documentId` | Remove a document |

| Option | Default | Meaning |
| --- | --- | --- |
| `authenticate({ request, route })` | | Returns the `Principal`, or `null` for 401. Identity fields in request bodies are ignored |
| `anonymous` | off | `{ secret, ttlSeconds?, tenantId? }`: signed session tokens for visitors without an account. The secret needs at least 32 characters; pass an array to rotate. One of `authenticate` and `anonymous` is required |
| `basePath` | `""` | Mount path |
| `cors` | off | `{ origin, credentials?, allowHeaders?, maxAgeSeconds? }`. `"*"` with credentials is refused |
| `rateLimit({ request, route, principal })` | none | Return `false` or `{ retryAfterMs }` to answer 429 |
| `maxBodyBytes` | 256 KiB | Larger bodies get 413 |
| `heartbeatMs` | `15000` | Keep-alive comment interval on streams |
| `toolEvents` | `false` | Send `tool.started` and `tool.completed` (tool names only) to the browser |
| `exposeApprovalArguments` | `false` | Include tool arguments in approval requests sent to the browser |

Request bodies are validated before any model call, errors carry a safe message and a stable `code`, and
every response has `cache-control: no-store`. Closing the connection aborts the run.

## Configuration

`createAssistant` validates the config and throws `AssistantConfigurationError` listing each problem with
its path (`provider.model: required`). Besides the settings above:

| Setting | Meaning |
| --- | --- |
| `instructions` | Your system prompt. A security section is always appended and plugins cannot remove it |
| `behavior` | `tone`, `language`, `responseStyle`, `rules`, `prohibitedActions`, `fallbackMessage`, ... |
| `generation` | `model`, `temperature`, `maxTokens`, `topP`, `stop` for every run |
| `limits` | Per run: `maxSteps` (8), `maxToolCalls` (16), `maxDurationMs` (120000), `maxTokens`; per instance: `maxConcurrentRuns` (100). Exceeding a budget ends the run with a fallback answer |
| `context` | `clientSchema` for untrusted page hints from the browser, `resolve()` to build trusted app context on the server |
| `hooks` | `beforeRun` (throw to reject), `afterRun`, `beforeToolCall`, `afterToolCall`, `onError` |
| `plugins` | Reusable bundles of tools, instructions and services; see `definePlugin` |
| `ui` | Title, colours, welcome message and more for the browser widget, served by `/config` |
| `observability` | `onEvent` listener, `pricing` for cost estimates, `logContent` (default `false`) |
| `logger` | A pino-compatible logger. Silent by default |

Load layered config from files and environment variables:

```ts
import { createAssistant, loadConfig } from "@assistkit/server";

const config = await loadConfig({ files: ["assistant.json"], overrides: { tools: [getOrder] } });
const assistant = createAssistant(config);
```

`ASSISTKIT_*` variables override file values, with `__` between nested keys:
`ASSISTKIT_PROVIDER__MODEL=gpt-5` sets `provider.model`. Files may use `${VAR}` placeholders. Put tools,
stores and other objects in `overrides`.

`assistant.getConfig()` returns the config with API keys and other secrets replaced by `[REDACTED]`.
`updateConfig(patch)` validates and applies a change for runs that start afterwards; plugins and memory
stores cannot change at runtime.

## Lifecycle and events

```ts
const unsubscribe = assistant.on("run.completed", (event) => metrics.record(event));
process.on("SIGTERM", () => void assistant.shutdown({ timeoutMs: 10_000 }));
```

`shutdown()` stops accepting runs, lets running ones finish until the timeout, then aborts them and
closes stores. Telemetry events include `run.started`, `run.completed`, `run.failed`,
`provider.request`, `provider.response`, `provider.error`, `tool.started`, `tool.completed` and
`approval.required`; listen to `"*"` for all. Message text and tool arguments are left out unless
`observability.logContent` is on.

## Testing

Use the mock provider from `@assistkit/core/testing` to test assistants without a model or API key:

```ts
import { createMockProvider } from "@assistkit/core/testing";

const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] }, { content: "Shipped." }] });
const assistant = createAssistant({ name: "test", provider, tools: [getOrder] });
```

`@assistkit/server/testing` has contract suites for custom stores (`conversationStoreContract`,
`memoryStoreContract`). They take `describe` and `it` as arguments, so they run under Vitest, Jest or
`node:test`, and include cross-tenant and cross-user isolation cases.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/server>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/server/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/server/LICENSE) © 2026 CodeMode365
