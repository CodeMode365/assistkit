import {
  abortReason,
  addUsage,
  ConflictError,
  createId,
  isAssistantError,
  NotFoundError,
  OutputValidationError,
  ProviderError,
  throwIfAborted,
  MemoryStorageError,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderCapabilities,
  type TokenUsage,
  type ToolCall,
  type ToolDefinition,
  type ToolMessage,
} from "@assistkit/core";
import type { z } from "zod";
import type { BehaviorConfig, GenerationSettings, ModelPricing } from "../config/types.js";
import type { ResolvedLimits } from "../config/schema.js";
import { mapConcurrent } from "../concurrency.js";
import type { AssistantEvent, TelemetryEmitter } from "../events.js";
import { errorFields, type Logger } from "../logger.js";
import { Citations, createRunState, sourcesFromMetadata, withoutCitations } from "../knowledge/citations.js";
import { READ_TOOL, SEARCH_TOOL } from "../knowledge/tools.js";
import type { KnowledgeBase } from "../knowledge/types.js";
import type {
  ConversationRecord,
  ConversationStore,
  MemoryFact,
  MemoryStore,
  NewMessage,
  PendingToolCall,
  SemanticMemory,
  SemanticMemoryHit,
  StoredMessage,
} from "../memory/types.js";
import type { Principal, Scope } from "../scope.js";
import { cut } from "../text.js";
import { executeToolCall, type AfterToolCallHook, type ApprovalDecision, type ApprovalHandler, type BeforeToolCallHook, type ToolExecutionEnvironment } from "../tools/executor.js";
import type { ToolPolicy, ToolRegistry } from "../tools/registry.js";
import type { AppContext, Services, ToolCallRecord } from "../tools/types.js";
import { fitHistory, toModelMessage } from "./history.js";
import { composeSystemPrompt, type InstructionBuilder, type KnowledgeInstructions } from "./instructions.js";
import { outputJsonSchema, parseStructured } from "./structured.js";
import type { RunFinishReason, RunResult } from "./types.js";

export type RunMode =
  | { readonly kind: "message"; readonly message: string; readonly metadata: Readonly<Record<string, unknown>> | undefined }
  | { readonly kind: "resume"; readonly decisions: ReadonlyMap<string, ApprovalDecision> };

export interface RunEnvironment {
  readonly runId: string;
  readonly mode: RunMode;
  readonly conversationId: string | undefined;
  readonly scope: Scope;
  readonly principal: Principal | undefined;
  readonly provider: ModelProvider;
  readonly capabilities: ProviderCapabilities;
  readonly generation: GenerationSettings;
  readonly registry: ToolRegistry;
  readonly policy: ToolPolicy;
  readonly limits: ResolvedLimits;
  readonly identity: { readonly name: string; readonly description: string | undefined; readonly instructions: string | undefined };
  readonly behavior: BehaviorConfig;
  readonly instructionBuilder: InstructionBuilder | undefined;
  readonly pluginInstructions: readonly { readonly plugin: string; readonly text: string }[];
  readonly extraInstructions: string | undefined;
  readonly store: ConversationStore;
  readonly memoryStore: MemoryStore | undefined;
  readonly maxFacts: number;
  readonly semantic: { readonly memory: SemanticMemory; readonly topK: number; readonly rememberExchanges: boolean } | undefined;
  readonly knowledge: KnowledgeBase | undefined;
  readonly history: { readonly maxMessages: number; readonly maxTokens: number; readonly countTokens: (text: string) => number };
  readonly summarize:
    | { readonly triggerMessages: number; readonly keepRecentMessages: number; readonly provider: ModelProvider; readonly instructions: string | undefined }
    | undefined;
  readonly services: Services;
  readonly appContext: AppContext;
  readonly renderedContext: string | undefined;
  readonly logger: Logger;
  readonly telemetry: TelemetryEmitter;
  readonly logContent: boolean;
  readonly pricing: Readonly<Record<string, ModelPricing>> | undefined;
  readonly beforeToolCall: readonly BeforeToolCallHook[];
  readonly afterToolCall: readonly AfterToolCallHook[];
  readonly approvalHandler: ApprovalHandler | undefined;
  readonly approvalTimeoutMs: number;
  readonly streaming: boolean;
  readonly signal: AbortSignal;
  readonly outputSchema: z.ZodType | undefined;
  readonly fallbackMessage: string;
  readonly now: () => Date;
}

export function estimateCost(pricing: Readonly<Record<string, ModelPricing>> | undefined, model: string, usage: TokenUsage | undefined): number | undefined {
  const price = pricing?.[model];
  if (!price || !usage) return undefined;
  return (usage.inputTokens * price.inputPerMillion + usage.outputTokens * price.outputPerMillion) / 1_000_000;
}

async function storage<T>(operation: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (isAssistantError(error)) throw error;
    throw new MemoryStorageError(`Conversation store failed during ${operation}.`, { cause: error });
  }
}

function titleFrom(message: string): string {
  const line = message.trim().split(/\r?\n/)[0] ?? "";
  return line.length > 80 ? `${cut(line, 77)}…` : line;
}

function toolResultMessage(call: { toolCallId: string; toolName: string }, content: string): ToolMessage {
  return { role: "tool", toolCallId: call.toolCallId, toolName: call.toolName, content, isError: true };
}

function storedFromModel(message: Message, usage?: TokenUsage, citations?: Citations): NewMessage {
  switch (message.role) {
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        // Provider replay data is valid only within this run; never persist it.
        ...(message.toolCalls && message.toolCalls.length > 0
          ? { toolCalls: message.toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })) }
          : {}),
        ...(usage ? { usage } : {}),
      };
    case "tool": {
      const sources = citations?.forCall(message.toolCallId) ?? [];
      return {
        role: "tool",
        content: message.content,
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        ...(message.isError ? { isError: true } : {}),
        ...(sources.length > 0 ? { metadata: { sources } } : {}),
      };
    }
    case "user":
      return { role: "user", content: message.content };
    case "system":
      throw new Error("System messages are never persisted.");
  }
}

function buildRequest(env: RunEnvironment, messages: readonly Message[], tools: readonly ToolDefinition[] | undefined): ModelRequest {
  const caps = env.capabilities;
  const g = env.generation;
  const dropped: string[] = [];
  const keep = <T>(name: string, supported: boolean, value: T | undefined): T | undefined => {
    if (value === undefined) return undefined;
    if (supported) return value;
    dropped.push(name);
    return undefined;
  };
  let outgoing = messages;
  if (!caps.systemMessages) {
    // Fold system text into the first user turn for models without a system role.
    const system = messages.filter((message) => message.role === "system").map((message) => message.content).join("\n\n");
    const rest = messages.filter((message) => message.role !== "system");
    const firstUser = rest.findIndex((message) => message.role === "user");
    outgoing =
      firstUser === -1
        ? [{ role: "user", content: system }, ...rest]
        : rest.map((message, index) => (index === firstUser ? { role: "user", content: `${system}\n\n${message.content}` } : message));
  }
  let responseFormat: ModelRequest["responseFormat"];
  if (env.outputSchema) {
    if (caps.jsonSchema) responseFormat = { type: "json", schema: outputJsonSchema(env.outputSchema), name: "response" };
    else if (caps.jsonMode) responseFormat = { type: "json" };
  }
  const request: ModelRequest = {
    messages: outgoing,
    model: g.model,
    tools: tools && tools.length > 0 ? tools : undefined,
    temperature: keep("temperature", caps.temperature, g.temperature),
    topP: keep("topP", caps.topP, g.topP),
    stop: keep("stop", caps.stop, g.stop),
    maxTokens: g.maxTokens,
    responseFormat,
    providerOptions: g.providerOptions,
    signal: env.signal,
  };
  if (dropped.length > 0) env.logger.debug({ dropped, provider: env.provider.name }, "dropped generation settings the model does not support");
  return request;
}

async function* callModel(env: RunEnvironment, request: ModelRequest, step: number): AsyncGenerator<AssistantEvent, ModelResponse> {
  const model = request.model ?? env.provider.model;
  const streaming = env.streaming && env.capabilities.streaming;
  env.telemetry.emit({ type: "provider.request", runId: env.runId, provider: env.provider.name, model, step, streaming });
  const started = Date.now();
  try {
    let response: ModelResponse | undefined;
    if (streaming) {
      for await (const event of env.provider.stream(request)) {
        if (event.type === "text-delta") {
          if (event.delta !== "") yield { type: "text.delta", runId: env.runId, step, delta: event.delta };
        } else if (event.type === "finish") {
          response = event.response;
        }
      }
      if (!response) throw new ProviderError("The provider stream ended without a final response.", { provider: env.provider.name, retryable: true });
    } else {
      response = await env.provider.generate(request);
    }
    env.telemetry.emit({
      type: "provider.response",
      runId: env.runId,
      provider: env.provider.name,
      model: response.model,
      step,
      latencyMs: Date.now() - started,
      usage: response.usage,
      finishReason: response.finishReason,
      estimatedCostUsd: estimateCost(env.pricing, response.model, response.usage),
    });
    return response;
  } catch (error) {
    if (env.signal.aborted) throw abortReason(env.signal);
    const normalized = isAssistantError(error)
      ? error
      : new ProviderError(`Provider "${env.provider.name}" failed.`, { provider: env.provider.name, cause: error });
    env.telemetry.emit({ type: "provider.error", runId: env.runId, provider: env.provider.name, model, code: normalized.code, latencyMs: Date.now() - started });
    throw normalized;
  }
}

/**
 * The agent loop. One implementation serves `chat()`, `stream()`, approvals resume and the
 * HTTP handler. Persists the run's messages once, at the end (or when pausing for approval).
 */
export async function* runEngine(env: RunEnvironment): AsyncGenerator<AssistantEvent, RunResult> {
  const startedAt = Date.now();
  yield { type: "run.started", runId: env.runId, conversationId: env.conversationId };
  throwIfAborted(env.signal);

  const { scope, store, mode } = env;
  const toolDefinitions = env.registry.definitions(env.policy);
  const toolInfos = env.registry.list(env.policy).filter((info) => info.permission !== "disabled");
  const toPersist: NewMessage[] = [];
  const records: ToolCallRecord[] = [];
  let conversation: ConversationRecord | null = null;
  let clearPending = false;
  let step = 0;
  let toolCallsUsed = 0;
  const preludeToolMessages: ToolMessage[] = [];
  const citations = new Citations();
  // Working memory shared by every tool call of the run.
  const state = createRunState(citations);

  // 1. Conversation.
  if (env.conversationId !== undefined) {
    const conversationId = env.conversationId;
    conversation = await storage("load", () => store.getConversation(scope, conversationId));
    if (!conversation) {
      if (mode.kind === "resume") throw new NotFoundError("Conversation not found.");
      const title = titleFrom(mode.message);
      conversation = await storage("create", async () => {
        try {
          return await store.createConversation(scope, { id: conversationId, title });
        } catch (error) {
          // Created concurrently by another request: use that one.
          if (isAssistantError(error) && error.code === "CONFLICT") {
            const existing = await store.getConversation(scope, conversationId);
            if (existing) return existing;
          }
          throw error;
        }
      });
    }
  }

  let stored: StoredMessage[] = [];
  if (conversation) {
    const conversationId = conversation.id;
    const afterSeq = conversation.summary?.throughSeq;
    stored = await storage("history", () =>
      store.getMessages(scope, conversationId, { limit: env.history.maxMessages, ...(afterSeq !== undefined ? { afterSeq } : {}) }),
    );
    // Before any tool runs, so new passages continue the numbering of earlier turns.
    for (const message of stored) if (message.role !== "user") citations.seed(sourcesFromMetadata(message.metadata));
  }

  // 2. Pending approvals: resume them, or expire them when a new message arrives.
  const pending = conversation?.pending;
  if (mode.kind === "resume") {
    if (!pending) throw new ConflictError("No actions are awaiting approval in this conversation.");
    step = pending.step;
    toolCallsUsed = pending.toolCallsUsed;
    clearPending = true;
    const expired = Date.parse(pending.expiresAt) <= env.now().getTime();
    const toolEnv = toolEnvironment(env, state, new Map(expired ? [] : mode.decisions));
    for (const call of pending.calls) {
      const decision = mode.decisions.get(call.toolCallId);
      if (expired || !decision) {
        const reason = expired ? "The approval request expired" : "The user did not approve this action";
        const message = toolResultMessage(call, `${reason}. "${call.toolName}" was not performed.`);
        preludeToolMessages.push(message);
        records.push({ toolCallId: call.toolCallId, toolName: call.toolName, arguments: call.arguments, status: "denied", error: { code: "APPROVAL_DENIED", message: message.content }, durationMs: 0, attempts: 0 });
        continue;
      }
      yield { type: "tool.started", runId: env.runId, step, toolCallId: call.toolCallId, toolName: call.toolName, arguments: safeParse(call.arguments) };
      const outcome = await executeToolCall({ id: call.toolCallId, name: call.toolName, arguments: call.arguments }, { ...toolEnv, interactiveApprovals: false });
      if (outcome.kind === "done") {
        preludeToolMessages.push(outcome.message);
        records.push(outcome.record);
        yield toolCompletedEvent(env, step, outcome.record);
      }
    }
  } else if (pending) {
    clearPending = true;
    for (const call of pending.calls) {
      preludeToolMessages.push(toolResultMessage(call, `The user moved on without approving "${call.toolName}". The action was not performed.`));
    }
  }
  for (const message of preludeToolMessages) toPersist.push(storedFromModel(message, undefined, citations));

  // 3. History, memory and instructions.
  let history: Message[] = [];
  if (conversation) {
    history = fitHistory([...stored.map(toModelMessage), ...preludeToolMessages], env.history.maxTokens, env.history.countTokens);
  }
  const facts = await loadFacts(env);
  const recalled = await recall(env);
  const canSearch = toolInfos.some((info) => info.source === "knowledge" && (info.name === SEARCH_TOOL || info.name === READ_TOOL));
  const knowledge = canSearch ? await knowledgeInstructions(env) : undefined;
  const system = composeSystemPrompt(
    {
      name: env.identity.name,
      description: env.identity.description,
      instructions: env.identity.instructions,
      behavior: env.behavior,
      tools: toolInfos,
      facts,
      recalled,
      summary: conversation?.summary?.text,
      appContext: env.renderedContext,
      pluginInstructions: env.pluginInstructions,
      extraInstructions: env.extraInstructions,
      outputSchema: env.outputSchema ? outputJsonSchema(env.outputSchema) : undefined,
      knowledge,
      now: env.now(),
    },
    env.instructionBuilder,
  );
  const messages: Message[] = [{ role: "system", content: system }, ...history];
  if (mode.kind === "message") {
    messages.push({ role: "user", content: mode.message });
    // After any prelude tool results, so they stay adjacent to the assistant turn that requested them.
    toPersist.push({ role: "user", content: mode.message, ...(mode.metadata ? { metadata: mode.metadata } : {}) });
  }

  // 4. Step loop.
  let usage: TokenUsage | undefined;
  let finalContent = "";
  let finishReason: RunFinishReason;
  let output: unknown;
  let status: RunResult["status"] = "completed";
  const pendingCalls: PendingToolCall[] = [];
  let repairsLeft = env.outputSchema ? 1 : 0;
  const maxSteps = env.limits.maxSteps;

  for (;;) {
    throwIfAborted(env.signal);
    if (env.limits.maxTokens !== undefined && usage && usage.totalTokens >= env.limits.maxTokens) {
      finalContent = env.fallbackMessage;
      finishReason = "budget_exceeded";
      toPersist.push({ role: "assistant", content: finalContent });
      env.logger.warn({ runId: env.runId, budget: "tokens", limit: env.limits.maxTokens }, "token budget exhausted");
      break;
    }
    step += 1;
    const remainingToolCalls = env.limits.maxToolCalls - toolCallsUsed;
    const offerTools = step < maxSteps && remainingToolCalls > 0 && toolDefinitions.length > 0;
    yield { type: "step.started", runId: env.runId, step };
    const response = yield* callModel(env, buildRequest(env, messages, offerTools ? toolDefinitions : undefined), step);
    usage = addUsage(usage, response.usage);
    const toolCalls: readonly ToolCall[] = offerTools ? response.toolCalls : [];

    if (toolCalls.length === 0) {
      let content = response.content;
      finishReason = response.finishReason;
      if (content.trim() === "" && response.toolCalls.length > 0) {
        // The model asked for tools after its budget ran out.
        content = env.fallbackMessage;
        finishReason = "budget_exceeded";
      } else if (content.trim() === "") {
        // Empty answer (refusal, truncated tool call, provider quirk): never show a blank bubble.
        env.logger.warn({ runId: env.runId, finishReason: response.finishReason }, "model returned an empty answer; using the fallback message");
        content = env.fallbackMessage;
      } else if (env.outputSchema) {
        const parsed = await parseStructured(content, env.outputSchema);
        if (!parsed.ok) {
          yield { type: "step.completed", runId: env.runId, step, finishReason: response.finishReason, usage: response.usage };
          if (repairsLeft > 0 && step < maxSteps) {
            repairsLeft -= 1;
            messages.push({ role: "assistant", content }, { role: "user", content: `${parsed.problem} Reply again with only the corrected JSON.` });
            continue;
          }
          throw new OutputValidationError(`The model's structured output was invalid: ${parsed.problem}`);
        }
        output = parsed.value;
      }
      finalContent = content;
      const sources = citations.citedIn(content);
      toPersist.push({ role: "assistant", content, ...(response.usage ? { usage: response.usage } : {}), ...(sources.length > 0 ? { metadata: { sources } } : {}) });
      yield { type: "step.completed", runId: env.runId, step, finishReason: response.finishReason, usage: response.usage };
      break;
    }

    const assistantMessage: Message = {
      role: "assistant",
      content: response.content,
      toolCalls,
      ...(response.providerMetadata ? { providerMetadata: response.providerMetadata } : {}),
    };
    messages.push(assistantMessage);
    toPersist.push(storedFromModel(assistantMessage, response.usage));
    yield { type: "step.completed", runId: env.runId, step, finishReason: "tool_calls", usage: response.usage };

    const allowed = toolCalls.slice(0, Math.max(0, remainingToolCalls));
    const overflow = toolCalls.slice(allowed.length);
    toolCallsUsed += allowed.length;
    const sequential = allowed.some((call) => env.registry.get(call.name)?.tool.parallel === false);
    const toolEnv = toolEnvironment(env, state, undefined);
    const results = new Map<string, ToolMessage>();
    for (const call of allowed) {
      yield { type: "tool.started", runId: env.runId, step, toolCallId: call.id, toolName: call.name, arguments: safeParse(call.arguments) };
      env.telemetry.emit({ type: "tool.started", runId: env.runId, toolName: call.name, toolCallId: call.id, ...(env.logContent ? { arguments: safeParse(call.arguments) } : {}) });
    }
    for await (const { value: outcome } of mapConcurrent(allowed, sequential ? 1 : env.limits.maxConcurrentTools, (call) => executeToolCall(call, toolEnv))) {
      if (outcome.kind === "pending") {
        pendingCalls.push(outcome.pending);
        continue;
      }
      results.set(outcome.record.toolCallId, outcome.message);
      records.push(outcome.record);
      yield toolCompletedEvent(env, step, outcome.record);
    }
    for (const call of overflow) {
      const message = toolResultMessage({ toolCallId: call.id, toolName: call.name }, `Tool call limit reached; "${call.name}" was not run.`);
      results.set(call.id, message);
      records.push({ toolCallId: call.id, toolName: call.name, arguments: safeParse(call.arguments), status: "denied", error: { code: "BUDGET_EXCEEDED", message: message.content }, durationMs: 0, attempts: 0 });
    }
    // Keep tool results in the order the model requested them.
    for (const call of toolCalls) {
      const message = results.get(call.id);
      if (!message) continue;
      messages.push(message);
      toPersist.push(storedFromModel(message, undefined, citations));
    }
    if (pendingCalls.length > 0) {
      status = "awaiting_approval";
      finishReason = "tool_calls";
      yield { type: "approval.required", runId: env.runId, approvals: pendingCalls };
      env.telemetry.emit({ type: "approval.required", runId: env.runId, toolNames: pendingCalls.map((call) => call.toolName) });
      break;
    }
  }

  // 5. Persist.
  let finalId = createId("msg");
  let finalCreatedAt = env.now().toISOString();
  if (conversation) {
    const conversationId = conversation.id;
    const stored: StoredMessage[] = await storage("append", () => store.appendMessages(scope, conversationId, toPersist));
    const last = stored.at(-1);
    if (status === "completed" && last?.role === "assistant") {
      finalId = last.id;
      finalCreatedAt = last.createdAt;
    }
    if (status === "awaiting_approval") {
      const now = env.now();
      await storage("pause", () =>
        store.updateConversation(scope, conversationId, {
          pending: {
            runId: env.runId,
            createdAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + env.approvalTimeoutMs).toISOString(),
            step,
            toolCallsUsed,
            calls: pendingCalls,
          },
        }),
      );
    } else if (clearPending) {
      await storage("clear pending", () => store.updateConversation(scope, conversationId, { pending: null }));
    }
  }

  const estimatedCostUsd = estimateCost(env.pricing, env.generation.model ?? env.provider.model, usage);
  const result: RunResult = {
    runId: env.runId,
    conversationId: conversation?.id,
    status,
    content: status === "completed" ? finalContent : "",
    output,
    message: { id: finalId, role: "assistant", content: status === "completed" ? finalContent : "", createdAt: finalCreatedAt },
    sources: status === "completed" ? citations.citedIn(finalContent) : [],
    toolCalls: records,
    pendingApprovals: pendingCalls,
    usage,
    estimatedCostUsd,
    steps: step,
    finishReason,
    durationMs: Date.now() - startedAt,
  };
  yield { type: "run.completed", runId: env.runId, result };

  // 6. Post-run memory maintenance. Failures are logged and do not affect the delivered result.
  if (status === "completed" && mode.kind === "message") await rememberExchange(env, mode.message, finalContent);
  if (conversation) await maybeSummarize(env, conversation.id);
  return result;
}

function toolEnvironment(env: RunEnvironment, state: Map<string, unknown>, decisions: ReadonlyMap<string, ApprovalDecision> | undefined): ToolExecutionEnvironment {
  return {
    registry: env.registry,
    policy: env.policy,
    runId: env.runId,
    scope: env.scope,
    principal: env.principal,
    conversationId: env.conversationId,
    context: env.appContext,
    services: env.services,
    signal: env.signal,
    logger: env.logger,
    state,
    defaultTimeoutMs: env.limits.toolTimeoutMs,
    maxResultChars: env.limits.maxToolResultChars,
    approvalHandler: env.approvalHandler,
    // Pausing for a human needs somewhere to keep the paused run.
    interactiveApprovals: env.conversationId !== undefined,
    beforeToolCall: env.beforeToolCall,
    afterToolCall: env.afterToolCall,
    decisions,
  };
}

function toolCompletedEvent(env: RunEnvironment, step: number, record: ToolCallRecord): AssistantEvent {
  env.telemetry.emit({
    type: "tool.completed",
    runId: env.runId,
    toolName: record.toolName,
    toolCallId: record.toolCallId,
    status: record.status,
    durationMs: record.durationMs,
    attempts: record.attempts,
    ...(record.error ? { errorCode: record.error.code } : {}),
  });
  return {
    type: "tool.completed",
    runId: env.runId,
    step,
    toolCallId: record.toolCallId,
    toolName: record.toolName,
    status: record.status,
    ...(record.result !== undefined ? { result: record.result } : {}),
    ...(record.error ? { error: record.error } : {}),
    durationMs: record.durationMs,
  };
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

async function loadFacts(env: RunEnvironment): Promise<MemoryFact[]> {
  if (!env.memoryStore || !env.principal) return [];
  try {
    return await env.memoryStore.listFacts(env.scope, { limit: env.maxFacts });
  } catch (error) {
    env.logger.warn({ ...errorFields(error), runId: env.runId }, "could not load long-term memory; continuing without it");
    return [];
  }
}

async function knowledgeInstructions(env: RunEnvironment): Promise<KnowledgeInstructions | undefined> {
  if (!env.knowledge) return undefined;
  const { onlyFromDocuments } = env.knowledge;
  if (!env.principal || env.conversationId === undefined) return { attached: [], onlyFromDocuments };
  try {
    const attached = await env.knowledge.listDocuments({ kind: "conversation", tenantId: env.scope.tenantId, userId: env.scope.userId, conversationId: env.conversationId });
    return { attached: attached.map(({ id, name }) => ({ id, name })), onlyFromDocuments };
  } catch (error) {
    env.logger.warn({ ...errorFields(error), runId: env.runId }, "could not list attached documents; continuing without the list");
    return { attached: [], onlyFromDocuments };
  }
}

async function recall(env: RunEnvironment): Promise<SemanticMemoryHit[]> {
  if (!env.semantic || !env.principal || env.mode.kind !== "message") return [];
  try {
    return await env.semantic.memory.recall(env.scope, env.mode.message, { topK: env.semantic.topK, signal: env.signal });
  } catch (error) {
    if (env.signal.aborted) throw abortReason(env.signal);
    env.logger.warn({ ...errorFields(error), runId: env.runId }, "semantic recall failed; continuing without it");
    return [];
  }
}

async function rememberExchange(env: RunEnvironment, question: string, answer: string): Promise<void> {
  if (!env.semantic?.rememberExchanges || !env.principal || answer.trim() === "") return;
  try {
    await env.semantic.memory.remember(env.scope, [{ content: `User: ${question}\nAssistant: ${answer}`, metadata: { runId: env.runId, conversationId: env.conversationId } }]);
  } catch (error) {
    env.logger.warn({ ...errorFields(error), runId: env.runId }, "could not store exchange in semantic memory");
  }
}

const DEFAULT_SUMMARY_INSTRUCTIONS =
  "Summarise the conversation below for your future self. Keep names, facts, decisions, commitments and open questions. Use at most 200 words. Write in the third person. Output only the summary.";

async function maybeSummarize(env: RunEnvironment, conversationId: string): Promise<void> {
  const settings = env.summarize;
  if (!settings) return;
  try {
    const conversation = await env.store.getConversation(env.scope, conversationId);
    if (!conversation || conversation.pending) return;
    const since = conversation.summary?.throughSeq ?? 0;
    const unsummarised = await env.store.getMessages(env.scope, conversationId, { afterSeq: since });
    if (unsummarised.length < settings.triggerMessages) return;
    let cut = Math.max(0, unsummarised.length - settings.keepRecentMessages);
    // Never split a tool exchange across the summary boundary.
    while (cut < unsummarised.length && unsummarised[cut]?.role === "tool") cut += 1;
    while (cut > 0 && unsummarised[cut - 1]?.role === "assistant" && (unsummarised[cut - 1]?.toolCalls?.length ?? 0) > 0) cut -= 1;
    const covered = unsummarised.slice(0, cut);
    const last = covered.at(-1);
    if (!last) return;
    const transcript = covered
      .filter((message) => message.role !== "tool" || !message.isError)
      .map((message) => `${message.role === "tool" ? `tool ${message.toolName ?? ""}` : message.role}: ${withoutCitations(message)}`)
      .join("\n");
    const previous = conversation.summary?.text ? `Previous summary:\n${conversation.summary.text}\n\n` : "";
    const response = await settings.provider.generate({
      messages: [
        { role: "system", content: settings.instructions ?? DEFAULT_SUMMARY_INSTRUCTIONS },
        { role: "user", content: `${previous}Conversation:\n${transcript}` },
      ],
      maxTokens: 600,
      signal: env.signal,
    });
    const text = response.content.trim();
    if (text === "") return;
    await env.store.updateConversation(env.scope, conversationId, { summary: { text, throughSeq: last.seq } });
  } catch (error) {
    env.logger.warn({ ...errorFields(error), runId: env.runId, conversationId }, "conversation summarisation failed; history stays unsummarised");
  }
}
