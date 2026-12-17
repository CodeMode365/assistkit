# @assistkit/providers

Model provider adapters for AssistKit: OpenAI, Anthropic, Google Gemini, OpenRouter, Ollama and any
OpenAI-compatible API. Every adapter implements the `ModelProvider` interface from `@assistkit/core`,
with text, streaming, tool calls, retries and timeouts. OpenAI, Gemini, OpenRouter, Ollama and the
OpenAI-compatible adapter use `fetch` only; the Anthropic adapter uses the official SDK.

```sh
npm install @assistkit/server @assistkit/providers zod
npm install @anthropic-ai/sdk   # only for Anthropic
```

Requires Node.js 22+.

## Usage

The usual way is a provider config on the assistant. `@assistkit/server` loads this package on demand
during `initialize()`:

```ts
import { createAssistant } from "@assistkit/server";

const assistant = createAssistant({
  name: "Support",
  provider: { type: "anthropic", model: "claude-sonnet-5-5", apiKey: process.env.ANTHROPIC_API_KEY },
});
```

Or create the adapter yourself and pass the instance:

```ts
import { openai } from "@assistkit/providers/openai";

const assistant = createAssistant({ name: "Support", provider: openai({ model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY }) });
```

Each adapter has its own entry point (`@assistkit/providers/openai`, `/anthropic`, `/gemini`,
`/openrouter`, `/ollama`, `/openai-compatible`), so a bundle contains only the adapters it imports.
`createProvider(spec)` from the main entry builds any of them from a plain object, the form used in
config files.

## Providers

| `type` | Factory | Default `baseURL` | API key |
| --- | --- | --- | --- |
| `openai` | `openai()` | `https://api.openai.com/v1` | required |
| `anthropic` | `anthropic()` | the SDK's default | optional: the SDK falls back to `ANTHROPIC_API_KEY` |
| `gemini` | `gemini()` | `https://generativelanguage.googleapis.com/v1beta` | required |
| `openrouter` | `openrouter()` | `https://openrouter.ai/api/v1` | required |
| `ollama` | `ollama()` | `http://localhost:11434/v1` | not needed |
| `openai-compatible` | `openaiCompatible()` | none, `baseURL` is required | sent when given |

Only the Anthropic SDK reads an environment variable on its own. Pass every other key explicitly, for
example from `process.env`.

### Options for every adapter

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | required | Default model id; a request can override it |
| `apiKey` | | See the table above |
| `baseURL` | per provider | For proxies, gateways and self-hosted servers |
| `headers` | none | Extra request headers |
| `timeoutMs` | `60000` | Per request. For streams, the time until response headers arrive |
| `retry` | 3 attempts | `{ maxAttempts, initialDelayMs, maxDelayMs, backoffMultiplier, jitter }`. Retries rate limits (429), timeouts, network errors and 408, 409 and 5xx responses. A `Retry-After` header sets the wait, up to `maxDelayMs` |
| `capabilities` | detected from the model | Override what the model supports, for example `{ jsonSchema: true }` |
| `fetch` | global `fetch` | Custom fetch, for proxies and tests |

In an assistant's provider config you can also set `temperature`, `maxTokens`, `topP`, `stop` and
`providerOptions` (merged into every request body). Those are request defaults, not adapter options.

### Adapter-specific options

| Adapter | Options |
| --- | --- |
| `openai` | `organization`, `project`, `embeddingModel`, `maxTokensField` (`"max_tokens"` or `"max_completion_tokens"`), `streamUsage` |
| `anthropic` | `defaultMaxTokens` (16000, or 64000 when streaming), `effort` (`low` to `max`), `promptCaching` (default `true`), `refusalFallback` (`"auto"` or `false`), `client` (your own SDK instance) |
| `gemini` | `embeddingModel`, `safetySettings` |
| `openrouter` | `siteUrl`, `appName` (sent as attribution headers), `embeddingModel`, `maxTokensField`, `streamUsage` |
| `ollama` | `embeddingModel`, `maxTokensField`, `streamUsage` |
| `openai-compatible` | `name` (shown in logs and errors), `embeddingModel`, `maxTokensField`, `streamUsage` |

Settings from a config file are checked: an unknown key (`apikey` instead of `apiKey`) or a wrong type
fails with an `AssistantConfigurationError` that names the setting.

## Examples

```ts
// Local model through Ollama
{ type: "ollama", model: "llama3.2" }

// Any OpenAI-compatible server: vLLM, LM Studio, Together, Groq, ...
{ type: "openai-compatible", name: "vllm", baseURL: "http://localhost:8000/v1", model: "my-model" }

// OpenRouter, with attribution
{ type: "openrouter", model: "anthropic/claude-sonnet-5-5", apiKey: process.env.OPENROUTER_API_KEY, appName: "Acme" }
```

## Errors

Vendor failures are translated into AssistKit errors from `@assistkit/core`: `ProviderAuthenticationError`
(401 and 403), `RateLimitError` (429, with `retryAfterMs`), `ContextLimitError` (input too long),
`ExecutionTimeoutError`, `NetworkError` and `ProviderError` for the rest. Error messages are built from
the vendor's response, never from the request headers that carry the key. They are for your logs:
`@assistkit/server/http` sends browsers a generic message instead.

## Custom provider types

Register a factory to use your own adapter from config files:

```ts
import { registerProviderType } from "@assistkit/providers";

registerProviderType("my-llm", (spec) => myProvider({ model: spec.model }));
// now: provider: { type: "my-llm", model: "v2" }
```

Built-in type names cannot be replaced. Passing a `ModelProvider` instance as `provider` needs no
registration. See `@assistkit/core` for the interface.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/providers>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/providers/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/providers/LICENSE) © 2026 CodeMode365
