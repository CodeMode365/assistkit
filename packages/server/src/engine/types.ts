import type { FinishReason, SourceDTO, TokenUsage } from "@assistkit/core";
import type { z } from "zod";
import type { GenerationSettings } from "../config/types.js";
import type { PendingToolCall } from "../memory/types.js";
import type { Principal } from "../scope.js";
import type { AppContext, ToolCallRecord } from "../tools/types.js";

export interface ChatInput<T = unknown> {
  readonly message: string;
  /** Continue (or start, if new) a persisted conversation. Omit for a stateless run. */
  readonly conversationId?: string | undefined;
  /** Trusted identity. Resolve it on the server; never take it from a request body. */
  readonly principal?: Principal | undefined;
  /** Untrusted client hints, validated against `context.clientSchema`. */
  readonly clientContext?: Readonly<Record<string, unknown>> | undefined;
  /** Trusted app context supplied by server code; skips `context.resolve`. */
  readonly context?: AppContext | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Structured output: the final answer is parsed and validated as JSON against this schema. */
  readonly output?: z.ZodType<T> | undefined;
  /** Per-call generation overrides. */
  readonly generation?: GenerationSettings | undefined;
  /** Extra trusted instructions for this call only. */
  readonly instructions?: string | undefined;
  /** Stored with the user message. */
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  /** Delegation depth when an assistant calls another assistant. */
  readonly depth?: number | undefined;
}

export interface ApprovalDecisionInput {
  readonly toolCallId: string;
  readonly approved: boolean;
  readonly reason?: string | undefined;
}

export interface ResumeInput {
  readonly conversationId: string;
  readonly principal?: Principal | undefined;
  readonly decisions: readonly ApprovalDecisionInput[];
  readonly clientContext?: Readonly<Record<string, unknown>> | undefined;
  readonly context?: AppContext | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Same values as the wire protocol's RunStatus. */
export type { RunStatus } from "@assistkit/core";
import type { RunStatus } from "@assistkit/core";
export type RunFinishReason = FinishReason | "budget_exceeded";

export interface RunMessage {
  readonly id: string;
  readonly role: "assistant";
  readonly content: string;
  readonly createdAt: string;
}

export interface RunResult<T = unknown> {
  readonly runId: string;
  readonly conversationId: string | undefined;
  readonly status: RunStatus;
  /** Final answer text (empty while awaiting approval). */
  readonly content: string;
  /** Parsed structured output when `output` was given. */
  readonly output: T | undefined;
  readonly message: RunMessage;
  /** Document passages the answer cites as `[number]`. */
  readonly sources: readonly SourceDTO[];
  readonly toolCalls: readonly ToolCallRecord[];
  readonly pendingApprovals: readonly PendingToolCall[];
  readonly usage: TokenUsage | undefined;
  readonly estimatedCostUsd: number | undefined;
  readonly steps: number;
  readonly finishReason: RunFinishReason;
  readonly durationMs: number;
}
