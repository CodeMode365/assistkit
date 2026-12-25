# AssistKit architecture

Status: accepted for implementation · Last updated: 2026-12-14

AssistKit is an embeddable AI assistant SDK for Node.js and TypeScript. A host application installs it,
configures a model provider, describes the assistant, registers tools, and mounts a ready-made HTTP API and
browser widget. AssistKit owns the infrastructure: provider communication, the agent loop, tool execution,
conversation storage, streaming, and the browser client.

`@assistkit` is a working name. Every package name is derived from it, so renaming is a find-and-replace
before the first publish.

## 1. Goals and non-goals

Goals

- Configure, don't implement: a working assistant needs a provider, instructions, and a mount point.
- Provider-agnostic runtime with no hard dependency on any vendor SDK.
- Secure by default: server-resolved identity, deny-by-default tools, no secrets in browser bundles.
- Every optional capability is a separate install or an opt-in subpath.
- Stateless application servers: all durable state lives in a pluggable store.

Non-goals

- Hosting, a dashboard, or a SaaS control plane.
- Running model-generated code. Tools are explicitly registered functions only.
- Owning background infrastructure (no timers, queues, or pollers inside the SDK).

## 2. Package map

The proposal in the brief listed eleven packages. Two of them are folded in, because their code has no
dependency that justifies a separate install:

- `@assistkit/tools` is folded into `@assistkit/server`. The tool registry and executor are the heart of
  the agent loop, and every server install needs them. Reusable built-in tools (the SSRF-safe HTTP fetch
  tool) ship as the `@assistkit/server/tools` subpath, which is tree-shaken away when unused.
- Fastify, Hono and Next.js do not get packages. `@assistkit/server/http` exposes a Web-standard
  `(Request) => Promise<Response>` handler, which Hono and Next.js route handlers accept as is, plus a
  `node:http` bridge that Fastify uses through `reply.hijack()`. Documented recipes cover all three.

| Package | Runs in | Runtime deps | Purpose |
| --- | --- | --- | --- |
| `@assistkit/core` | Node + browser | none | Shared types, provider interface, wire protocol, error classes, SSE codec, retry, mock provider (`/testing`) |
| `@assistkit/server` | Node | `@assistkit/core`, peer `zod@^4` | Assistant runtime, config system, agent loop, tools, plugins, memory interfaces + in-memory stores, sessions, HTTP handler (`/http`), Node bridge (`/node`), built-in tools (`/tools`), OpenTelemetry bridge (`/otel`, optional peer `@opentelemetry/api`) |
| `@assistkit/providers` | Node (edge-compatible) | `@assistkit/core`; optional peer `@anthropic-ai/sdk` | Adapters: OpenAI, Gemini, OpenRouter, Ollama and any OpenAI-compatible API (fetch-based); Anthropic (official SDK). One subpath per provider, loaded on demand by `createProvider()` |
| `@assistkit/memory` | Node | `@assistkit/server` (peer) | Redis, PostgreSQL, SQLite, MongoDB stores. The caller passes its own client; no driver is bundled |
| `@assistkit/knowledge` | Node | `@assistkit/server` (peer) | Implements the server's `KnowledgeBase` interface: file parsing, chunking, embeddings, in-memory and pgvector stores, predefined documents and uploads. Optional peer `pdfjs-dist` |
| `@assistkit/client` | Browser + Node | `@assistkit/core` | Browser-safe HTTP + SSE client and a framework-free chat state store |
| `@assistkit/react` | Browser | `@assistkit/client`, peer `react@>=18` | Provider, widget, components, hooks, theme CSS |
| `@assistkit/ui` | Browser | `@assistkit/client` | Framework-free `<assistkit-widget>` custom element (Shadow DOM) |
| `@assistkit/express` | Node | `@assistkit/server` (peer), peer `express` | `createAssistantRouter()` |
| `@assistkit/nestjs` | Node | `@assistkit/server` (peer), peer `@nestjs/common` | `AssistantModule.forRoot()` |
| `@assistkit/docs-mcp` | Node | `@modelcontextprotocol/server`, `zod` | Developer tool, not a runtime dependency: an MCP server over stdio that serves the docs website's `docs.json` bundle (guides and API index) to AI coding agents |

### Dependency graph

```mermaid
graph BT
  core["@assistkit/core<br/>(isomorphic, zero deps)"]
  server["@assistkit/server"] --> core
  providers["@assistkit/providers"] --> core
  server -. "optional dynamic import<br/>on initialize()" .-> providers
  memory["@assistkit/memory"] --> server
  knowledge["@assistkit/knowledge"] --> server
  express["@assistkit/express"] --> server
  nestjs["@assistkit/nestjs"] --> server
  client["@assistkit/client<br/>(browser-safe)"] --> core
  react["@assistkit/react"] --> client
  ui["@assistkit/ui"] --> client
```

Enforced rules

1. `core` and `client`, `react`, `ui` never import `node:*` modules, `server`, `providers`, `memory`, or
   `knowledge`. Enforced by package dependencies, an ESLint `no-restricted-imports` rule, and a test that
   scans the built browser bundles for `node:` specifiers and server package names.
2. `server` does not depend on `providers`. A provider given as a config object (`{ type: "openai", ... }`)
   is resolved by a dynamic `import("@assistkit/providers")` inside `initialize()`; if the package is
   missing, `initialize()` throws `AssistantConfigurationError` naming the package to install. A provider
   instance can always be passed directly instead.
3. Database drivers, vector database SDKs, PDF parsers and OpenTelemetry are optional peer dependencies.
   Adapters accept the caller's client object through a minimal structural interface, so no driver version
   is pinned by AssistKit.

## 3. Runtime architecture

```mermaid
sequenceDiagram
  participant B as Browser (client/react)
  participant H as HTTP handler
  participant A as Assistant runtime
  participant M as Model provider
  participant T as Tool
  participant S as Store
  B->>H: POST /chat/stream {message, conversationId, context}
  H->>H: authenticate(request) → Principal (server-side)
  H->>H: validate body + client context schema, rate-limit hook
  H->>A: assistant.stream({message, principal, clientContext, signal})
  A->>S: load conversation (scoped by tenant+user)
  A->>A: resolve app context, build instructions
  loop until final answer or budget exhausted
    A->>M: generate/stream(messages, tool schemas)
    M-->>A: text deltas / tool calls
    A->>A: policy check (permission, authorize, approval)
    A->>T: execute(validated args, ctx) with timeout + signal
    T-->>A: result (validated, truncated, marked untrusted)
  end
  A->>S: append messages, usage
  A-->>H: AssistantEvent stream
  H-->>B: SSE events
```

### 3.1 Assistant lifecycle

`createAssistant(config)` validates the static part of the config synchronously and returns an
`Assistant` in state `created`. `initialize()` resolves the provider, runs plugin `setup()` hooks, calls
`store.initialize?.()` (for example to create tables when `autoMigrate` is set), and moves to `ready`.
`chat()`/`stream()` before `initialize()` call it implicitly once, so short scripts still work.
`shutdown({ timeoutMs })` stops accepting runs (new calls reject with `ASSISTANT_SHUTTING_DOWN`), waits for
in-flight runs, aborts the rest at the deadline, then runs plugin `teardown()` and `store.close?.()`.

### 3.2 Agent loop

One engine implementation, an async generator of `AssistantEvent`s, backs `chat()`, `stream()` and the
HTTP handler, so streaming and non-streaming runs cannot diverge.

1. Admission: the assistant-wide semaphore (`limits.maxConcurrentRuns`) admits the run or fails fast with
   `OVERLOADED`; there is no unbounded wait queue. A per-conversation lock serialises runs on the same
   conversation within a process.
2. Load: history (last `memory.maxMessages`, trimmed to the token budget without splitting tool-call /
   tool-result pairs), conversation summary, long-term facts for the principal, resolved app context.
3. Instructions: the instruction builder renders identity, instructions, behavior, rules, tool policy, the
   untrusted-content policy, app context and memory into the system prompt. Developers can replace any
   section or the whole builder.
4. Step loop, bounded by `maxSteps`, `maxToolCalls`, `maxDurationMs`, `maxTokens`: call the model; if it
   returns tool calls, run them through the tool executor and loop; otherwise finish. On the last allowed
   step, tools are withheld so the model must answer. Exceeding the token or duration budget ends the run
   with `BUDGET_EXCEEDED` / `EXECUTION_TIMEOUT` and the configured fallback message.
5. Persist: the user message, assistant messages and tool messages are appended atomically per run; usage
   is attached to the assistant message.

Delegation depth (an assistant used as a tool of another) is carried in the run context and capped by
`limits.maxDepth`.

### 3.3 Tools

```ts
const getProducts = createTool({
  name: "get_products",
  description: "Search the product catalog",
  parameters: z.object({ query: z.string().max(200) }),
  output: z.array(Product),            // optional result validation
  permission: "auto",                  // "auto" | "approval" | "disabled"
  requires: ["catalog:read"],          // checked against principal.permissions
  authorize: (ctx) => ctx.principal.roles.includes("customer"),
  timeoutMs: 5_000,
  retry: { maxAttempts: 3 },           // honoured only when idempotent: true
  idempotent: true,
  sideEffects: false,
  execute: async ({ query }, ctx) => ctx.services.products.search(query, { signal: ctx.signal }),
});
```

Execution pipeline per call: resolve tool (unknown name: error result to the model) → effective permission
(tool default, overridden by `config.tools.permissions[name]`, `disabled` when
`limits.allowToolExecution` is false, or when `sideEffects` and `allowSideEffects` is false) →
`requires` + `authorize(ctx)` → approval (see 3.6) → Zod validation of arguments (validation errors are
returned to the model so it can correct itself) → `execute` with `AbortSignal` and timeout → optional
output validation → serialise and truncate to `limits.maxToolResultChars`. Independent calls in one step
run concurrently up to `limits.maxConcurrentTools`; a tool with `parallel: false` forces the step to run
sequentially. Thrown errors become a generic message for the model unless the tool throws
`ToolUserError`, whose message is meant to be shown.

### 3.4 Plugins

```ts
export const zendesk = definePlugin((options: ZendeskOptions) => ({
  name: "zendesk",
  configSchema: ZendeskOptionsSchema,        // validated at install
  tools: [createTicket, findTicket],
  instructions: "You can open support tickets.",
  services: { zendesk: new ZendeskClient(options) },
  hooks: { beforeToolCall, afterRun },
  setup: async (api) => { /* register more tools, read config */ },
  teardown: async () => { /* close clients */ },
}));

createAssistant({ plugins: [zendesk({ subdomain: "acme", token: env.ZENDESK_TOKEN })] });
```

Plugins can contribute tools, instruction sections, services, and lifecycle hooks
(`beforeRun`, `afterRun`, `beforeToolCall`, `afterToolCall`, `onError`). Plugin tool names are checked for
collisions at `initialize()`. Hooks run in registration order; a hook that throws fails the run (no silent
swallowing). Plugins cannot change tool permissions or the security policy section of the prompt.

### 3.5 Memory model

| Kind | Lifetime | Storage | Interface |
| --- | --- | --- | --- |
| Working memory | One run | Process | `ctx.state` (a `Map` on the run context) |
| Short-term memory | One conversation | `ConversationStore` | message history + rolling summary |
| Long-term / user memory | Per principal, across conversations | `MemoryStore` | facts (`remember`, `recall`, `forget`) |
| Semantic memory | Per principal | `SemanticMemory` (no implementation shipped yet) | embedding search over past content |

Every store method takes a `Scope` (`{ tenantId, userId }`) as its first argument. Store keys and SQL
`WHERE` clauses always include both, so a conversation id from another tenant or user resolves to "not
found", never to someone else's data. Anonymous browser visitors receive a server-signed session token;
their scope is `{ tenantId: <configured default>, userId: "anon:<sessionId>" }`.

Context compression: when the loaded history exceeds `memory.summarize.triggerTokens`, older messages are
summarised by the model (or a separate, cheaper provider) into `conversation.summary`; the prompt then
carries the summary and the most recent `keepRecentMessages` messages. Summaries are stored, not
recomputed per turn.

Store interfaces ship with a contract test suite (`@assistkit/server/testing`) that every adapter,
including third-party ones, runs; it includes cross-tenant and cross-user isolation cases. The suites
take `describe`/`it` as arguments, so they run under vitest, jest or `node:test`, and each test uses a
fresh random tenant, so they can run against a shared database.

#### Persistent stores (`@assistkit/memory`)

One store class per database implements both `ConversationStore` and `MemoryStore`. Each takes a client the
application creates and owns (connection pooling, TLS and credentials stay with the host); the package
imports no driver, and structural client types keep it compatible with the drivers below.

| Store | Client | Atomic append | Notes |
| --- | --- | --- | --- |
| `postgresStore({ client })` | `pg` `Pool`/`Client` or compatible | One statement: `UPDATE … last_seq` in a CTE, then `INSERT … SELECT`; the row lock serialises writers | `initialize()` runs idempotent `CREATE … IF NOT EXISTS` DDL under an advisory lock; `migrate: false` plus `postgresSchema()` for your own migration tool. Messages cascade on conversation delete |
| `sqliteStore({ database })` | `node:sqlite` `DatabaseSync` or `better-sqlite3` | `BEGIN IMMEDIATE` transaction | Sets `busy_timeout`, so several processes can share one file |
| `redisStore({ client })` | ioredis (`Redis`, `Cluster`) or node-redis | Lua scripts (`EVALSHA`, falling back to `EVAL`) | All keys of one user share a hash tag (Cluster-safe); scope values are URI-encoded into keys; optional TTL; message cap (default 1000) |
| `mongoStore({ db })` | `mongodb` `Db` | `findOneAndUpdate` reserves a sequence range, then `insertMany` | JSON-valued fields are stored as strings so metadata keys are never operators; messages reference the conversation's `_id`, so a re-created conversation never sees old messages. A failed insert leaves a gap in sequence numbers |

All four validate scopes and ids before any query (ids: 1-128 of `A-Z a-z 0-9 _ -`), use parameterised
queries or structured filters only, accept table, schema, key and collection prefixes only as plain
identifiers from configuration, and turn driver errors into `MEMORY_STORAGE_ERROR` with the driver error kept in
`cause` and out of the message. Listing uses keyset cursors over `(updatedAt, id)`, stable while
conversations change; `updatedAt` never moves backwards. `initialize()` never drops or alters data.

### 3.6 Approval workflows

Tools with `permission: "approval"` need an explicit decision before they run. Two mechanisms:

- Policy callback: `approvals.handler(request)` returns `approve` or `deny` synchronously from the server's
  point of view (for example a rules engine).
- Human in the loop: without a handler, the run stops with status `awaiting_approval`, persists the pending
  tool calls on the conversation, and emits `approval.required`. The browser shows the request; the user's
  decision is posted to `POST /conversations/:id/approvals`, which resumes the run on any server instance.
  The principal resuming must equal the principal that started the run.

No decision means no execution: a missing handler in a non-interactive call, an expired request, or a
mismatched principal is a denial.

### 3.7 Application context

Two inputs with different trust:

- `Principal` (trusted): `{ userId, tenantId, roles, permissions, attributes }`. Produced only by the
  server's `authenticate(request)` hook or by server code calling `assistant.chat()` directly. Never read
  from the request body.
- Client context (untrusted hints): for example `{ page: "/products/42", productId: "42" }`. Dropped
  entirely unless the developer supplies `clientContextSchema`; validated with it (unknown keys stripped,
  length-limited).

`context.resolve({ principal, clientContext })` turns these into the trusted `AppContext` (for example it
loads the cart for `principal.userId`, or checks that the order id in the hint belongs to that user).
Only the fields selected by `context.expose` (or rendered by `context.render`) reach the model, inside a
delimited block labelled as data. Tools receive the full `AppContext` and the developer's `services` object;
they never receive the HTTP request.

### 3.8 Answers from documents

`knowledge` is a config field, not a plugin: plugins cannot add HTTP routes, public config, cleanup when a
conversation is deleted, or sources on messages. The server defines the `KnowledgeBase` interface and never
imports `@assistkit/knowledge`.

- The model searches through two built-in tools, `search_documents` and `read_document`. Passages reach it as
  delimited, untrusted data.
- Each passage gets a number that is unique within the loaded history. Only cited passages become
  `sources`, saved in the message metadata. Summaries leave the numbers out, because numbering starts again after one.
- Deleting an attached document also removes its passages from saved messages, through the optional
  `ConversationStore.updateMessages`, under the conversation's run lock. That lock is per process, so a run on another
  instance can still save a passage it found before the delete. Two deletes on different instances are handled: whoever
  writes reads the messages again and removes what the other write brought back.
- A passage belongs to a namespace: shared (every tenant, or one) or one conversation (tenant, user and
  conversation id). Every store method takes the namespace.
- Each upload is parsed in a child process with a time and memory limit, and indexed within the request, because the
  SDK owns no background queue. A worker thread is not enough: V8 aborts the whole process when a hostile file makes it
  exceed certain internal limits. The child reads the file in a thread of its own, so it can still watch the memory.
- An upload must arrive within `readTimeoutMs`, so stalled requests cannot hold every place.
- The server owns the upload switch. `UploadPolicy.enabled()` is asked for every upload and every `/config` request, and a
  failing check, or any answer but `true`, counts as off. React shows the attach button only when `/config` offers uploads.
- Uploads can have their own index store and a `FileStore` for the original files. Files are deleted before the index entry,
  so a failed delete leaves the document listed and can be repeated. A store that drops uploads on its own reports them
  through `KnowledgeStore.onEvict`, and their files are deleted too.
- Search merges two rankings by position: similarity, and literal matches of codes and numbers in the question.

## 4. Configuration

```ts
const assistant = createAssistant(defineConfig({
  name: "Acme helper",
  description: "Answers questions about Acme orders and products",
  provider: { type: "openai", apiKey: process.env.OPENAI_API_KEY, model: "gpt-4.1", temperature: 0.3 },
  instructions: "You help customers of the Acme store.",
  behavior: { tone: "friendly", language: "en", responseStyle: "concise", responseFormat: "markdown",
              personality: "patient and upbeat", rules: ["Never invent order data"] },
  tools: [getProducts],
  services: { products },
  memory: { store: postgresStore({ client: pool }), maxMessages: 50, longTerm: { enabled: true } },
  limits: { maxSteps: 6, maxToolCalls: 10, maxDurationMs: 60_000, maxTokens: 50_000 },
  streaming: { enabled: true },
  ui: { title: "Acme help", theme: "auto", welcomeMessage: "Hi! How can I help?",
        suggestedQuestions: ["Where is my order?"] },
}));
```

Sources and precedence (later wins): built-in defaults → `extends` chain → config files (JSON, `.js`,
`.mjs`, loaded by `loadConfig()`) → environment variables (`ASSISTKIT_` prefix, `__` for nesting, e.g.
`ASSISTKIT_PROVIDER__MODEL`) → programmatic overrides → `assistant.updateConfig()` at runtime. Plain data
objects merge deeply; arrays, functions, class instances and objects with function members (provider
instances, stores, loggers, hook sets) replace the earlier value as a unit, so an override such as
`{ provider: myProvider }` is never blended with a provider config from a file. JSON strings support `${VAR}` and `${VAR:-default}` interpolation; a
missing variable without a default is an error, not an empty string.

Validation: one Zod schema produces defaults and typed errors. `AssistantConfigurationError` lists every
issue with its path (`provider.temperature: Expected number <= 2, received 3`). `configVersion` (currently
`1`) lets future releases migrate older files explicitly.

Runtime updates: `updateConfig(patch)` validates the merged result and swaps it atomically; in-flight runs
keep the snapshot they started with. Changing the provider re-resolves it.

Secrets: `getConfig()` returns a deep copy with secret-looking keys (`apiKey`, `token`, `secret`,
`password`, `authorization`, `cookie`, ...) replaced by `"[REDACTED]"`; the assistant's `inspect` and
`toJSON` do the same. The browser only ever receives `getPublicConfig()`, an allowlisted projection
(`name`, `description`, `ui`, `streaming.enabled`, feature flags). It is built field by field, not by
deleting secrets from the full config, so a new secret field cannot leak by omission.

## 5. Provider abstraction

```ts
interface ModelProvider {
  readonly name: string;                       // "openai"
  readonly model: string;
  capabilities(model?: string): ProviderCapabilities;
  generate(request: ModelRequest): Promise<ModelResponse>;
  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
  embed?(request: EmbedRequest): Promise<EmbedResponse>;
}
```

`ProviderCapabilities` covers streaming, tools, parallel tool calls, JSON mode, JSON schema output,
`temperature`, `topP`, `stop`, system messages and embeddings. Capabilities come from the adapter's model
table (for example OpenAI reasoning models reject `temperature`) and can be overridden in config. The
runtime drops unsupported sampling parameters with a debug log, falls back from JSON-schema output to JSON
mode plus Zod validation (with one repair attempt) to instruction-only JSON, and fails at `initialize()` if
tools are registered but the model cannot call tools.

Adapters use the platform `fetch` (keep-alive connection reuse comes from Node's undici pool), accept a
custom `fetch`, `baseURL` and `headers`, apply the shared retry policy (exponential backoff with full
jitter, `Retry-After` honoured, only for 408/409/429/5xx and network errors, never after a stream has
produced output), enforce `timeoutMs` with `AbortSignal.any`, and map failures to the error hierarchy.
OpenRouter, Ollama and generic OpenAI-compatible endpoints share the OpenAI chat-completions adapter with
their own defaults. Custom providers implement `ModelProvider` directly, or register a config type with
`registerProviderType(type, factory)`.

`createProvider(spec)` checks adapter options before construction: unknown keys and wrong types are
reported with their path (`provider.apikey: not an option of the "openai" provider`). Sampling keys
(`temperature`, `maxTokens`, `topP`, `stop`, `providerOptions`) are not passed to the adapter; the runtime
applies them per request after the capability check.

The Anthropic adapter uses the official `@anthropic-ai/sdk` (an optional peer dependency, imported only
when `type: "anthropic"` is used) rather than raw HTTP, so request shapes, error classes and stream
assembly track the API. It never sends sampling parameters or forced `tool_choice` (current models reject
them), sends structured output as `output_config.format`, enables top-level prompt caching, and, for
models that support it, the server-side refusal fallback (`fallbacks: "default"`, beta
`server-side-fallback-2026-07-01`; disable with `refusalFallback: false`). Tool calls from a turn that
stopped on `refusal` or `max_tokens` are discarded because their input may be incomplete.

Provider replay data: some APIs require parts of a model turn to be sent back verbatim (Anthropic thinking
blocks, Gemini `thoughtSignature`). Adapters put this in `providerMetadata` on the response and on tool
calls; the runtime keeps it on messages within the current run and never persists it. Turns loaded from
storage are rebuilt from text and tool calls, which both APIs accept for earlier turns.

## 6. Wire protocol (server ↔ browser)

Endpoints, relative to the mount path:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness and readiness (`ready`, `shuttingDown`) |
| `GET` | `/config` | `PublicAssistantConfig` |
| `POST` | `/sessions` | Issue an anonymous session token (only if anonymous access is enabled) |
| `POST` | `/chat` | Send a message, JSON response |
| `POST` | `/chat/stream` | Send a message, SSE response |
| `GET` | `/conversations` | List the caller's conversations (cursor pagination) |
| `GET` | `/conversations/:id` | Conversation and messages |
| `DELETE` | `/conversations/:id` | Delete a conversation |
| `POST` | `/conversations/:id/approvals` | Approve or deny pending tool calls |
| `GET`, `POST` | `/conversations/:id/documents` | List or upload documents (only with uploads enabled) |
| `DELETE` | `/conversations/:id/documents/:documentId` | Remove a document |

SSE events (`event:` line = `type`, `data:` = JSON):
`run.started`, `text.delta`, `tool.started`, `tool.completed` (only with `toolEvents: true`),
`approval.required`, `run.completed` (final message, usage, finish reason), `error` (`{ code, message }`,
safe message only). Internal step events are not sent. A heartbeat comment (`: ping`) is sent every 15
seconds while a run is active; the stream ends after `run.completed` or `error`. Client disconnects abort
the run. Errors that happen before the first event (validation, authorization, unknown conversation) are
returned as ordinary HTTP errors, not as a stream.

### 6.1 HTTP handler (`@assistkit/server/http`)

`createAssistantHandler(assistant, options)` returns a Web-standard `(Request) => Promise<Response>`
function with `basePath` and `handles(pathname)` properties.

| Option | Default | Meaning |
| --- | --- | --- |
| `authenticate({ request, route })` | — | Returns the `Principal` (`userId`, optional `tenantId`, `permissions`, `attributes`) or `null` for 401. Identity always comes from here, never from the body |
| `anonymous` | off | `{ secret, ttlSeconds?, tenantId? }`: enables `POST /sessions` and signed anonymous tokens (`x-assistkit-session`). A visitor becomes `{ userId: "anon:<sessionId>", attributes: { anonymous: true } }`. At least one of `authenticate` and `anonymous` is required |
| `basePath` | `""` | Mount path, for example `/api/assistant` |
| `cors` | off | `{ origin: string \| string[] \| (origin) => boolean, credentials?, allowHeaders?, maxAgeSeconds? }`. `"*"` with credentials is refused |
| `rateLimit({ request, route, principal })` | — | Return `false` or `{ retryAfterMs }` to answer 429 with `Retry-After` |
| `maxBodyBytes` | 256 KiB | Larger bodies get 413, counted while reading |
| `heartbeatMs` | 15000 | SSE keep-alive interval |
| `toolEvents` | `false` | Send `tool.started`/`tool.completed` (tool names only) |
| `exposeApprovalArguments` | `false` | Include tool arguments in approval requests sent to the browser |
| `logger` | assistant's | Where request failures are logged |

Every response has `cache-control: no-store` and `x-content-type-options: nosniff`. JSON bodies must be
sent as `application/json` (415 otherwise) and are validated with Zod before any model call.

Anonymous session tokens are `<sessionId>.<expiry>.<HMAC-SHA256>`, signed with Web Crypto. Pass several
secrets to rotate: the first signs, all verify. Secrets must be at least 32 characters. The token is a
bearer credential for the visitor's conversations; the client keeps it in `localStorage` by default (see
section 7), so an XSS on the host page can read it, as it could read any cookie-less credential.

`@assistkit/server/node` adapts the handler to `node:http` (`toNodeHandler(handler)` or
`createNodeHandler(assistant, options)`). It works as plain `http.createServer` callback and as
Express/Connect middleware: with a `next` argument, paths outside `basePath` fall through, and a body
already parsed by `express.json()` is accepted.

### 6.2 Mounting the handler

Express (or any Connect-style framework):

```ts
import { createNodeHandler } from "@assistkit/server/node";

app.use(createNodeHandler(assistant, { basePath: "/api/assistant", authenticate }));
```

Next.js App Router, `app/api/assistant/[...path]/route.ts`:

```ts
import { createAssistantHandler } from "@assistkit/server/http";
import { assistant } from "@/lib/assistant";

const handler = createAssistantHandler(assistant, { basePath: "/api/assistant", authenticate });
export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };
export const dynamic = "force-dynamic";
```

Hono:

```ts
app.all("/api/assistant/*", (c) => handler(c.req.raw));
```

Fastify: leave the body unread inside an encapsulated plugin, then hand the raw request over.

```ts
import { toNodeHandler } from "@assistkit/server/node";

const node = toNodeHandler(createAssistantHandler(assistant, { basePath: "/api/assistant", authenticate }));
await app.register(async (scope) => {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
  scope.all("/api/assistant/*", (request, reply) => {
    reply.hijack();
    node(request.raw, reply.raw);
  });
});
```

The Hono and Fastify recipes run as tests (`packages/server/test/frameworks.test.ts`); the Node bridge,
including fall-through and pre-parsed bodies, is tested with `node:http` (`http.test.ts`). The Next.js
recipe passes the same Web handler as Hono. Express and NestJS get packages with their own integration
tests in Phase 4. Other runtimes (Bun, Deno, edge workers) have not been tested: the server package
imports `node:util`, so they need Node compatibility.

## 7. Browser SDK and UI

`@assistkit/client`: `createAssistantClient({ endpoint, headers, credentials, fetch, anonymous })` with
`getConfig`, `health`, `createSession`, `sendMessage`, `streamMessage` (async iterable, abortable),
`respondToApprovals`, `streamApprovals` and `conversations.list/get/delete`. Server errors become
`AssistantError`s with the server's code and safe message; network failures become `NETWORK_ERROR`, and a
stream that ends without a final event is reported as one too. With anonymous access (the default) the
client gets a session on first use, stores its token (`localStorage` when available, otherwise memory),
shares one session request between parallel calls, and renews the token once on a 401.

`createChatStore(client, options)` is a framework-free state machine
(`idle | submitting | streaming | awaiting_approval | error`) with `getState()` and `subscribe()`, which is
what React's `useSyncExternalStore` expects. State is immutable. It holds the messages (each `complete`,
`streaming`, `stopped` or `error`), pending approvals, running tools and the last error. Conversation ids
are generated on the client, and the server creates the conversation on first use. `persist` remembers
the conversation id so a reload continues it; an unknown or foreign id starts a new conversation. Text
before a tool call is closed into its own message, as the server stores it.

`@assistkit/react`: `AssistantProvider` (creates the client and store), `AssistantWidget` (launcher and
floating dialog; Escape closes it and focus returns to the launcher), `AssistantWindow` (inline panel),
`ChatMessages` (`role="log"`, follows new text only while scrolled to the bottom), `ChatInput` (Enter
sends, Shift+Enter adds a line, safe with IME composition, Stop while answering), `MessageBubble`,
`TypingIndicator`, `StreamingResponse`, `SuggestedQuestions`, `ApprovalPrompt`, `ErrorNotice` (retry);
hooks `useAssistant`, `useChat`, `useConversation`, `useConversations`, `useAssistantStatus`. Theming uses
CSS custom properties (`--ak-*`) from `@assistkit/react/styles.css`; light, dark and system themes;
colours, fonts, radius, size, position, logo, avatars, title, welcome message and suggested questions come
from the server's public `ui` config with the provider's `ui` prop merged over it. Every component takes a
`className`, a `components` map replaces building blocks, and `labels` translates every string. The
bundle starts with `"use client"` for the Next.js App Router and renders on the server without touching
browser APIs. Assistant messages are rendered by a small Markdown renderer that builds React elements: no
`dangerouslySetInnerHTML`, HTML in the text is shown as text, and links are kept only for absolute
`http`, `https` and `mailto` URLs (external links get `rel="noopener noreferrer nofollow"`).

Browser packages (`core`, `client`, `react`) may import only each other and React. ESLint enforces this on
sources, and `scripts/check-browser-bundles.mjs` (`pnpm check:browser`, also run as a test) checks
sources and built bundles for Node built-ins, Node globals and server packages.

`@assistkit/ui`: `<assistkit-widget endpoint="/api/assistant">`, the same features in a Shadow DOM custom
element for sites without React.

## 8. Security model

Trust boundaries

| Zone | Trust | Examples |
| --- | --- | --- |
| Browser | Untrusted | message text, client context, conversation ids, approval decisions |
| Host server code | Trusted | `authenticate`, `context.resolve`, tools, services, config |
| Model output | Untrusted | text, tool names, tool arguments, structured output |
| External content | Untrusted | tool results, retrieved documents, fetched web pages |

Controls

- Credentials: provider keys live only in server config, are redacted from `getConfig()`, logs and errors,
  and are never part of `PublicAssistantConfig`. Browser packages cannot import server code (section 2).
- Identity: the HTTP handler requires `authenticate(request)`; there is no default that trusts the body.
  Anonymous access is opt-in and uses HMAC-signed session tokens with expiry.
- Isolation: every store call is scoped by tenant and user; contract tests cover cross-scope access.
- Authorization: tool permission, `requires`, and `authorize(ctx)` are evaluated in code on every call.
  Model text cannot change them; the security section of the system prompt is not replaceable by plugins.
- Approvals: sensitive tools require an explicit decision; absence of a decision is a denial.
- Input validation: Zod schemas for request bodies, client context, tool arguments and config; size limits
  on bodies (`maxBodyBytes`), messages (`limits.maxInputChars`) and tool results.
- Output validation: optional Zod schema for tool results and structured outputs; Markdown rendering in the
  browser escapes HTML and filters link protocols.
- Prompt injection: tool results and documents are wrapped in delimited blocks with a standing instruction
  that their content is data; delimiters inside the content are neutralised. This reduces, but does not
  remove, the risk; the enforced controls above are what bound the damage.
- SSRF: the built-in fetch tool and URL loaders resolve DNS at connect time, reject loopback, private,
  link-local, CGNAT and metadata addresses (IPv4 and IPv6, including mapped forms), allow only
  `http`/`https` (optionally only `https`), support host allowlists, re-check every redirect, and cap
  response size and time.
- Filesystem: the directory loader is confined to a configured root (`realpath` check against symlink
  escape) with an extension allowlist and size limit. There is no generic file tool.
- Resource limits: execution budgets, run and tool concurrency limits, request timeouts, bounded in-memory
  stores (LRU + TTL), no unbounded queues.
- Rate limiting: a `rateLimit({ principal, request, route })` hook before any model call; AssistKit does not
  ship a limiter because correct limits need shared state the host owns (Redis, gateway).
- Errors: clients receive `{ code, message }` with a safe message; internal details stay in server logs.
- Observability privacy: message content and tool arguments are not logged or traced unless
  `observability.logContent` is enabled.

## 9. Observability

The logger interface matches pino's `(obj, msg)` signature, so a pino instance can be passed directly;
the default is silent. Typed events (`run.started`, `run.completed`, `provider.request`,
`provider.response`, `provider.retry`, `tool.started`, `tool.completed`, `tool.failed`, `error`) are
available through `assistant.on()` and carry latency, token usage, model, and cost when the developer
supplies a `pricing` table (AssistKit ships no prices because they change). `@assistkit/server/otel`
turns these events into OpenTelemetry spans and attributes; it requires the optional peer
`@opentelemetry/api`.

## 10. Performance and scalability

- Stateless servers: conversations, summaries, facts and pending approvals live in the store, so any
  instance can serve any request; the per-conversation lock is process-local, and adapters for shared
  stores document their cross-instance behaviour.
- Bounded memory: in-memory stores have size and TTL limits; history is windowed; tool results truncated;
  SSE streams are pull-based (backpressure from the consumer).
- Cancellation: one `AbortSignal` per run, combined with the duration budget and client disconnect, reaches
  provider requests and tools.
- No polling, timers only for the SSE heartbeat of an active stream and for timeouts, all cleared.
- Graceful shutdown: `assistant.shutdown()` drains in-flight runs before closing stores.

## 11. Tooling

| Concern | Choice | Reason |
| --- | --- | --- |
| Package manager | pnpm workspaces | strict dependency isolation catches undeclared imports |
| Language | TypeScript 6.0 (strict, `noUncheckedIndexedAccess`) | TypeScript 7 (native) has no JavaScript compiler API, which tsup's declaration bundling and typescript-eslint (`<6.1`) need |
| Build | tsup 9: ESM + CJS + `.d.ts`/`.d.cts` per entry | dual-format packages with bundled declarations |
| Tests | Vitest 5 (Node and jsdom environments), Testing Library for React | |
| Database tests | `docker-compose.test.yml` (PostgreSQL 17, Redis 8, MongoDB 8 on loopback ports, no volumes); suites read `ASSISTKIT_TEST_{POSTGRES,REDIS,MONGODB}_URL` and are skipped with a notice when unset | `pnpm test` needs no database; CI starts the services |
| Lint | ESLint 10 + typescript-eslint strict type-checked | catches floating promises and unsafe `any` |
| Package checks | publint + Are The Types Wrong | verifies `exports` maps and type resolution for ESM and CJS |
| Versioning | Changesets | per-package semver and changelogs |
| Runtime support | Node.js >= 22 (22, 24, 26 in CI); evergreen browsers | Node 20 reached end of life in April 2026 |

## 12. Implementation plan

Each phase ends with: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, package checks, and a
written report of what is complete and what is not.

| Phase | Scope | Acceptance criteria |
| --- | --- | --- |
| 1 | Repo tooling; `core` (types, errors, SSE, retry, mock provider); `server` config system, lifecycle, instruction builder, agent loop, `chat()`/`stream()`; `providers` (all six adapters) | A mock-provider assistant answers and streams; every adapter passes mocked-HTTP tests for text, streaming, tool calls, errors, retries and timeouts; invalid config yields path-specific errors; `getConfig()` redacts secrets |
| 2 | Tool system (validation, permissions, authorization, timeouts, retries, parallelism, budgets); `ConversationStore`/`MemoryStore` interfaces, in-memory stores, contract suite; conversation API; summarisation; `memory` package (Redis, PostgreSQL, SQLite, MongoDB) | Tool-calling runs end to end with the mock provider; budget exhaustion is tested; contract suite passes for all adapters (real Redis/PostgreSQL/MongoDB via Docker, skipped with a notice when unavailable); cross-user and cross-tenant isolation tests pass |
| 3 | HTTP handler + SSE, Node bridge, sessions; `client` + chat store; `react` components, hooks, theming | Handler tests over real HTTP; client streams from a live handler in tests; React components tested in jsdom; browser bundles contain no `node:` imports or server code |
| 4 | Plugins; application context + client context schema; authentication hooks; approval workflows (callback and human-in-the-loop resume); `express`, `nestjs` packages; `ui` custom element | Approval resume works across two assistant instances sharing a store; Express and NestJS integration tests over HTTP; untrusted client context cannot change the principal |
| 5 | `knowledge`: file parsing (text, Markdown, HTML, CSV, JSON, PDF, Office), directory source, chunking, embeddings, in-memory/pgvector stores, uploads, citations. Deferred: URL loader, Qdrant, semantic memory, OCR | Retrieval tests with deterministic embeddings; store contract with isolation tests; hostile-file tests; directory source cannot escape its root |
| 6 | Observability events, pino compatibility, OpenTelemetry bridge, cost estimation; security hardening pass; load and concurrency tests; graceful shutdown | Event and span tests; SSRF and isolation test suites; shutdown drains in-flight runs |
| 7 | README, API reference, guides, ten runnable examples (tested in CI), CI/CD, release workflow with npm provenance, Changesets | Examples run in CI with the mock provider; `pnpm pack` output passes publint and attw |

## 13. Risks

| Risk | Mitigation |
| --- | --- |
| Provider APIs change shape | Adapters are isolated, tested against recorded payloads, and accept `providerOptions` passthrough |
| Prompt injection through documents or tool results | Enforced permissions and approvals bound impact; delimiting reduces likelihood |
| Per-conversation lock is process-local | Documented; stores append messages atomically, so concurrent writers interleave but do not corrupt |
| Bundle size of the React package | No runtime dependency besides React; Markdown renderer is small and replaceable |
| Dual ESM/CJS hazards | Stateless modules and `instanceof`-free error checks (`isAssistantError` uses the `code` brand) |
| TypeScript 7 migration | Revisit when tsup and typescript-eslint support it; source stays compatible |
