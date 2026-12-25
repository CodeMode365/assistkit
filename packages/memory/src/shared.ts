import { AssistantConfigurationError, createId, isAssistantError, MemoryStorageError, ValidationError } from "@assistkit/server";
import type { ConversationRecord, ConversationSummary, MemoryFact, NewMessage, PendingRun, Scope, StoredMessage, StoredRole } from "@assistkit/server";

/** Fields of a message kept in one JSON column, next to the indexed columns. */
export interface MessageExtras {
  toolCalls?: StoredMessage["toolCalls"];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  usage?: StoredMessage["usage"];
  metadata?: StoredMessage["metadata"];
}

/** A message ready for insertion: `seq` is assigned by the store. */
export interface PreparedMessage {
  readonly id: string;
  readonly role: StoredRole;
  readonly content: string;
  readonly createdAt: string;
  readonly extras: MessageExtras | undefined;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ROLES: ReadonlySet<string> = new Set(["user", "assistant", "tool"]);

/**
 * Rejects ids that are not short strings. Stores are also used directly, so this stops
 * non-string values (for example query objects) from reaching a database filter.
 */
export function assertId(value: unknown, field = "id"): asserts value is string {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new ValidationError(`Invalid ${field}: use 1-128 characters from A-Z a-z 0-9 _ -`, { issues: [{ path: field, message: "Invalid id" }] });
  }
}

export function assertScope(scope: unknown): asserts scope is Scope {
  const candidate = (typeof scope === "object" && scope !== null ? scope : {}) as Partial<Record<keyof Scope, unknown>>;
  if (typeof candidate.tenantId !== "string" || typeof candidate.userId !== "string" || candidate.tenantId === "" || candidate.userId === "") {
    throw new ValidationError("Invalid scope.", { issues: [{ path: "scope", message: "tenantId and userId are required strings" }] });
  }
}

export function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  throw new MemoryStorageError("The store returned an invalid timestamp.");
}

export function prepareMessages(messages: readonly NewMessage[], now: string): PreparedMessage[] {
  return messages.map((message) => {
    if (!ROLES.has(message.role)) throw new ValidationError("Invalid message role: use user, assistant or tool.");
    if (typeof message.content !== "string") throw new ValidationError("Message content must be a string.");
    const id = message.id ?? createId("msg");
    assertId(id, "message.id");
    const extras: MessageExtras = {};
    if (message.toolCalls !== undefined && message.toolCalls.length > 0) extras.toolCalls = message.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments }));
    if (message.toolCallId !== undefined) extras.toolCallId = message.toolCallId;
    if (message.toolName !== undefined) extras.toolName = message.toolName;
    if (message.isError === true) extras.isError = true;
    if (message.usage !== undefined) extras.usage = message.usage;
    if (message.metadata !== undefined) extras.metadata = message.metadata;
    return {
      id,
      role: message.role,
      content: message.content,
      createdAt: message.createdAt !== undefined ? toIso(message.createdAt) : now,
      extras: Object.keys(extras).length > 0 ? extras : undefined,
    };
  });
}

/** The extras column with `metadata` replaced (or removed), leaving the other fields as they were. */
export function withMetadata(extras: unknown, metadata: StoredMessage["metadata"]): string | null {
  const { metadata: _previous, ...rest } = (parseJson(extras) ?? {}) as MessageExtras;
  const next: MessageExtras = { ...rest, ...(metadata !== undefined ? { metadata } : {}) };
  return Object.keys(next).length > 0 ? JSON.stringify(next) : null;
}

export function buildMessage(row: { seq: number; id: string; role: string; content: string; createdAt: unknown; extras: unknown }): StoredMessage {
  const extras = (parseJson(row.extras) ?? {}) as MessageExtras;
  return {
    id: row.id,
    seq: row.seq,
    role: row.role as StoredRole,
    content: row.content,
    createdAt: toIso(row.createdAt),
    ...(extras.toolCalls !== undefined ? { toolCalls: extras.toolCalls } : {}),
    ...(extras.toolCallId !== undefined ? { toolCallId: extras.toolCallId } : {}),
    ...(extras.toolName !== undefined ? { toolName: extras.toolName } : {}),
    ...(extras.isError === true ? { isError: true } : {}),
    ...(extras.usage !== undefined ? { usage: extras.usage } : {}),
    ...(extras.metadata !== undefined ? { metadata: extras.metadata } : {}),
  };
}

export interface ConversationRow {
  readonly id: string;
  readonly title: unknown;
  readonly metadata: unknown;
  readonly summary: unknown;
  readonly pending: unknown;
  readonly lastSeq: unknown;
  readonly createdAt: unknown;
  readonly updatedAt: unknown;
}

export function buildConversation(scope: Scope, row: ConversationRow): ConversationRecord {
  const metadata = parseJson(row.metadata) as Record<string, unknown> | undefined;
  const summary = parseJson(row.summary) as ConversationSummary | undefined;
  const pending = parseJson(row.pending) as PendingRun | undefined;
  return {
    id: row.id,
    tenantId: scope.tenantId,
    userId: scope.userId,
    ...(typeof row.title === "string" ? { title: row.title } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(pending !== undefined ? { pending } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
    lastSeq: Number(row.lastSeq),
  };
}

export function buildFact(row: { id: string; content: string; metadata: unknown; createdAt: unknown }): MemoryFact {
  const metadata = parseJson(row.metadata) as Record<string, unknown> | undefined;
  return { id: row.id, content: row.content, createdAt: toIso(row.createdAt), ...(metadata !== undefined ? { metadata } : {}) };
}

/** Accepts JSON text (SQLite, Redis, Mongo) or already-parsed values (PostgreSQL jsonb). */
export function parseJson(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch (error) {
    throw new MemoryStorageError("The store returned invalid JSON.", { cause: error });
  }
}

export function toJson(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}

/** Keyset cursor over (updatedAt, id), stable while conversations change. */
export interface ListCursor {
  readonly updatedAt: string;
  readonly id: string;
}

export function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify([cursor.updatedAt, cursor.id]), "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): ListCursor | undefined {
  if (cursor === undefined || cursor === "") return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "string") return { updatedAt: toIso(value[0]), id: value[1] };
  } catch {
    // Fall through: an unreadable cursor is a client error.
  }
  throw new ValidationError("Invalid cursor.", { issues: [{ path: "cursor", message: "Invalid cursor" }] });
}

export function clampLimit(limit: number, max = 100): number {
  if (!Number.isFinite(limit)) return max;
  return Math.min(Math.max(Math.trunc(limit), 1), max);
}

/** Maps a driver error to MEMORY_STORAGE_ERROR (the driver error stays in `cause`, never in the message). */
export function storageError(operation: string, error: unknown): Error {
  if (isAssistantError(error)) return error;
  return new MemoryStorageError(`Storage operation "${operation}" failed.`, { cause: error });
}

/** Wraps unexpected driver errors so callers see MEMORY_STORAGE_ERROR, never driver internals. */
export async function guard<T>(operation: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw storageError(operation, error);
  }
}

/** SQL identifiers come from configuration, never from requests; still, only plain names are allowed. */
export function sqlIdentifier(value: string, field: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(value)) {
    throw new AssistantConfigurationError(`${field} must be a plain identifier (letters, digits, underscore; at most 41 characters).`);
  }
  return value;
}

export const DEFAULT_MAX_FACTS = 200;
