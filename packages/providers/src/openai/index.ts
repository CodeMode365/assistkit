import {
  abortReason,
  DEFAULT_CAPABILITIES,
  ProviderError,
  readSSE,
  type EmbedRequest,
  type EmbedResponse,
  type FinishReason,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ProviderCapabilities,
  type TokenUsage,
  type ToolCall,
} from "@assistkit/core";
import { joinURL, postJSON, requireApiKey, safeJSON, send, streamError, type HttpContext, type ProviderBaseOptions } from "../shared/http.js";

export interface OpenAIChatOptions extends ProviderBaseOptions {
  /** Adapter name used in errors and telemetry. Default "openai". */
  readonly name?: string | undefined;
  /** Whether an API key is required. Default true. */
  readonly requireApiKey?: boolean | undefined;
  /** Body field for the output limit. OpenAI uses "max_completion_tokens"; most compatible servers "max_tokens". */
  readonly maxTokensField?: "max_tokens" | "max_completion_tokens" | undefined;
  /** Default embedding model for `embed()`. */
  readonly embeddingModel?: string | undefined;
  readonly organization?: string | undefined;
  readonly project?: string | undefined;
  /** Capability overrides; merged over the adapter's model table. */
  readonly capabilities?: Partial<ProviderCapabilities> | undefined;
  /** Request `usage` in the final stream chunk. Default true. */
  readonly streamUsage?: boolean | undefined;
  /** Base capabilities before model-specific rules. */
  readonly baseCapabilities?: Partial<ProviderCapabilities> | undefined;
}

/** Wire types of the Chat Completions API (the subset this adapter reads and writes). */
interface ChatToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChatToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface ChatCompletion {
  id?: string;
  model?: string;
  choices?: { message?: { content?: string | null; tool_calls?: ChatToolCall[] | null; refusal?: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
}

interface ChatChunk {
  id?: string;
  model?: string;
  choices?: {
    delta?: { content?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] | null };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
}

const REASONING_MODEL = /^(o\d|gpt-5)/i;

export function openAICapabilities(model: string, base: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  const reasoning = REASONING_MODEL.test(model);
  return {
    ...DEFAULT_CAPABILITIES,
    jsonMode: true,
    jsonSchema: true,
    embeddings: true,
    ...(reasoning ? { temperature: false, topP: false, stop: false } : {}),
    ...base,
  };
}

function mapFinish(reason: string | null | undefined): FinishReason {
  switch (reason) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "content_filter":
      return "content_filter";
    default:
      return reason ? "other" : "stop";
  }
}

function mapUsage(usage: ChatCompletion["usage"]): TokenUsage | undefined {
  if (!usage) return undefined;
  const input = usage.prompt_tokens ?? 0;
  const output = usage.completion_tokens ?? 0;
  return { inputTokens: input, outputTokens: output, totalTokens: usage.total_tokens ?? input + output };
}

export function toChatMessages(messages: readonly Message[]): ChatMessage[] {
  return messages.map((message): ChatMessage => {
    switch (message.role) {
      case "system":
      case "user":
        return { role: message.role, content: message.content };
      case "assistant":
        return message.toolCalls && message.toolCalls.length > 0
          ? {
              role: "assistant",
              content: message.content === "" ? null : message.content,
              tool_calls: message.toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
            }
          : { role: "assistant", content: message.content };
      case "tool":
        return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
    }
  });
}

class OpenAIChatProvider implements ModelProvider {
  readonly name: string;
  readonly model: string;
  readonly #options: OpenAIChatOptions;
  readonly #http: HttpContext;
  readonly #baseURL: string;

  constructor(options: OpenAIChatOptions) {
    this.name = options.name ?? "openai";
    this.model = options.model;
    this.#options = options;
    this.#baseURL = options.baseURL ?? "https://api.openai.com/v1";
    this.#http = {
      provider: this.name,
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      timeoutMs: options.timeoutMs ?? 60_000,
      retry: options.retry,
    };
    if (options.requireApiKey !== false) requireApiKey(this.name, options.apiKey);
  }

  capabilities(model = this.model): ProviderCapabilities {
    return { ...openAICapabilities(model, this.#options.baseCapabilities), ...this.#options.capabilities };
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = { ...this.#options.headers };
    if (this.#options.apiKey) headers["authorization"] = `Bearer ${this.#options.apiKey}`;
    if (this.#options.organization) headers["openai-organization"] = this.#options.organization;
    if (this.#options.project) headers["openai-project"] = this.#options.project;
    return headers;
  }

  #body(request: ModelRequest, stream: boolean): Record<string, unknown> {
    const model = request.model ?? this.model;
    const body: Record<string, unknown> = { model, messages: toChatMessages(request.messages) };
    if (request.tools && request.tools.length > 0) {
      body["tools"] = request.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
      if (request.toolChoice) {
        body["tool_choice"] = typeof request.toolChoice === "string" ? request.toolChoice : { type: "function", function: { name: request.toolChoice.name } };
      }
    }
    if (request.temperature !== undefined) body["temperature"] = request.temperature;
    if (request.topP !== undefined) body["top_p"] = request.topP;
    if (request.stop && request.stop.length > 0) body["stop"] = request.stop;
    if (request.maxTokens !== undefined) body[this.#options.maxTokensField ?? "max_completion_tokens"] = request.maxTokens;
    if (request.responseFormat?.type === "json") {
      body["response_format"] = request.responseFormat.schema
        ? { type: "json_schema", json_schema: { name: request.responseFormat.name ?? "response", schema: request.responseFormat.schema } }
        : { type: "json_object" };
    }
    if (stream) {
      body["stream"] = true;
      if (this.#options.streamUsage !== false) body["stream_options"] = { include_usage: true };
    }
    return { ...body, ...request.providerOptions };
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const completion = await postJSON<ChatCompletion>(this.#http, joinURL(this.#baseURL, "chat/completions"), this.#body(request, false), this.#headers(), request.signal);
    const choice = completion.choices?.[0];
    if (!choice) throw new ProviderError(`${this.name} returned no choices.`, { provider: this.name, retryable: true });
    const toolCalls: ToolCall[] = (choice.message?.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments }));
    const refusal = choice.message?.refusal;
    return {
      content: choice.message?.content ?? refusal ?? "",
      toolCalls,
      finishReason: refusal ? "content_filter" : mapFinish(choice.finish_reason),
      usage: mapUsage(completion.usage),
      model: completion.model ?? request.model ?? this.model,
      id: completion.id,
    };
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelStreamEvent> {
    const { response, clear } = await send(this.#http, joinURL(this.#baseURL, "chat/completions"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...this.#headers() },
      body: JSON.stringify(this.#body(request, true)),
      signal: request.signal,
    });
    // The timeout covers time to response headers; the run's own budget bounds the stream.
    clear();
    if (!response.body) throw new ProviderError(`${this.name} returned an empty stream.`, { provider: this.name, retryable: true });
    let content = "";
    let finish: string | null | undefined;
    let usage: TokenUsage | undefined;
    let model = request.model ?? this.model;
    let id: string | undefined;
    const partial = new Map<number, { id: string; name: string; arguments: string }>();
    try {
      for await (const message of readSSE(response.body, request.signal)) {
        if (message.data === "[DONE]") break;
        const chunk = safeJSON(message.data) as ChatChunk | undefined;
        if (!chunk) continue;
        const failure = streamError(this.name, chunk);
        if (failure) throw failure;
        if (chunk.model) model = chunk.model;
        if (chunk.id) id = chunk.id;
        if (chunk.usage) usage = mapUsage(chunk.usage);
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta;
        if (delta?.content) {
          content += delta.content;
          yield { type: "text-delta", delta: delta.content };
        }
        for (const fragment of delta?.tool_calls ?? []) {
          const current = partial.get(fragment.index) ?? { id: "", name: "", arguments: "" };
          if (fragment.id) current.id = fragment.id;
          if (fragment.function?.name) current.name += fragment.function.name;
          if (fragment.function?.arguments) current.arguments += fragment.function.arguments;
          partial.set(fragment.index, current);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    } catch (error) {
      if (request.signal?.aborted === true) throw abortReason(request.signal);
      throw error;
    }
    const toolCalls: ToolCall[] = [...partial.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({ id: call.id || `call_${index}`, name: call.name, arguments: call.arguments }));
    for (const toolCall of toolCalls) yield { type: "tool-call", toolCall };
    yield {
      type: "finish",
      response: { content, toolCalls, finishReason: mapFinish(finish ?? (toolCalls.length > 0 ? "tool_calls" : "stop")), usage, model, id },
    };
  }

  async embed(request: EmbedRequest): Promise<EmbedResponse> {
    const model = request.model ?? this.#options.embeddingModel;
    if (!model) throw new ProviderError(`${this.name}: set embeddingModel (or pass model) to create embeddings.`, { provider: this.name });
    const body: Record<string, unknown> = { model, input: request.input };
    if (request.dimensions !== undefined) body["dimensions"] = request.dimensions;
    const result = await postJSON<{ data?: { embedding: number[]; index: number }[]; model?: string; usage?: { prompt_tokens?: number } }>(
      this.#http,
      joinURL(this.#baseURL, "embeddings"),
      body,
      this.#headers(),
      request.signal,
    );
    const data = [...(result.data ?? [])].sort((a, b) => a.index - b.index);
    if (data.length !== request.input.length) {
      throw new ProviderError(`${this.name} returned ${data.length} embeddings for ${request.input.length} inputs.`, { provider: this.name });
    }
    return {
      embeddings: data.map((entry) => entry.embedding),
      model: result.model ?? model,
      ...(result.usage?.prompt_tokens !== undefined ? { usage: { inputTokens: result.usage.prompt_tokens } } : {}),
    };
  }
}

/** OpenAI Chat Completions adapter. Also the base for OpenRouter, Ollama and OpenAI-compatible APIs. */
export function createOpenAIChatProvider(options: OpenAIChatOptions): ModelProvider {
  return new OpenAIChatProvider(options);
}

export type OpenAIOptions = Omit<OpenAIChatOptions, "name" | "requireApiKey" | "baseCapabilities">;

export function openai(options: OpenAIOptions): ModelProvider {
  return new OpenAIChatProvider({ embeddingModel: "text-embedding-3-small", ...options, name: "openai", maxTokensField: options.maxTokensField ?? "max_completion_tokens" });
}

export type { FetchLike, ProviderBaseOptions } from "../shared/http.js";
