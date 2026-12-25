import type { TokenUsage, ToolCall } from "@assistkit/core";
import type { Scope } from "../scope.js";

export type StoredRole = "user" | "assistant" | "tool";

/** A message as persisted. `seq` increases by one per message within a conversation. */
export interface StoredMessage {
  readonly id: string;
  readonly seq: number;
  readonly role: StoredRole;
  readonly content: string;
  readonly createdAt: string;
  readonly toolCalls?: readonly ToolCall[] | undefined;
  readonly toolCallId?: string | undefined;
  readonly toolName?: string | undefined;
  readonly isError?: boolean | undefined;
  readonly usage?: TokenUsage | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

/** A message before the store assigns `seq` (and optionally `id`/`createdAt`). */
export type NewMessage = Omit<StoredMessage, "seq" | "id" | "createdAt"> & {
  readonly id?: string | undefined;
  readonly createdAt?: string | undefined;
};

/** Replaces the content and metadata of a saved message. */
export interface MessageUpdate {
  readonly seq: number;
  readonly content: string;
  /** Undefined removes the metadata. */
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface ConversationSummary {
  readonly text: string;
  /** The summary covers every message with `seq <= throughSeq`. */
  readonly throughSeq: number;
}

export interface PendingToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: string;
  readonly description: string;
}

/** A run paused for human approval, persisted so any server instance can resume it. */
export interface PendingRun {
  readonly runId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly step: number;
  readonly toolCallsUsed: number;
  readonly calls: readonly PendingToolCall[];
}

export interface ConversationRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly title?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  readonly summary?: ConversationSummary | undefined;
  readonly pending?: PendingRun | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastSeq: number;
}

export interface CreateConversationInput {
  readonly id?: string | undefined;
  readonly title?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

export interface UpdateConversationPatch {
  readonly title?: string | undefined;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
  /** `null` clears the summary. */
  readonly summary?: ConversationSummary | null | undefined;
  /** `null` clears the pending run. */
  readonly pending?: PendingRun | null | undefined;
}

export interface ListOptions {
  readonly limit: number;
  /** Opaque cursor from a previous page. */
  readonly cursor?: string | undefined;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor?: string | undefined;
}

export interface GetMessagesOptions {
  /** Return at most this many messages: the most recent ones, in ascending order. */
  readonly limit?: number | undefined;
  /** Only messages with `seq > afterSeq`. */
  readonly afterSeq?: number | undefined;
}

/**
 * Conversation persistence. Every method is scoped: implementations must include both
 * `scope.tenantId` and `scope.userId` in every lookup, so an id from another scope is
 * indistinguishable from an id that does not exist. Run `conversationStoreContract` from
 * `@assistkit/server/testing` against any implementation.
 */
export interface ConversationStore {
  /** Prepares storage (for example creates tables). Called by `assistant.initialize()`. */
  initialize?(): Promise<void>;
  /** Releases resources the store owns. Called by `assistant.shutdown()`. */
  close?(): Promise<void>;
  createConversation(scope: Scope, input?: CreateConversationInput): Promise<ConversationRecord>;
  getConversation(scope: Scope, id: string): Promise<ConversationRecord | null>;
  /** Most recently updated first. */
  listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>>;
  updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null>;
  deleteConversation(scope: Scope, id: string): Promise<boolean>;
  /** Appends atomically and assigns consecutive `seq` values. Throws NotFoundError for unknown conversations. */
  appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]>;
  getMessages(scope: Scope, id: string, options?: GetMessagesOptions): Promise<StoredMessage[]>;
  /**
   * Replaces saved messages, found by `seq`, and leaves everything else about them and the conversation
   * unchanged. Ignores messages that do not exist. Optional: without it, passages of a deleted document stay in
   * the history of the conversation until that is deleted.
   */
  updateMessages?(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void>;
  /** Removes all messages and the summary; keeps the conversation. */
  clearMessages(scope: Scope, id: string): Promise<void>;
}

export interface MemoryFact {
  readonly id: string;
  readonly content: string;
  readonly createdAt: string;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

/** Long-term, per-user memory ("facts"). Scoped exactly like ConversationStore. */
export interface MemoryStore {
  initialize?(): Promise<void>;
  close?(): Promise<void>;
  addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact>;
  /** Most recent first. */
  listFacts(scope: Scope, options?: { readonly limit?: number | undefined }): Promise<MemoryFact[]>;
  deleteFact(scope: Scope, id: string): Promise<boolean>;
  clearFacts(scope: Scope): Promise<void>;
}

export interface SemanticMemoryHit {
  readonly content: string;
  readonly score: number;
  readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

/** Embedding-based recall over a user's past content. Implemented in `@assistkit/knowledge`. */
export interface SemanticMemory {
  remember(scope: Scope, items: readonly { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }[], signal?: AbortSignal): Promise<void>;
  recall(scope: Scope, query: string, options?: { readonly topK?: number | undefined; readonly signal?: AbortSignal | undefined }): Promise<SemanticMemoryHit[]>;
  forget?(scope: Scope): Promise<void>;
}

export function isConversationStore(value: unknown): value is ConversationStore {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["createConversation", "getConversation", "appendMessages", "getMessages"].every((key) => typeof candidate[key] === "function");
}

export function isMemoryStore(value: unknown): value is MemoryStore {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["addFact", "listFacts", "deleteFact", "clearFacts"].every((key) => typeof candidate[key] === "function");
}
