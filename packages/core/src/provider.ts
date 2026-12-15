import type { Message, TokenUsage, ToolCall } from "./messages.js";

/** A JSON Schema object (draft 2020-12 or draft-07 subset understood by model providers). */
export type JsonSchema = { readonly [key: string]: unknown };

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
}

export type ToolChoice = "auto" | "none" | "required" | { readonly name: string };

export type ResponseFormat =
  | { readonly type: "text" }
  | {
      readonly type: "json";
      /** When present and supported, the provider constrains output to this schema. */
      readonly schema?: JsonSchema | undefined;
      readonly name?: string | undefined;
    };

export interface ModelRequest {
  readonly messages: readonly Message[];
  /** Overrides the provider's default model for this request. */
  readonly model?: string | undefined;
  readonly tools?: readonly ToolDefinition[] | undefined;
  readonly toolChoice?: ToolChoice | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly topP?: number | undefined;
  readonly stop?: readonly string[] | undefined;
  readonly responseFormat?: ResponseFormat | undefined;
  /** Passed through to the provider's request body unchanged. */
  readonly providerOptions?: Readonly<Record<string, unknown>> | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type FinishReason = "stop" | "length" | "tool_calls" | "content_filter" | "error" | "other";

export interface ModelResponse {
  readonly content: string;
  readonly toolCalls: readonly ToolCall[];
  readonly finishReason: FinishReason;
  readonly usage?: TokenUsage | undefined;
  readonly model: string;
  /** Provider-assigned response id, when available. */
  readonly id?: string | undefined;
  /** Copied onto the assistant message for replay within the same run. See AssistantMessage. */
  readonly providerMetadata?: Readonly<Record<string, unknown>> | undefined;
}

export type ModelStreamEvent =
  | { readonly type: "text-delta"; readonly delta: string }
  /** Emitted once per tool call, when its arguments are complete. */
  | { readonly type: "tool-call"; readonly toolCall: ToolCall }
  /** Always the last event; carries the aggregated response. */
  | { readonly type: "finish"; readonly response: ModelResponse };

export interface ProviderCapabilities {
  readonly streaming: boolean;
  readonly tools: boolean;
  readonly parallelToolCalls: boolean;
  /** Provider can be asked to emit a JSON object. */
  readonly jsonMode: boolean;
  /** Provider can constrain output to a JSON Schema. */
  readonly jsonSchema: boolean;
  readonly temperature: boolean;
  readonly topP: boolean;
  readonly stop: boolean;
  readonly systemMessages: boolean;
  readonly embeddings: boolean;
  /** Context window in tokens, when known. */
  readonly maxContextTokens?: number | undefined;
}

export interface EmbedRequest {
  readonly input: readonly string[];
  readonly model?: string | undefined;
  readonly dimensions?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface EmbedResponse {
  readonly embeddings: number[][];
  readonly model: string;
  readonly usage?: { readonly inputTokens: number } | undefined;
}

/**
 * The contract every model adapter implements. Adapters translate between this
 * provider-neutral shape and the vendor API; nothing outside an adapter knows vendor formats.
 */
export interface ModelProvider {
  /** Stable adapter id, e.g. "openai". Used in logs, errors and telemetry. */
  readonly name: string;
  /** Default model id. */
  readonly model: string;
  capabilities(model?: string): ProviderCapabilities;
  generate(request: ModelRequest): Promise<ModelResponse>;
  stream(request: ModelRequest): AsyncIterable<ModelStreamEvent>;
  embed?(request: EmbedRequest): Promise<EmbedResponse>;
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = Object.freeze({
  streaming: true,
  tools: true,
  parallelToolCalls: true,
  jsonMode: false,
  jsonSchema: false,
  temperature: true,
  topP: true,
  stop: true,
  systemMessages: true,
  embeddings: false,
});

export function isModelProvider(value: unknown): value is ModelProvider {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Record<keyof ModelProvider, unknown>>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.generate === "function" &&
    typeof candidate.stream === "function" &&
    typeof candidate.capabilities === "function"
  );
}
