/**
 * Error hierarchy. Every error carries a stable `code`, an HTTP `status` for the wire layer,
 * a `retryable` flag for retry policies, and `expose`, which says whether `message` is safe to
 * show to an end user. Errors are recognised by a global brand, not `instanceof`, so checks keep
 * working when ESM and CJS copies of this package are loaded side by side.
 */

const BRAND = Symbol.for("assistkit.error");

export type ErrorCode =
  | "CONFIGURATION_ERROR"
  | "VALIDATION_ERROR"
  | "PROVIDER_ERROR"
  | "PROVIDER_AUTH_ERROR"
  | "RATE_LIMITED"
  | "CONTEXT_LIMIT"
  | "NETWORK_ERROR"
  | "TOOL_EXECUTION_ERROR"
  | "TOOL_PERMISSION_DENIED"
  | "MEMORY_STORAGE_ERROR"
  | "KNOWLEDGE_RETRIEVAL_ERROR"
  | "EXECUTION_TIMEOUT"
  | "BUDGET_EXCEEDED"
  | "ABORTED"
  | "OUTPUT_VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "OVERLOADED"
  | "SHUTTING_DOWN"
  | "INTERNAL_ERROR";

export interface AssistantErrorOptions {
  readonly code?: ErrorCode | undefined;
  readonly cause?: unknown;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  readonly retryable?: boolean | undefined;
  readonly status?: number | undefined;
  readonly expose?: boolean | undefined;
}

export class AssistantError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly expose: boolean;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(message: string, options: AssistantErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = options.code ?? "INTERNAL_ERROR";
    this.status = options.status ?? 500;
    this.retryable = options.retryable ?? false;
    this.expose = options.expose ?? false;
    this.details = Object.freeze({ ...options.details });
    Object.defineProperty(this, BRAND, { value: true });
  }

  /** Serialisable form without stack or cause, safe for structured logs. */
  toJSON(): { name: string; code: ErrorCode; message: string; details: Readonly<Record<string, unknown>> } {
    return { name: this.name, code: this.code, message: this.message, details: this.details };
  }
}

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
}

function formatIssues(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => (issue.path ? `  - ${issue.path}: ${issue.message}` : `  - ${issue.message}`)).join("\n");
}

export class AssistantConfigurationError extends AssistantError {
  readonly issues: readonly ValidationIssue[];
  constructor(message: string, options: AssistantErrorOptions & { issues?: readonly ValidationIssue[] } = {}) {
    const issues = options.issues ?? [];
    super(issues.length > 0 ? `${message}\n${formatIssues(issues)}` : message, {
      ...options,
      code: "CONFIGURATION_ERROR",
      status: 500,
      details: { ...options.details, issues },
    });
    this.issues = issues;
  }
}

/** Invalid input from a caller (request body, tool arguments, client context). Safe to expose. */
export class ValidationError extends AssistantError {
  readonly issues: readonly ValidationIssue[];
  constructor(message: string, options: AssistantErrorOptions & { issues?: readonly ValidationIssue[] } = {}) {
    const issues = options.issues ?? [];
    super(message, { expose: true, ...options, code: "VALIDATION_ERROR", status: 400, details: { ...options.details, issues } });
    this.issues = issues;
  }
}

export interface ProviderErrorOptions extends AssistantErrorOptions {
  readonly provider: string;
  readonly statusCode?: number | undefined;
  readonly requestId?: string | undefined;
}

export class ProviderError extends AssistantError {
  readonly provider: string;
  readonly statusCode: number | undefined;
  readonly requestId: string | undefined;
  constructor(message: string, options: ProviderErrorOptions) {
    super(message, {
      code: "PROVIDER_ERROR",
      status: 502,
      ...options,
      details: { ...options.details, provider: options.provider, statusCode: options.statusCode, requestId: options.requestId },
    });
    this.provider = options.provider;
    this.statusCode = options.statusCode;
    this.requestId = options.requestId;
  }
}

export class ProviderAuthenticationError extends ProviderError {
  constructor(message: string, options: ProviderErrorOptions) {
    super(message, { ...options, code: "PROVIDER_AUTH_ERROR", status: 502, retryable: false });
  }
}

export class RateLimitError extends ProviderError {
  readonly retryAfterMs: number | undefined;
  constructor(message: string, options: ProviderErrorOptions & { retryAfterMs?: number | undefined }) {
    super(message, {
      ...options,
      code: "RATE_LIMITED",
      status: 429,
      retryable: true,
      details: { ...options.details, retryAfterMs: options.retryAfterMs },
    });
    this.retryAfterMs = options.retryAfterMs;
  }
}

export class ContextLimitError extends ProviderError {
  constructor(message: string, options: ProviderErrorOptions) {
    super(message, { ...options, code: "CONTEXT_LIMIT", status: 413, retryable: false });
  }
}

export class NetworkError extends AssistantError {
  constructor(message: string, options: AssistantErrorOptions = {}) {
    super(message, { retryable: true, status: 502, ...options, code: "NETWORK_ERROR" });
  }
}

export class ToolExecutionError extends AssistantError {
  readonly toolName: string;
  constructor(message: string, options: AssistantErrorOptions & { toolName: string }) {
    super(message, { status: 500, ...options, code: "TOOL_EXECUTION_ERROR", details: { ...options.details, toolName: options.toolName } });
    this.toolName = options.toolName;
  }
}

export class ToolPermissionError extends AssistantError {
  readonly toolName: string;
  constructor(message: string, options: AssistantErrorOptions & { toolName: string }) {
    super(message, { ...options, code: "TOOL_PERMISSION_DENIED", status: 403, details: { ...options.details, toolName: options.toolName } });
    this.toolName = options.toolName;
  }
}

/**
 * Thrown by tool code when the message is meant for the model and the end user
 * (for example "Order 123 was not found"). Any other error thrown by a tool is reported
 * to the model generically, so internal details do not leak into the conversation.
 */
export class ToolUserError extends AssistantError {
  constructor(message: string, options: AssistantErrorOptions = {}) {
    super(message, { status: 400, ...options, code: "TOOL_EXECUTION_ERROR", expose: true });
  }
}

export class MemoryStorageError extends AssistantError {
  constructor(message: string, options: AssistantErrorOptions = {}) {
    super(message, { status: 500, ...options, code: "MEMORY_STORAGE_ERROR" });
  }
}

export class KnowledgeRetrievalError extends AssistantError {
  constructor(message: string, options: AssistantErrorOptions = {}) {
    super(message, { status: 500, ...options, code: "KNOWLEDGE_RETRIEVAL_ERROR" });
  }
}

export class ExecutionTimeoutError extends AssistantError {
  readonly timeoutMs: number;
  constructor(message: string, options: AssistantErrorOptions & { timeoutMs: number }) {
    super(message, { status: 504, retryable: false, ...options, code: "EXECUTION_TIMEOUT", details: { ...options.details, timeoutMs: options.timeoutMs } });
    this.timeoutMs = options.timeoutMs;
  }
}

export type BudgetKind = "steps" | "toolCalls" | "tokens" | "duration" | "depth" | "concurrency";

export class BudgetExceededError extends AssistantError {
  readonly budget: BudgetKind;
  readonly limit: number;
  constructor(message: string, options: AssistantErrorOptions & { budget: BudgetKind; limit: number }) {
    super(message, { status: 429, ...options, code: "BUDGET_EXCEEDED", details: { ...options.details, budget: options.budget, limit: options.limit } });
    this.budget = options.budget;
    this.limit = options.limit;
  }
}

export class OperationAbortedError extends AssistantError {
  constructor(message = "The operation was aborted.", options: AssistantErrorOptions = {}) {
    super(message, { status: 499, expose: true, ...options, code: "ABORTED" });
  }
}

export class OutputValidationError extends AssistantError {
  readonly issues: readonly ValidationIssue[];
  constructor(message: string, options: AssistantErrorOptions & { issues?: readonly ValidationIssue[] } = {}) {
    const issues = options.issues ?? [];
    super(message, { status: 502, ...options, code: "OUTPUT_VALIDATION_ERROR", details: { ...options.details, issues } });
    this.issues = issues;
  }
}

export class AuthenticationError extends AssistantError {
  constructor(message = "Authentication is required.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, ...options, code: "UNAUTHORIZED", status: 401 });
  }
}

export class ForbiddenError extends AssistantError {
  constructor(message = "You do not have access to this resource.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, ...options, code: "FORBIDDEN", status: 403 });
  }
}

export class NotFoundError extends AssistantError {
  constructor(message = "Not found.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, ...options, code: "NOT_FOUND", status: 404 });
  }
}

export class ConflictError extends AssistantError {
  constructor(message = "The resource already exists.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, ...options, code: "CONFLICT", status: 409 });
  }
}

export class PayloadTooLargeError extends AssistantError {
  constructor(message = "The request is too large.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, ...options, code: "PAYLOAD_TOO_LARGE", status: 413 });
  }
}

export class ShuttingDownError extends AssistantError {
  constructor(message = "The assistant is shutting down.", options: AssistantErrorOptions = {}) {
    super(message, { retryable: true, ...options, code: "SHUTTING_DOWN", status: 503 });
  }
}

export class OverloadedError extends AssistantError {
  constructor(message = "The assistant is busy. Try again shortly.", options: AssistantErrorOptions = {}) {
    super(message, { expose: true, retryable: true, ...options, code: "OVERLOADED", status: 503 });
  }
}

export function isAssistantError(value: unknown): value is AssistantError {
  return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[BRAND] === true;
}

export function isAbortError(value: unknown): boolean {
  if (isAssistantError(value)) return value.code === "ABORTED";
  return value instanceof Error && (value.name === "AbortError" || value.name === "TimeoutError");
}

const SAFE_MESSAGES: Partial<Record<ErrorCode, string>> = {
  RATE_LIMITED: "The assistant is receiving too many requests. Try again shortly.",
  EXECUTION_TIMEOUT: "The request took too long to complete.",
  BUDGET_EXCEEDED: "The request exceeded the assistant's execution limits.",
  CONTEXT_LIMIT: "The conversation is too long for the model. Start a new conversation.",
  OVERLOADED: "The assistant is busy. Try again shortly.",
  SHUTTING_DOWN: "The assistant is restarting. Try again shortly.",
  PAYLOAD_TOO_LARGE: "The request is too large.",
};

export interface SafeError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly status: number;
  readonly retryable: boolean;
}

/** Converts any thrown value into a shape that is safe to send to an untrusted client. */
export function toSafeError(error: unknown): SafeError {
  if (isAssistantError(error)) {
    const message = error.expose ? error.message : (SAFE_MESSAGES[error.code] ?? "Something went wrong. Please try again.");
    return { code: error.code, message, status: error.status, retryable: error.retryable };
  }
  if (isAbortError(error)) {
    return { code: "ABORTED", message: "The operation was aborted.", status: 499, retryable: false };
  }
  return { code: "INTERNAL_ERROR", message: "Something went wrong. Please try again.", status: 500, retryable: false };
}
