import {
  abortReason,
  createId,
  DEFAULT_CAPABILITIES,
  ProviderError,
  readSSE,
  type EmbedRequest,
  type EmbedResponse,
  type FinishReason,
  type JsonSchema,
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

export interface GeminiOptions extends ProviderBaseOptions {
  /** Default embedding model for `embed()`, e.g. "gemini-embedding-001". */
  readonly embeddingModel?: string | undefined;
  readonly capabilities?: Partial<ProviderCapabilities> | undefined;
  /** Gemini safety settings, passed through unchanged. */
  readonly safetySettings?: readonly Record<string, unknown>[] | undefined;
}

/** Wire types of the Gemini generateContent API (the subset this adapter uses). */
interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { name: string; args?: Record<string, unknown>; id?: string };
  functionResponse?: { name: string; response: Record<string, unknown>; id?: string };
}

interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
  responseId?: string;
  promptFeedback?: { blockReason?: string };
}

const KEPT_SCHEMA_KEYS = new Set([
  "type", "format", "description", "nullable", "enum", "properties", "required", "items", "minItems", "maxItems",
  "minimum", "maximum", "minLength", "maxLength", "pattern", "anyOf", "propertyOrdering", "title",
]);

/**
 * Gemini function declarations accept an OpenAPI 3.0 schema subset. This keeps supported
 * keywords and rewrites `type: [T, "null"]` and `const` into their OpenAPI forms.
 */
export function toGeminiSchema(schema: unknown): JsonSchema {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return {};
  const input = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!KEPT_SCHEMA_KEYS.has(key)) continue;
    if (key === "type" && Array.isArray(value)) {
      const types = value.filter((entry) => entry !== "null");
      if (types.length !== value.length) out["nullable"] = true;
      out["type"] = types[0] ?? "string";
    } else if (key === "properties" && typeof value === "object" && value !== null) {
      out["properties"] = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, toGeminiSchema(child)]));
    } else if (key === "items") {
      out["items"] = toGeminiSchema(value);
    } else if (key === "anyOf" && Array.isArray(value)) {
      out["anyOf"] = value.map((child) => toGeminiSchema(child));
    } else {
      out[key] = value;
    }
  }
  if (input["const"] !== undefined && out["enum"] === undefined) out["enum"] = [input["const"]];
  return out;
}

function mapFinish(reason: string | undefined, hasToolCalls: boolean): FinishReason {
  if (hasToolCalls) return "tool_calls";
  switch (reason) {
    case undefined:
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
      return "content_filter";
    default:
      return "other";
  }
}

function mapUsage(usage: GeminiResponse["usageMetadata"]): TokenUsage | undefined {
  if (!usage) return undefined;
  const input = usage.promptTokenCount ?? 0;
  const output = (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0);
  return { inputTokens: input, outputTokens: output, totalTokens: usage.totalTokenCount ?? input + output };
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function toGeminiContents(messages: readonly Message[]): { system: string | undefined; contents: GeminiContent[] } {
  const systemParts: string[] = [];
  const contents: GeminiContent[] = [];
  const push = (role: GeminiContent["role"], part: GeminiPart): void => {
    const last = contents.at(-1);
    if (last && last.role === role) last.parts.push(part);
    else contents.push({ role, parts: [part] });
  };
  for (const message of messages) {
    switch (message.role) {
      case "system":
        systemParts.push(message.content);
        break;
      case "user":
        push("user", { text: message.content });
        break;
      case "assistant":
        if (message.content !== "") push("model", { text: message.content });
        for (const call of message.toolCalls ?? []) {
          const signature = call.providerMetadata?.["thoughtSignature"];
          push("model", {
            functionCall: { name: call.name, args: parseArgs(call.arguments), id: call.id },
            ...(typeof signature === "string" ? { thoughtSignature: signature } : {}),
          });
        }
        break;
      case "tool":
        push("user", {
          functionResponse: {
            name: message.toolName,
            id: message.toolCallId,
            response: message.isError ? { error: message.content } : { result: message.content },
          },
        });
        break;
    }
  }
  return { system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined, contents };
}

class GeminiProvider implements ModelProvider {
  readonly name = "gemini";
  readonly model: string;
  readonly #options: GeminiOptions;
  readonly #http: HttpContext;
  readonly #baseURL: string;
  readonly #apiKey: string;

  constructor(options: GeminiOptions) {
    this.model = options.model;
    this.#options = options;
    this.#apiKey = requireApiKey("gemini", options.apiKey);
    this.#baseURL = options.baseURL ?? "https://generativelanguage.googleapis.com/v1beta";
    this.#http = {
      provider: "gemini",
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      timeoutMs: options.timeoutMs ?? 60_000,
      retry: options.retry,
      isContextLimit: (status, message) => status === 400 && /exceeds the maximum number of tokens|input token count/i.test(message),
    };
  }

  capabilities(): ProviderCapabilities {
    return { ...DEFAULT_CAPABILITIES, jsonMode: true, jsonSchema: true, embeddings: true, ...this.#options.capabilities };
  }

  #headers(): Record<string, string> {
    // The key travels in a header, never in the URL, so it cannot leak through access logs.
    return { ...this.#options.headers, "x-goog-api-key": this.#apiKey };
  }

  #modelPath(model: string): string {
    return `models/${encodeURIComponent(model.replace(/^models\//, ""))}`;
  }

  #body(request: ModelRequest): Record<string, unknown> {
    const { system, contents } = toGeminiContents(request.messages);
    const body: Record<string, unknown> = { contents };
    if (system) body["systemInstruction"] = { parts: [{ text: system }] };
    if (request.tools && request.tools.length > 0) {
      body["tools"] = [{ functionDeclarations: request.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: toGeminiSchema(tool.parameters) })) }];
      if (request.toolChoice) {
        const choice = request.toolChoice;
        body["toolConfig"] = {
          functionCallingConfig:
            typeof choice === "string"
              ? { mode: choice === "required" ? "ANY" : choice === "none" ? "NONE" : "AUTO" }
              : { mode: "ANY", allowedFunctionNames: [choice.name] },
        };
      }
    }
    const generationConfig: Record<string, unknown> = {};
    if (request.temperature !== undefined) generationConfig["temperature"] = request.temperature;
    if (request.topP !== undefined) generationConfig["topP"] = request.topP;
    if (request.maxTokens !== undefined) generationConfig["maxOutputTokens"] = request.maxTokens;
    if (request.stop && request.stop.length > 0) generationConfig["stopSequences"] = request.stop;
    if (request.responseFormat?.type === "json") {
      generationConfig["responseMimeType"] = "application/json";
      if (request.responseFormat.schema) generationConfig["responseJsonSchema"] = request.responseFormat.schema;
    }
    if (Object.keys(generationConfig).length > 0) body["generationConfig"] = generationConfig;
    if (this.#options.safetySettings) body["safetySettings"] = this.#options.safetySettings;
    return { ...body, ...request.providerOptions };
  }

  #parse(response: GeminiResponse, model: string): ModelResponse {
    const candidate = response.candidates?.[0];
    if (!candidate && response.promptFeedback?.blockReason) {
      return { content: "", toolCalls: [], finishReason: "content_filter", usage: mapUsage(response.usageMetadata), model, id: response.responseId };
    }
    let content = "";
    const toolCalls: ToolCall[] = [];
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought === true) continue;
      if (part.text) content += part.text;
      if (part.functionCall) toolCalls.push(toToolCall(part));
    }
    return {
      content,
      toolCalls,
      finishReason: mapFinish(candidate?.finishReason, toolCalls.length > 0),
      usage: mapUsage(response.usageMetadata),
      model: response.modelVersion ?? model,
      id: response.responseId,
    };
  }

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const model = request.model ?? this.model;
    const response = await postJSON<GeminiResponse>(this.#http, joinURL(this.#baseURL, `${this.#modelPath(model)}:generateContent`), this.#body(request), this.#headers(), request.signal);
    return this.#parse(response, model);
  }

  async *stream(request: ModelRequest): AsyncGenerator<ModelStreamEvent> {
    const model = request.model ?? this.model;
    const { response, clear } = await send(this.#http, joinURL(this.#baseURL, `${this.#modelPath(model)}:streamGenerateContent?alt=sse`), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...this.#headers() },
      body: JSON.stringify(this.#body(request)),
      signal: request.signal,
    });
    clear();
    if (!response.body) throw new ProviderError("gemini returned an empty stream.", { provider: "gemini", retryable: true });
    let content = "";
    const toolCalls: ToolCall[] = [];
    let finish: string | undefined;
    let usage: TokenUsage | undefined;
    let modelVersion = model;
    let id: string | undefined;
    let blocked = false;
    try {
      for await (const message of readSSE(response.body, request.signal)) {
        const chunk = safeJSON(message.data) as GeminiResponse | undefined;
        if (!chunk) continue;
        const failure = streamError("gemini", chunk);
        if (failure) throw failure;
        if (chunk.usageMetadata) usage = mapUsage(chunk.usageMetadata);
        if (chunk.modelVersion) modelVersion = chunk.modelVersion;
        if (chunk.responseId) id = chunk.responseId;
        if (chunk.promptFeedback?.blockReason) blocked = true;
        const candidate = chunk.candidates?.[0];
        if (candidate?.finishReason) finish = candidate.finishReason;
        for (const part of candidate?.content?.parts ?? []) {
          if (part.thought === true) continue;
          if (part.text) {
            content += part.text;
            yield { type: "text-delta", delta: part.text };
          }
          if (part.functionCall) {
            const toolCall = toToolCall(part);
            toolCalls.push(toolCall);
            yield { type: "tool-call", toolCall };
          }
        }
      }
    } catch (error) {
      if (request.signal?.aborted === true) throw abortReason(request.signal);
      throw error;
    }
    yield {
      type: "finish",
      response: { content, toolCalls, finishReason: blocked ? "content_filter" : mapFinish(finish, toolCalls.length > 0), usage, model: modelVersion, id },
    };
  }

  async embed(request: EmbedRequest): Promise<EmbedResponse> {
    const model = request.model ?? this.#options.embeddingModel ?? "gemini-embedding-001";
    const path = this.#modelPath(model);
    const result = await postJSON<{ embeddings?: { values: number[] }[] }>(
      this.#http,
      joinURL(this.#baseURL, `${path}:batchEmbedContents`),
      {
        requests: request.input.map((text) => ({
          model: path,
          content: { parts: [{ text }] },
          ...(request.dimensions !== undefined ? { outputDimensionality: request.dimensions } : {}),
        })),
      },
      this.#headers(),
      request.signal,
    );
    const embeddings = (result.embeddings ?? []).map((entry) => entry.values);
    if (embeddings.length !== request.input.length) {
      throw new ProviderError(`gemini returned ${embeddings.length} embeddings for ${request.input.length} inputs.`, { provider: "gemini" });
    }
    return { embeddings, model };
  }
}

function toToolCall(part: GeminiPart): ToolCall {
  const call = part.functionCall as NonNullable<GeminiPart["functionCall"]>;
  return {
    id: call.id ?? createId("call"),
    name: call.name,
    arguments: JSON.stringify(call.args ?? {}),
    // Thinking models require the signature back with the call on the next request.
    ...(part.thoughtSignature ? { providerMetadata: { thoughtSignature: part.thoughtSignature } } : {}),
  };
}

/** Google Gemini through the Generative Language API. */
export function gemini(options: GeminiOptions): ModelProvider {
  return new GeminiProvider(options);
}

export type { FetchLike, ProviderBaseOptions } from "../shared/http.js";
