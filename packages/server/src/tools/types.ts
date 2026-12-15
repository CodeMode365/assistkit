import type { JsonSchema, RetryPolicy } from "@assistkit/core";
import type { z } from "zod";
import type { Logger } from "../logger.js";
import type { Principal, Scope } from "../scope.js";

/** Services the host application exposes to tools (database clients, domain services, ...). */
export type Services = Record<string, unknown>;

/** Trusted application context produced by `context.resolve` on the server. */
export type AppContext = Record<string, unknown>;

/**
 * - `auto`: runs when the model asks, subject to `requires` and `authorize`.
 * - `approval`: needs an explicit decision (approval handler or a human) before each call.
 * - `disabled`: never offered to the model.
 */
export type ToolPermission = "auto" | "approval" | "disabled";

export interface ToolContext<S = Services, C = AppContext> {
  readonly principal: Principal | undefined;
  readonly scope: Scope;
  readonly conversationId: string | undefined;
  readonly runId: string;
  readonly toolCallId: string;
  /** Trusted application context for this run. */
  readonly context: C;
  readonly services: S;
  /** Aborts when the run is cancelled or the tool times out. Pass it to I/O. */
  readonly signal: AbortSignal;
  readonly logger: Logger;
  /** Working memory shared by the tools of one run. */
  readonly state: Map<string, unknown>;
  /** 1 for the first attempt; higher when an idempotent tool is retried. */
  readonly attempt: number;
}

export interface ToolAuthorizationContext<S = Services, C = AppContext> {
  readonly principal: Principal | undefined;
  readonly scope: Scope;
  readonly context: C;
  readonly services: S;
  readonly toolName: string;
  /** Validated arguments. */
  readonly arguments: unknown;
}

/**
 * A function the model may call. Model output never runs as code: only `execute` of a
 * registered tool runs, with arguments validated against `parameters`.
 */
export interface Tool<P extends z.ZodType = z.ZodType, R = unknown, S = Services, C = AppContext> {
  /** 1-64 characters: letters, digits, `_` and `-`. */
  readonly name: string;
  readonly description: string;
  readonly parameters: P;
  /** Optional validation of the result before it reaches the model. */
  readonly output?: z.ZodType<R> | undefined;
  /** Default: "approval" when `sideEffects` is true, otherwise "auto". */
  readonly permission?: ToolPermission | undefined;
  /** Permissions the principal must hold (all of them), e.g. ["orders:write"]. */
  readonly requires?: readonly string[] | undefined;
  /** Extra authorization check, evaluated in code before every call. */
  authorize?(context: ToolAuthorizationContext<S, C>): boolean | Promise<boolean>;
  /** Per-call timeout. Default: `limits.toolTimeoutMs`. */
  readonly timeoutMs?: number | undefined;
  /** Retries apply only when `idempotent` is true. */
  readonly retry?: Partial<RetryPolicy> | undefined;
  readonly idempotent?: boolean | undefined;
  /** Marks tools that change external state (send email, place order). */
  readonly sideEffects?: boolean | undefined;
  /** False forces the whole step to run its tool calls sequentially. Default true. */
  readonly parallel?: boolean | undefined;
  /** Text shown to a human approver. Default: "<name> with <arguments>". */
  describeCall?(args: z.output<P>): string;
  /** Converts the result to the text the model sees. Default: JSON.stringify. */
  formatResult?(result: R): string;
  execute(args: z.output<P>, context: ToolContext<S, C>): R | Promise<R>;
}

/**
 * Element type for heterogeneous tool lists.
 * `any` is deliberate: a list holds tools with different parameter schemas, and inline tool
 * literals need their `execute` arguments typed from their own schema. Arguments are validated
 * at runtime against `parameters` before `execute` runs, so the loose static type cannot let
 * unvalidated input through.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool<S = Services, C = AppContext> = Tool<any, any, S, C>;

export interface ToolInfo {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  readonly permission: ToolPermission;
  readonly sideEffects: boolean;
  readonly source: string;
}

export type ToolCallStatus = "success" | "error" | "denied";

export interface ToolCallRecord {
  readonly toolCallId: string;
  readonly toolName: string;
  /** Parsed arguments when valid JSON, otherwise the raw text. */
  readonly arguments: unknown;
  readonly status: ToolCallStatus;
  /** The tool's return value (success only). */
  readonly result?: unknown;
  /** What the model was told on failure or denial. */
  readonly error?: { readonly code: string; readonly message: string } | undefined;
  readonly durationMs: number;
  readonly attempts: number;
}
