import type { AssistantError, FinishReason, TokenUsage } from "@assistkit/core";
import { errorFields, type Logger } from "./logger.js";
import type { PendingToolCall } from "./memory/types.js";
import type { ToolCallStatus } from "./tools/types.js";
import type { RunResult } from "./engine/types.js";

/**
 * Events of `assistant.stream()`. Unlike the wire protocol, these include tool arguments and
 * results, because the consumer is trusted server code.
 */
export type AssistantEvent =
  | { readonly type: "run.started"; readonly runId: string; readonly conversationId: string | undefined }
  | { readonly type: "step.started"; readonly runId: string; readonly step: number }
  | { readonly type: "text.delta"; readonly runId: string; readonly step: number; readonly delta: string }
  | {
      readonly type: "tool.started";
      readonly runId: string;
      readonly step: number;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly arguments: unknown;
    }
  | {
      readonly type: "tool.completed";
      readonly runId: string;
      readonly step: number;
      readonly toolCallId: string;
      readonly toolName: string;
      readonly status: ToolCallStatus;
      readonly result?: unknown;
      readonly error?: { readonly code: string; readonly message: string } | undefined;
      readonly durationMs: number;
    }
  | { readonly type: "approval.required"; readonly runId: string; readonly approvals: readonly PendingToolCall[] }
  | {
      readonly type: "step.completed";
      readonly runId: string;
      readonly step: number;
      readonly finishReason: FinishReason;
      readonly usage: TokenUsage | undefined;
    }
  | { readonly type: "run.completed"; readonly runId: string; readonly result: RunResult }
  | { readonly type: "error"; readonly runId: string; readonly error: AssistantError };

/** Operational telemetry, emitted through `assistant.on()` and `observability.onEvent`. */
export type TelemetryEvent =
  | { readonly type: "run.started"; readonly runId: string; readonly conversationId: string | undefined; readonly scope: { tenantId: string; userId: string } }
  | {
      readonly type: "run.completed";
      readonly runId: string;
      readonly durationMs: number;
      readonly steps: number;
      readonly toolCalls: number;
      readonly usage: TokenUsage | undefined;
      readonly estimatedCostUsd: number | undefined;
      readonly status: string;
      readonly finishReason: string;
    }
  | { readonly type: "run.failed"; readonly runId: string; readonly durationMs: number; readonly code: string; readonly message: string }
  | { readonly type: "provider.request"; readonly runId: string; readonly provider: string; readonly model: string; readonly step: number; readonly streaming: boolean }
  | {
      readonly type: "provider.response";
      readonly runId: string;
      readonly provider: string;
      readonly model: string;
      readonly step: number;
      readonly latencyMs: number;
      readonly usage: TokenUsage | undefined;
      readonly finishReason: FinishReason;
      readonly estimatedCostUsd: number | undefined;
    }
  | { readonly type: "provider.error"; readonly runId: string; readonly provider: string; readonly model: string; readonly code: string; readonly latencyMs: number }
  | { readonly type: "tool.started"; readonly runId: string; readonly toolName: string; readonly toolCallId: string; readonly arguments?: unknown }
  | {
      readonly type: "tool.completed";
      readonly runId: string;
      readonly toolName: string;
      readonly toolCallId: string;
      readonly status: ToolCallStatus;
      readonly durationMs: number;
      readonly attempts: number;
      readonly errorCode?: string | undefined;
    }
  | { readonly type: "approval.required"; readonly runId: string; readonly toolNames: readonly string[] };

export type TelemetryEventType = TelemetryEvent["type"];
export type AssistantEventListener = (event: TelemetryEvent) => void;

/** Synchronous typed emitter. A throwing listener is logged and never breaks a run. */
export class TelemetryEmitter {
  readonly #listeners = new Map<TelemetryEventType | "*", Set<(event: TelemetryEvent) => void>>();
  constructor(private readonly logger: () => Logger) {}

  on<T extends TelemetryEventType | "*">(
    type: T,
    listener: (event: T extends "*" ? TelemetryEvent : Extract<TelemetryEvent, { type: T }>) => void,
  ): () => void {
    const set = this.#listeners.get(type) ?? new Set();
    const wrapped = listener as (event: TelemetryEvent) => void;
    set.add(wrapped);
    this.#listeners.set(type, set);
    return () => {
      set.delete(wrapped);
    };
  }

  emit(event: TelemetryEvent): void {
    for (const key of [event.type, "*"] as const) {
      const listeners = this.#listeners.get(key);
      if (!listeners) continue;
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          this.logger().error({ ...errorFields(error), eventType: event.type }, "assistant event listener threw");
        }
      }
    }
  }

  clear(): void {
    this.#listeners.clear();
  }
}
