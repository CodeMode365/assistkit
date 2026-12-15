/**
 * Conversation message model shared by the runtime, providers and the wire protocol.
 * Content is plain text in this version; richer content parts can be added without
 * breaking these shapes because every message is discriminated by `role`.
 */

/** A tool invocation requested by the model. `arguments` is the model's raw JSON text. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
  /**
   * Adapter-owned data that must be sent back with this call on the next request of the same
   * run (for example Gemini thought signatures). Opaque to everything except the adapter.
   */
  readonly providerMetadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface SystemMessage {
  readonly role: "system";
  readonly content: string;
}

export interface UserMessage {
  readonly role: "user";
  readonly content: string;
}

export interface AssistantMessage {
  readonly role: "assistant";
  readonly content: string;
  readonly toolCalls?: readonly ToolCall[] | undefined;
  /**
   * Adapter-owned replay data (for example Anthropic thinking blocks). The runtime keeps it on
   * messages produced within the current run and never persists it, so it is replayed only
   * while the conversation prefix is unchanged.
   */
  readonly providerMetadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ToolMessage {
  readonly role: "tool";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly content: string;
  readonly isError?: boolean | undefined;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export type MessageRole = Message["role"];

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
}

export function addUsage(a: TokenUsage | undefined, b: TokenUsage | undefined): TokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}
