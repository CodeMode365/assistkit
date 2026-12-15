import Anthropic from "@anthropic-ai/sdk";
import {
  abortReason,
  ContextLimitError,
  DEFAULT_CAPABILITIES,
  ExecutionTimeoutError,
  NetworkError,
  OperationAbortedError,
  ProviderAuthenticationError,
  ProviderError,
  RateLimitError,
  type FinishReason,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ProviderCapabilities,
  type RetryPolicy,
  type ToolCall,
} from "@assistkit/core";
import { parseRetryAfter } from "../shared/http.js";

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AnthropicOptions {
  /** e.g. "claude-opus-5-5". */
  readonly model: string;
  /** Default: the SDK's credential chain (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, `ant auth login` profile). */
  readonly apiKey?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  /** Per-request timeout. Default: the SDK's (scaled to max_tokens). */
  readonly timeoutMs?: number | undefined;
  /** `maxAttempts` maps to the SDK's retries (attempts - 1). Default: the SDK's 2 retries. */
  readonly retry?: Partial<RetryPolicy> | undefined;
  /** Output limit when a request sets none. Default 16000 (non-streaming) and 64000 (streaming). */
  readonly defaultMaxTokens?: number | undefined;
  /** `output_config.effort`. Default: the model's default. */
  readonly effort?: AnthropicEffort | undefined;
  /** Top-level automatic prompt caching. Default true. */
  readonly promptCaching?: boolean | undefined;
  /**
   * Server-side refusal fallback (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`):
   * when a safety classifier declines, the API reruns the request on a fallback model in the same
   * call. "auto" (default) enables it for models that support it; false disables it.
   */
  readonly refusalFallback?: "auto" | false | undefined;
  readonly capabilities?: Partial<ProviderCapabilities> | undefined;
  /** Use a preconfigured client (custom fetch, Bedrock/Vertex clients are not supported here). */
  readonly client?: Anthropic | undefined;
  /** Custom fetch passed to the SDK (tests, proxies). */
  readonly fetch?: ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;
}

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const FALLBACK_MODELS = /^claude-(fable-5-[12]|mythos-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/;

type AnthropicMessageParam = Anthropic.MessageParam;
type AnthropicContentParam = Anthropic.ContentBlockParam;
type AnyAnthropicMessage = Anthropic.Message | Anthropic.Beta.BetaMessage;

function mapStop(reason: string | null | undefined, hasToolCalls: boolean): FinishReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "tool_use":
      return hasToolCalls ? "tool_calls" : "stop";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "length";
    case "refusal":
      return "content_filter";
    default:
      return "other";
  }
}

function parseInput(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

/**
 * Converts provider-neutral messages. Assistant turns produced earlier in the same run carry the
 * exact content blocks Claude returned (thinking blocks included), which are replayed unchanged;
 * turns from earlier runs are rebuilt from text and tool calls (their thinking blocks are dropped,
 * which the API allows for blocks at the front of the history).
 */
export function toAnthropicMessages(messages: readonly Message[]): { system: string | undefined; messages: AnthropicMessageParam[] } {
  const systemParts: string[] = [];
  const out: AnthropicMessageParam[] = [];
  let pendingResults: Anthropic.ToolResultBlockParam[] = [];
  const flushResults = (): void => {
    if (pendingResults.length === 0) return;
    // All results for one assistant turn go in a single user message.
    out.push({ role: "user", content: pendingResults });
    pendingResults = [];
  };
  for (const message of messages) {
    if (message.role === "tool") {
      pendingResults.push({ type: "tool_result", tool_use_id: message.toolCallId, content: message.content, ...(message.isError ? { is_error: true } : {}) });
      continue;
    }
    flushResults();
    switch (message.role) {
      case "system":
        systemParts.push(message.content);
        break;
      case "user":
        out.push({ role: "user", content: message.content });
        break;
      case "assistant": {
        const replay = message.providerMetadata?.["anthropicContent"];
        if (Array.isArray(replay)) {
          out.push({ role: "assistant", content: replay as AnthropicContentParam[] });
          break;
        }
        const content: AnthropicContentParam[] = [];
        if (message.content.trim() !== "") content.push({ type: "text", text: message.content });
        for (const call of message.toolCalls ?? []) content.push({ type: "tool_use", id: call.id, name: call.name, input: parseInput(call.arguments) });
        if (content.length > 0) out.push({ role: "assistant", content });
        break;
      }
    }
  }
  flushResults();
  return { system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined, messages: out };
}

function fromMessage(message: AnyAnthropicMessage, fallbackModel: string): ModelResponse {
  let content = "";
  const toolCalls: ToolCall[] = [];
  for (const block of message.content) {
    if (block.type === "text") content += block.text;
    else if (block.type === "tool_use") toolCalls.push({ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) });
  }
  // Never run tools from a turn that was refused or cut off: the input may be incomplete.
  const unsafeTools = message.stop_reason === "refusal" || message.stop_reason === "max_tokens";
  const calls = unsafeTools ? [] : toolCalls;
  const input = message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
  return {
    content,
    toolCalls: calls,
    finishReason: mapStop(message.stop_reason, calls.length > 0),
    usage: { inputTokens: input, outputTokens: message.usage.output_tokens, totalTokens: input + message.usage.output_tokens },
    model: message.model || fallbackModel,
    id: message.id,
    // Replayed verbatim on the next request of this run (keeps thinking blocks valid).
    providerMetadata: { anthropicContent: message.content },
  };
}

/** SDK default request timeout, reported when no `timeoutMs` was configured. */
const SDK_DEFAULT_TIMEOUT_MS = 600_000;

function mapError(error: unknown, signal: AbortSignal | undefined, timeoutMs: number | undefined): Error {
  if (signal?.aborted === true) return abortReason(signal);
  if (error instanceof Anthropic.APIUserAbortError) return new OperationAbortedError(undefined, { cause: error });
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ExecutionTimeoutError("anthropic request timed out.", { cause: error, retryable: true, timeoutMs: timeoutMs ?? SDK_DEFAULT_TIMEOUT_MS });
  }
  if (error instanceof Anthropic.APIConnectionError) return new NetworkError("anthropic could not be reached.", { cause: error });
  if (error instanceof Anthropic.APIError) {
    const statusCode: number | undefined = typeof error.status === "number" ? error.status : undefined;
    const base = { provider: "anthropic", statusCode, requestId: error.requestID ?? undefined, cause: error };
    const message = `anthropic request failed (${statusCode ?? "unknown"}): ${error.message}`;
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ProviderAuthenticationError(message, base);
    if (error instanceof Anthropic.RateLimitError) return new RateLimitError(message, { ...base, retryAfterMs: parseRetryAfter(error.headers.get("retry-after")) });
    if (error instanceof Anthropic.ContentTooLargeError || (error instanceof Anthropic.BadRequestError && /prompt is too long|context window/i.test(error.message))) {
      return new ContextLimitError(message, base);
    }
    const status = statusCode ?? 0;
    return new ProviderError(message, { ...base, retryable: status === 408 || status === 409 || status >= 500 });
  }
  return new ProviderError("anthropic request failed.", { provider: "anthropic", cause: error });
}

class AnthropicProvider implements ModelProvider {
  readonly name = "anthropic";
  readonly model: string;
  readonly #options: AnthropicOptions;
  readonly #client: Anthropic;

  constructor(options: AnthropicOptions) {
    this.model = options.model;
    this.#options = options;
    if (options.client) {
      this.#client = options.client;
    } else {
      const clientOptions: ConstructorParameters<typeof Anthropic>[0] = {};
      if (options.apiKey !== undefined) clientOptions.apiKey = options.apiKey;
      if (options.baseURL !== undefined) clientOptions.baseURL = options.baseURL;
      if (options.headers !== undefined) clientOptions.defaultHeaders = { ...options.headers };
      if (options.timeoutMs !== undefined) clientOptions.timeout = options.timeoutMs;
      if (options.retry?.maxAttempts !== undefined) clientOptions.maxRetries = Math.max(0, options.retry.maxAttempts - 1);
      if (options.fetch !== undefined) clientOptions.fetch = options.fetch;
      this.#client = new Anthropic(clientOptions);
    }
  }

  capabilities(): ProviderCapabilities {
    return {
      ...DEFAULT_CAPABILITIES,
      // Sampling parameters are not part of the current Messages API.
      temperature: false,
      topP: false,
      jsonMode: false,
      jsonSchema: true,
      embeddings: false,
      ...this.#options.capabilities,
    };
  }

  #useFallback(model: string): boolean {
    return this.#options.refusalFallback !== false && FALLBACK_MODELS.test(model);
  }

  #params(request: ModelRequest, streaming: boolean): Anthropic.MessageCreateParamsNonStreaming {
    const model = request.model ?? this.model;
    const { system, messages } = toAnthropicMessages(request.messages);
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: request.maxTokens ?? this.#options.defaultMaxTokens ?? (streaming ? 64_000 : 16_000),
      messages,
    };
    if (system) params.system = system;
    if (this.#options.promptCaching !== false) params.cache_control = { type: "ephemeral" };
    if (request.stop && request.stop.length > 0) params.stop_sequences = [...request.stop];
    if (request.tools && request.tools.length > 0) {
      params.tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters as Anthropic.Tool.InputSchema }));
      // Forced tool choice is rejected by current models; "required" degrades to "auto".
      if (request.toolChoice === "none") params.tool_choice = { type: "none" };
    }
    const outputConfig: Anthropic.OutputConfig = {};
    if (this.#options.effort) outputConfig.effort = this.#options.effort;
    if (request.responseFormat?.type === "json" && request.responseFormat.schema) {
      outputConfig.format = { type: "json_schema", schema: { ...request.responseFormat.schema } };
    }
    if (Object.keys(outputConfig).length > 0) params.output_config = outputConfig;
    return { ...params, ...(request.providerOptions as Partial<Anthropic.MessageCreateParamsNonStreaming> | undefined) };
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const params = this.#params(request, false);
    try {
      const message: AnyAnthropicMessage = this.#useFallback(params.model)
        ? await this.#client.beta.messages.create({ ...(params as Anthropic.Beta.MessageCreateParamsNonStreaming), betas: [FALLBACK_BETA], fallbacks: "default" }, { signal: request.signal })
        : await this.#client.messages.create(params, { signal: request.signal });
      return fromMessage(message, params.model);
    } catch (error) {
      throw mapError(error, request.signal, this.#options.timeoutMs);
    }
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelStreamEvent> {
    const params = this.#params(request, true);
    let final: AnyAnthropicMessage;
    try {
      const stream = this.#useFallback(params.model)
        ? this.#client.beta.messages.stream({ ...(params as Anthropic.Beta.MessageCreateParamsNonStreaming), betas: [FALLBACK_BETA], fallbacks: "default" }, { signal: request.signal })
        : this.#client.messages.stream(params, { signal: request.signal });
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text-delta", delta: event.delta.text };
        }
      }
      final = await stream.finalMessage();
    } catch (error) {
      throw mapError(error, request.signal, this.#options.timeoutMs);
    }
    const response = fromMessage(final, params.model);
    for (const toolCall of response.toolCalls) yield { type: "tool-call", toolCall };
    yield { type: "finish", response };
  }
}

/** Anthropic Claude through the official `@anthropic-ai/sdk` (an optional peer dependency). */
export function anthropic(options: AnthropicOptions): ModelProvider {
  return new AnthropicProvider(options);
}
