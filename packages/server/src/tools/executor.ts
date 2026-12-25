import {
  anySignal,
  deadlineSignal,
  ExecutionTimeoutError,
  isAbortError,
  isAssistantError,
  raceAbort,
  throwIfAborted,
  withRetry,
  type ToolCall,
  type ToolMessage,
} from "@assistkit/core";
import type { z } from "zod";
import { errorFields, type Logger } from "../logger.js";
import type { Principal, Scope } from "../scope.js";
import { cut } from "../text.js";
import type { PendingToolCall } from "../memory/types.js";
import { effectivePermission, type ToolPolicy, type ToolRegistry } from "./registry.js";
import type { AnyTool, AppContext, Services, ToolCallRecord, ToolContext } from "./types.js";

export interface ApprovalRequest {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: unknown;
  readonly description: string;
  readonly principal: Principal | undefined;
  readonly scope: Scope;
  readonly conversationId: string | undefined;
  readonly runId: string;
}

export type ApprovalDecision = { readonly approved: boolean; readonly reason?: string | undefined };

/** Server-side approver, e.g. a policy engine. Returning `approved: false` denies the call. */
export type ApprovalHandler = (request: ApprovalRequest) => ApprovalDecision | Promise<ApprovalDecision>;

export interface ToolHookContext {
  readonly runId: string;
  readonly scope: Scope;
  readonly principal: Principal | undefined;
  readonly conversationId: string | undefined;
  readonly toolName: string;
  readonly toolCallId: string;
  readonly arguments: unknown;
}

/** Returning `{ deny: reason }` blocks the call; the reason is shown to the model. */
// `void` keeps hooks that return nothing (the common case) assignable; it is not a value here.
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
export type BeforeToolCallHook = (context: ToolHookContext) => void | { readonly deny: string } | Promise<void | { readonly deny: string }>;
export type AfterToolCallHook = (context: ToolHookContext, record: ToolCallRecord) => void | Promise<void>;

export interface ToolExecutionEnvironment {
  readonly registry: ToolRegistry;
  readonly policy: ToolPolicy;
  readonly runId: string;
  readonly scope: Scope;
  readonly principal: Principal | undefined;
  readonly conversationId: string | undefined;
  readonly context: AppContext;
  readonly services: Services;
  readonly signal: AbortSignal;
  readonly logger: Logger;
  readonly state: Map<string, unknown>;
  readonly defaultTimeoutMs: number;
  readonly maxResultChars: number;
  readonly approvalHandler: ApprovalHandler | undefined;
  /** When true, approval-gated calls without a handler pause the run instead of being denied. */
  readonly interactiveApprovals: boolean;
  readonly beforeToolCall: readonly BeforeToolCallHook[];
  readonly afterToolCall: readonly AfterToolCallHook[];
  /** Decisions already made by a human for this batch (resume after approval). */
  readonly decisions?: ReadonlyMap<string, ApprovalDecision> | undefined;
}

export type ToolOutcome =
  | { readonly kind: "done"; readonly record: ToolCallRecord; readonly message: ToolMessage }
  | { readonly kind: "pending"; readonly pending: PendingToolCall; readonly arguments: unknown };

function parseArguments(raw: string): { ok: true; value: unknown } | { ok: false } {
  if (raw.trim() === "") return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 10)
    .map((issue) => `${issue.path.length > 0 ? issue.path.join(".") : "(root)"}: ${issue.message}`)
    .join("; ");
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const kept = cut(text, max);
  return `${kept}\n…[truncated ${text.length - kept.length} characters]`;
}

function defaultFormat(result: unknown): string {
  if (result === undefined) return "OK";
  if (typeof result === "string") return result;
  try {
    // JSON.stringify returns undefined for functions and symbols despite its declared type.
    const json = JSON.stringify(result) as string | undefined;
    return json ?? "null";
  } catch {
    return "[unserialisable result]";
  }
}

function defaultDescription(tool: AnyTool, args: unknown): string {
  let rendered: string;
  try {
    rendered = JSON.stringify(args);
  } catch {
    rendered = "(unserialisable arguments)";
  }
  return `${tool.name} with ${truncate(rendered, 500)}`;
}

/**
 * Runs one model-requested tool call through the policy pipeline. Never throws for tool
 * failures: they become error results the model can react to. Only run-level aborts propagate.
 */
export async function executeToolCall(call: ToolCall, env: ToolExecutionEnvironment): Promise<ToolOutcome> {
  const started = Date.now();
  const parsed = parseArguments(call.arguments);
  const rawArgs = parsed.ok ? parsed.value : call.arguments;
  const hookContext: ToolHookContext = {
    runId: env.runId,
    scope: env.scope,
    principal: env.principal,
    conversationId: env.conversationId,
    toolName: call.name,
    toolCallId: call.id,
    arguments: rawArgs,
  };

  const finish = async (
    status: ToolCallRecord["status"],
    content: string,
    extra: { result?: unknown; error?: { code: string; message: string }; attempts?: number; args?: unknown } = {},
  ): Promise<ToolOutcome> => {
    const record: ToolCallRecord = {
      toolCallId: call.id,
      toolName: call.name,
      arguments: extra.args ?? rawArgs,
      status,
      ...(extra.result !== undefined ? { result: extra.result } : {}),
      ...(extra.error ? { error: extra.error } : {}),
      durationMs: Date.now() - started,
      attempts: extra.attempts ?? 0,
    };
    for (const hook of env.afterToolCall) await hook(hookContext, record);
    return {
      kind: "done",
      record,
      message: {
        role: "tool",
        toolCallId: call.id,
        toolName: call.name,
        content: truncate(content, env.maxResultChars),
        ...(status === "success" ? {} : { isError: true }),
      },
    };
  };
  const deny = (code: string, message: string): Promise<ToolOutcome> => finish("denied", message, { error: { code, message } });
  const fail = (code: string, message: string, attempts = 0): Promise<ToolOutcome> =>
    finish("error", message, { error: { code, message }, attempts });

  const entry = env.registry.get(call.name);
  if (!entry) {
    const available = env.registry.definitions(env.policy).map((definition) => definition.name);
    return fail("TOOL_NOT_FOUND", `Unknown tool "${call.name}". Available tools: ${available.join(", ") || "none"}.`);
  }
  const tool = entry.tool;
  const permission = effectivePermission(tool, env.policy);
  if (permission === "disabled") return deny("TOOL_DISABLED", `Tool "${tool.name}" is not available.`);

  if (!parsed.ok) return fail("INVALID_ARGUMENTS", `Arguments for "${tool.name}" were not valid JSON. Send a JSON object.`);
  const parameters = tool.parameters as z.ZodType;
  const validated = await parameters.safeParseAsync(parsed.value);
  if (!validated.success) {
    return fail("INVALID_ARGUMENTS", `Invalid arguments for "${tool.name}": ${formatIssues(validated.error)}`);
  }
  const args: unknown = validated.data;
  const authContext = { ...hookContext, arguments: args };

  if (tool.requires && tool.requires.length > 0) {
    const held = new Set(env.principal?.permissions ?? []);
    if (!tool.requires.every((permissionName) => held.has(permissionName))) {
      return deny("TOOL_PERMISSION_DENIED", `The current user is not allowed to use "${tool.name}".`);
    }
  }
  if (tool.authorize) {
    try {
      const allowed = await tool.authorize({
        principal: env.principal,
        scope: env.scope,
        context: env.context,
        services: env.services,
        toolName: tool.name,
        arguments: args,
      });
      if (!allowed) return await deny("TOOL_PERMISSION_DENIED", `The current user is not allowed to use "${tool.name}".`);
    } catch (error) {
      env.logger.error({ ...errorFields(error), tool: tool.name }, "tool authorize() threw; denying the call");
      return deny("TOOL_PERMISSION_DENIED", `The current user is not allowed to use "${tool.name}".`);
    }
  }
  for (const hook of env.beforeToolCall) {
    const verdict = await hook(authContext);
    if (verdict && typeof verdict === "object" && "deny" in verdict) return deny("TOOL_DENIED_BY_POLICY", verdict.deny);
  }

  if (permission === "approval") {
    const description = describe(tool, args);
    const prior = env.decisions?.get(call.id);
    let decision: ApprovalDecision | undefined = prior;
    if (!decision && env.approvalHandler) {
      try {
        decision = await env.approvalHandler({
          toolCallId: call.id,
          toolName: tool.name,
          arguments: args,
          description,
          principal: env.principal,
          scope: env.scope,
          conversationId: env.conversationId,
          runId: env.runId,
        });
      } catch (error) {
        env.logger.error({ ...errorFields(error), tool: tool.name }, "approval handler threw; denying the call");
        decision = { approved: false, reason: "The approval check failed." };
      }
    }
    if (!decision) {
      if (env.interactiveApprovals) {
        return { kind: "pending", pending: { toolCallId: call.id, toolName: tool.name, arguments: call.arguments, description }, arguments: args };
      }
      return deny("APPROVAL_REQUIRED", `"${tool.name}" requires approval and no approver is available. The action was not performed.`);
    }
    if (!decision.approved) {
      return deny("APPROVAL_DENIED", `The user declined "${tool.name}"${decision.reason ? `: ${decision.reason}` : ""}. The action was not performed.`);
    }
  }

  let attempts = 0;
  const timeoutMs = tool.timeoutMs ?? env.defaultTimeoutMs;
  try {
    const result: unknown = await withRetry(
      async (attempt) => {
        attempts = attempt;
        throwIfAborted(env.signal);
        const deadline = deadlineSignal(timeoutMs, () => new ExecutionTimeoutError(`Tool "${tool.name}" timed out after ${timeoutMs} ms.`, { timeoutMs }));
        const signal = anySignal(env.signal, deadline.signal) ?? deadline.signal;
        const toolContext: ToolContext = {
          principal: env.principal,
          scope: env.scope,
          conversationId: env.conversationId,
          runId: env.runId,
          toolCallId: call.id,
          context: env.context,
          services: env.services,
          signal,
          logger: env.logger,
          state: env.state,
          attempt,
        };
        try {
          return await raceAbort(Promise.resolve().then(() => tool.execute(args, toolContext) as unknown), signal);
        } finally {
          deadline.clear();
        }
      },
      {
        policy: tool.idempotent === true ? { maxAttempts: 3, initialDelayMs: 200, maxDelayMs: 2_000, ...tool.retry } : { maxAttempts: 1 },
        signal: env.signal,
        shouldRetry: (error) => {
          if (env.signal.aborted) return false;
          if (isAssistantError(error)) return error.code === "EXECUTION_TIMEOUT" || (error.retryable && !error.expose);
          return !isAbortError(error);
        },
      },
    );

    let output: unknown = result;
    if (tool.output) {
      const checked = await tool.output.safeParseAsync(result);
      if (!checked.success) {
        env.logger.error({ tool: tool.name, issues: checked.error.issues.slice(0, 5) }, "tool returned output that failed validation");
        return await fail("INVALID_TOOL_OUTPUT", `Tool "${tool.name}" returned an invalid result.`, attempts);
      }
      output = checked.data;
    }
    let content: string;
    try {
      content = tool.formatResult ? tool.formatResult(output) : defaultFormat(output);
    } catch (error) {
      env.logger.error({ ...errorFields(error), tool: tool.name }, "tool formatResult() threw");
      return await fail("TOOL_EXECUTION_ERROR", `Tool "${tool.name}" failed.`, attempts);
    }
    return await finish("success", content, { result: output, attempts, args });
  } catch (error) {
    // A run-level abort is not a tool failure: stop the run.
    if (env.signal.aborted) throw error;
    if (isAssistantError(error) && error.code === "EXECUTION_TIMEOUT") {
      env.logger.warn({ tool: tool.name, timeoutMs, attempts }, "tool timed out");
      return fail("EXECUTION_TIMEOUT", `Tool "${tool.name}" timed out.`, attempts);
    }
    if (isAssistantError(error) && error.expose) {
      return fail(error.code, error.message, attempts);
    }
    env.logger.error({ ...errorFields(error), tool: tool.name, attempts }, "tool execution failed");
    return fail("TOOL_EXECUTION_ERROR", `Tool "${tool.name}" failed. Tell the user the action could not be completed.`, attempts);
  }
}

function describe(tool: AnyTool, args: unknown): string {
  if (!tool.describeCall) return defaultDescription(tool, args);
  try {
    return tool.describeCall(args);
  } catch {
    return defaultDescription(tool, args);
  }
}
