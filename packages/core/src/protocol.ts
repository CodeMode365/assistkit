/**
 * Wire protocol between `@assistkit/server/http` and browser clients. Everything here is
 * JSON-serialisable and contains no secrets by construction.
 */
import type { ErrorCode } from "./errors.js";
import type { FinishReason } from "./provider.js";
import type { TokenUsage } from "./messages.js";

export const PROTOCOL_VERSION = 1;

/** Request header that carries an anonymous session token issued by `POST /sessions`. */
export const SESSION_HEADER = "x-assistkit-session";

/** Request header with the URI-encoded name of a file sent to `POST /conversations/:id/documents`. */
export const FILENAME_HEADER = "x-assistkit-filename";

export type ThemeMode = "light" | "dark" | "auto";
export type WidgetPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export interface UiColors {
  readonly primary?: string | undefined;
  readonly primaryText?: string | undefined;
  readonly background?: string | undefined;
  readonly surface?: string | undefined;
  readonly text?: string | undefined;
  readonly mutedText?: string | undefined;
  readonly border?: string | undefined;
  readonly userBubble?: string | undefined;
  readonly userBubbleText?: string | undefined;
  readonly assistantBubble?: string | undefined;
  readonly assistantBubbleText?: string | undefined;
}

/** Presentation settings. Served to browsers through `/config`, so it must never hold secrets. */
export interface UiConfig {
  readonly title?: string | undefined;
  readonly subtitle?: string | undefined;
  readonly theme?: ThemeMode | undefined;
  readonly colors?: UiColors | undefined;
  readonly darkColors?: UiColors | undefined;
  readonly fontFamily?: string | undefined;
  readonly fontSize?: string | undefined;
  readonly radius?: string | undefined;
  readonly position?: WidgetPosition | undefined;
  readonly width?: string | undefined;
  readonly height?: string | undefined;
  readonly avatarUrl?: string | undefined;
  readonly userAvatarUrl?: string | undefined;
  readonly brandName?: string | undefined;
  readonly logoUrl?: string | undefined;
  readonly welcomeMessage?: string | undefined;
  readonly suggestedQuestions?: readonly string[] | undefined;
  readonly inputPlaceholder?: string | undefined;
  readonly launcherLabel?: string | undefined;
  readonly showTimestamps?: boolean | undefined;
}

/** What the server accepts from the attach button. */
export interface UploadFeature {
  readonly maxFileBytes: number;
  /** Documents per conversation. */
  readonly maxDocuments: number;
  /** File extensions with a leading dot, e.g. ".pdf". */
  readonly accept: readonly string[];
}

export interface PublicAssistantConfig {
  readonly protocolVersion: number;
  readonly name: string;
  readonly description?: string | undefined;
  readonly streaming: boolean;
  readonly ui: UiConfig;
  readonly features: {
    readonly conversations: boolean;
    readonly anonymousSessions: boolean;
    readonly approvals: boolean;
    /** Present when users may attach documents to a conversation. */
    readonly uploads?: UploadFeature | undefined;
  };
}

export interface ChatRequestBody {
  readonly message: string;
  readonly conversationId?: string | undefined;
  /** Untrusted hints (current page, product id, ...). Validated server-side against a developer schema. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

/** A passage an answer cites. The answer's text refers to it as `[number]`. */
export interface SourceDTO {
  readonly number: number;
  readonly documentId: string;
  readonly title: string;
  /** Where in the document, e.g. "Page 3" or a heading. */
  readonly location?: string | undefined;
  readonly snippet: string;
  /** Link to the original, when the developer configured one. */
  readonly url?: string | undefined;
}

/** A document the user attached to a conversation. */
export interface DocumentDTO {
  readonly id: string;
  readonly name: string;
  readonly format: string;
  readonly bytes: number;
  readonly createdAt: string;
}

export interface DocumentListDTO {
  readonly documents: readonly DocumentDTO[];
}

export type WireMessageRole = "user" | "assistant";

export interface MessageDTO {
  readonly id: string;
  readonly role: WireMessageRole;
  readonly content: string;
  readonly createdAt: string;
  /** Passages cited by an assistant message. */
  readonly sources?: readonly SourceDTO[] | undefined;
}

export interface ConversationDTO {
  readonly id: string;
  readonly title?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ConversationWithMessagesDTO extends ConversationDTO {
  readonly messages: readonly MessageDTO[];
  /** Tool calls still waiting for the user's decision, so a reloaded page can show them again. */
  readonly pendingApprovals?: readonly ApprovalRequestDTO[] | undefined;
  /** The user's attached documents. Present when uploads are enabled. */
  readonly documents?: readonly DocumentDTO[] | undefined;
}

export interface ConversationListDTO {
  readonly conversations: readonly ConversationDTO[];
  readonly nextCursor?: string | undefined;
}

export interface ApprovalRequestDTO {
  readonly toolCallId: string;
  readonly toolName: string;
  /** Human-readable summary chosen by the tool author; raw arguments are not sent by default. */
  readonly description: string;
  readonly arguments?: Readonly<Record<string, unknown>> | undefined;
}

export interface ApprovalDecisionBody {
  readonly decisions: readonly { readonly toolCallId: string; readonly approved: boolean; readonly reason?: string | undefined }[];
  /** Untrusted hints, as in ChatRequestBody. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

export type RunStatus = "completed" | "awaiting_approval";

export interface ChatResponseBody {
  readonly runId: string;
  readonly conversationId?: string | undefined;
  readonly status: RunStatus;
  readonly message: MessageDTO;
  readonly finishReason: FinishReason | "budget_exceeded";
  readonly usage?: TokenUsage | undefined;
  readonly pendingApprovals?: readonly ApprovalRequestDTO[] | undefined;
}

export interface SessionResponseBody {
  readonly token: string;
  readonly expiresAt: string;
}

export interface HealthResponseBody {
  readonly status: "ok" | "starting" | "shutting_down";
  readonly ready: boolean;
}

export interface ErrorBody {
  readonly error: { readonly code: ErrorCode; readonly message: string };
}

export type ToolStatus = "success" | "error" | "denied";

/** Events of `POST /chat/stream`. The SSE `event:` field equals `type`. */
export type StreamEvent =
  | { readonly type: "run.started"; readonly runId: string; readonly conversationId?: string | undefined }
  | { readonly type: "text.delta"; readonly delta: string }
  | { readonly type: "tool.started"; readonly toolCallId: string; readonly toolName: string }
  | {
      readonly type: "tool.completed";
      readonly toolCallId: string;
      readonly toolName: string;
      readonly status: ToolStatus;
      readonly durationMs: number;
    }
  | { readonly type: "approval.required"; readonly approvals: readonly ApprovalRequestDTO[] }
  | { readonly type: "run.completed"; readonly result: ChatResponseBody }
  | { readonly type: "error"; readonly error: { readonly code: ErrorCode; readonly message: string } };

export type StreamEventType = StreamEvent["type"];

const STREAM_EVENT_TYPES: ReadonlySet<string> = new Set<StreamEventType>([
  "run.started",
  "text.delta",
  "tool.started",
  "tool.completed",
  "approval.required",
  "run.completed",
  "error",
]);

/** Structural check for events received over the network. */
export function isStreamEvent(value: unknown): value is StreamEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string" &&
    STREAM_EVENT_TYPES.has((value as { type: string }).type)
  );
}
