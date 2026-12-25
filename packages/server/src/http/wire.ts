import { toSafeError } from "@assistkit/core";
import type { ApprovalRequestDTO, ChatResponseBody, ConversationDTO, DocumentDTO, MessageDTO, StreamEvent } from "@assistkit/core";
import type { AssistantEvent } from "../events.js";
import type { RunResult } from "../engine/types.js";
import { sourcesFromMetadata } from "../knowledge/citations.js";
import type { DocumentRecord } from "../knowledge/types.js";
import type { ConversationRecord, PendingToolCall, StoredMessage } from "../memory/types.js";

export interface WireOptions {
  /** Include parsed tool arguments in approval requests. Default false: only the description. */
  readonly approvalArguments: boolean;
  /** Send `tool.started` / `tool.completed` events. Default true. */
  readonly toolEvents: boolean;
}

function parseArguments(json: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    // Arguments the model produced may be malformed; the approval still shows the description.
    return undefined;
  }
}

export function approvalDTO(call: PendingToolCall, options: WireOptions): ApprovalRequestDTO {
  const args = options.approvalArguments ? parseArguments(call.arguments) : undefined;
  return { toolCallId: call.toolCallId, toolName: call.toolName, description: call.description, ...(args !== undefined ? { arguments: args } : {}) };
}

export function chatResponse(result: RunResult, options: WireOptions): ChatResponseBody {
  return {
    runId: result.runId,
    ...(result.conversationId !== undefined ? { conversationId: result.conversationId } : {}),
    status: result.status,
    message: { id: result.message.id, role: "assistant", content: result.message.content, createdAt: result.message.createdAt, ...(result.sources.length > 0 ? { sources: result.sources } : {}) },
    finishReason: result.finishReason,
    ...(result.usage !== undefined ? { usage: result.usage } : {}),
    ...(result.pendingApprovals.length > 0 ? { pendingApprovals: result.pendingApprovals.map((call) => approvalDTO(call, options)) } : {}),
  };
}

/** Maps a trusted server event to the browser event, dropping tool arguments and results. */
export function streamEvent(event: AssistantEvent, options: WireOptions): StreamEvent | undefined {
  switch (event.type) {
    case "run.started":
      return { type: "run.started", runId: event.runId, ...(event.conversationId !== undefined ? { conversationId: event.conversationId } : {}) };
    case "text.delta":
      return { type: "text.delta", delta: event.delta };
    case "tool.started":
      return options.toolEvents ? { type: "tool.started", toolCallId: event.toolCallId, toolName: event.toolName } : undefined;
    case "tool.completed":
      return options.toolEvents
        ? { type: "tool.completed", toolCallId: event.toolCallId, toolName: event.toolName, status: event.status, durationMs: event.durationMs }
        : undefined;
    case "approval.required":
      return { type: "approval.required", approvals: event.approvals.map((call) => approvalDTO(call, options)) };
    case "run.completed":
      return { type: "run.completed", result: chatResponse(event.result, options) };
    case "error": {
      const safe = toSafeError(event.error);
      return { type: "error", error: { code: safe.code, message: safe.message } };
    }
    case "step.started":
    case "step.completed":
      return undefined;
  }
}

export function conversationDTO(record: ConversationRecord): ConversationDTO {
  // Conversation metadata is server-side data and is not sent to browsers.
  return { id: record.id, ...(record.title !== undefined ? { title: record.title } : {}), createdAt: record.createdAt, updatedAt: record.updatedAt };
}

/** Only user and assistant text; tool traffic and empty tool-call turns stay on the server. */
export function messageDTOs(messages: readonly StoredMessage[]): MessageDTO[] {
  return messages.flatMap((message) => {
    if ((message.role !== "user" && message.role !== "assistant") || message.content === "") return [];
    const sources = message.role === "assistant" ? sourcesFromMetadata(message.metadata) : [];
    return [{ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt, ...(sources.length > 0 ? { sources } : {}) }];
  });
}

export function documentDTO(record: DocumentRecord): DocumentDTO {
  return { id: record.id, name: record.name, format: record.format, bytes: record.bytes, createdAt: record.createdAt };
}
