import { inspect } from "node:util";
// Type-only: erased at runtime; the package is an optional peer loaded on demand.
import type * as ProvidersModule from "@assistkit/providers";
import {
  abortReason,
  anySignal,
  AssistantConfigurationError,
  AssistantError,
  BudgetExceededError,
  createId,
  deadlineSignal,
  ExecutionTimeoutError,
  isAssistantError,
  isModelProvider,
  isSafeId,
  PROTOCOL_VERSION,
  ShuttingDownError,
  ToolUserError,
  ValidationError,
  type ModelProvider,
  type ProviderCapabilities,
  type PublicAssistantConfig,
  type UiConfig,
} from "@assistkit/core";
import { z } from "zod";
import { KeyedMutex, Semaphore } from "./concurrency.js";
import { mergeConfig } from "./config/load.js";
import { redactSecrets } from "./config/redact.js";
import { resolveLimits, validateAssistantConfig, zodIssues, type ResolvedLimits } from "./config/schema.js";
import type { AssistantConfig, GenerationSettings, Hooks, ProviderConfig, RunHookContext } from "./config/types.js";
import { renderAppContext } from "./engine/instructions.js";
import { estimateTokens } from "./engine/history.js";
import { runEngine, type RunEnvironment, type RunMode } from "./engine/run.js";
import type { ChatInput, ResumeInput, RunResult } from "./engine/types.js";
import { TelemetryEmitter, type AssistantEvent, type TelemetryEvent, type TelemetryEventType } from "./events.js";
import { errorFields, silentLogger, type Logger } from "./logger.js";
import { InMemoryStore } from "./memory/in-memory.js";
import { isMemoryStore, type ConversationRecord, type ConversationStore, type CreateConversationInput, type GetMessagesOptions, type MemoryFact, type MemoryStore, type Page, type StoredMessage } from "./memory/types.js";
import type { AssistantPlugin, PluginSetupApi } from "./plugins.js";
import { scopeOf, type Principal, type Scope } from "./scope.js";
import { AssistantStream } from "./stream.js";
import { createTool } from "./tools/create.js";
import type { AfterToolCallHook, BeforeToolCallHook } from "./tools/executor.js";
import { ToolRegistry, type ToolPolicy } from "./tools/registry.js";
import type { AnyTool, AppContext, Services, ToolInfo } from "./tools/types.js";

export type AssistantState = "created" | "initializing" | "ready" | "shutting_down" | "closed";

const DEFAULT_FALLBACK = "I'm sorry, I couldn't complete that request. Please try again or rephrase it.";
const SAMPLING_KEYS = ["temperature", "maxTokens", "topP", "stop", "providerOptions"] as const;
const RUNTIME_IMMUTABLE: readonly string[] = ["plugins"];

/** Everything a run needs, built from one configuration snapshot. Runs keep the snapshot they start with. */
interface Runtime {
  readonly config: AssistantConfig;
  readonly provider: ModelProvider;
  readonly capabilities: ProviderCapabilities;
  readonly generation: GenerationSettings;
  readonly registry: ToolRegistry;
  readonly policy: ToolPolicy;
  readonly limits: ResolvedLimits;
  readonly logger: Logger;
  readonly services: Services;
  readonly hooks: {
    readonly beforeRun: readonly NonNullable<Hooks["beforeRun"]>[];
    readonly afterRun: readonly NonNullable<Hooks["afterRun"]>[];
    readonly onError: readonly NonNullable<Hooks["onError"]>[];
    readonly beforeToolCall: readonly BeforeToolCallHook[];
    readonly afterToolCall: readonly AfterToolCallHook[];
  };
  readonly semaphore: Semaphore;
}

export interface ShutdownOptions {
  /** How long in-flight runs may continue before they are aborted. Default 10000. */
  readonly timeoutMs?: number | undefined;
}

export interface ListConversationsOptions {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

function generationFrom(config: AssistantConfig): GenerationSettings {
  const fromProvider: Record<string, unknown> = {};
  if (!isModelProvider(config.provider)) {
    const providerConfig: ProviderConfig = config.provider;
    for (const key of SAMPLING_KEYS) if (providerConfig[key] !== undefined) fromProvider[key] = providerConfig[key];
  }
  return { ...(fromProvider as GenerationSettings), ...config.generation };
}

async function resolveProvider(provider: ModelProvider | ProviderConfig): Promise<ModelProvider> {
  if (isModelProvider(provider)) return provider;
  let providers: typeof ProvidersModule;
  try {
    providers = await import("@assistkit/providers");
  } catch (error) {
    throw new AssistantConfigurationError(
      `provider.type "${provider.type}" needs the @assistkit/providers package. Install it (npm install @assistkit/providers) or pass a ModelProvider instance.`,
      { cause: error },
    );
  }
  return providers.createProvider(provider);
}

function pickUi(ui: UiConfig | undefined): UiConfig {
  if (!ui) return {};
  // Built field by field (allowlist), so a future non-public field cannot leak by default.
  const out: Record<string, unknown> = {};
  const keys: readonly (keyof UiConfig)[] = [
    "title", "subtitle", "theme", "colors", "darkColors", "fontFamily", "fontSize", "radius", "position", "width", "height",
    "avatarUrl", "userAvatarUrl", "brandName", "logoUrl", "welcomeMessage", "suggestedQuestions", "inputPlaceholder", "launcherLabel", "showTimestamps",
  ];
  for (const key of keys) if (ui[key] !== undefined) out[key] = structuredClone(ui[key]);
  return out;
}

const memoryFactSchema = z.object({
  fact: z.string().trim().min(3).max(500).describe("One durable fact or preference about the user, written as a short sentence."),
});

export class Assistant<S extends Services = Services, C extends AppContext = AppContext> {
  #config: AssistantConfig<S, C>;
  #state: AssistantState = "created";
  #runtime: Runtime | undefined;
  #initPromise: Promise<void> | undefined;
  readonly #extraPlugins: AssistantPlugin[] = [];
  readonly #pluginInstructions: { plugin: string; text: string }[] = [];
  readonly #pluginServices: Services = {};
  readonly #pluginHooks: Hooks[] = [];
  readonly #pluginTools: { tool: AnyTool; source: string }[] = [];
  readonly #runtimeTools = new Map<string, AnyTool>();
  readonly #store: ConversationStore;
  readonly #memoryStore: MemoryStore | undefined;
  readonly #telemetry: TelemetryEmitter;
  readonly #locks = new KeyedMutex();
  readonly #inflight = new Set<AbortController>();
  #drained: (() => void) | undefined;

  constructor(config: AssistantConfig<S, C>) {
    validateAssistantConfig(config);
    this.#config = config;
    this.#store = config.memory?.store ?? new InMemoryStore();
    const longTerm = config.memory?.longTerm;
    if (longTerm?.enabled === true) {
      this.#memoryStore = longTerm.store ?? (isMemoryStore(this.#store) ? this.#store : new InMemoryStore());
    }
    this.#telemetry = new TelemetryEmitter(() => this.#runtime?.logger ?? config.logger ?? silentLogger);
    const onEvent = config.observability?.onEvent;
    if (onEvent) this.#telemetry.on("*", onEvent);
    // Validate tool definitions eagerly so mistakes surface at construction.
    this.#buildRegistry(config);
  }

  get name(): string {
    return this.#config.name;
  }

  get state(): AssistantState {
    return this.#state;
  }

  /** Installs a plugin. Only before `initialize()`. */
  use(plugin: AssistantPlugin): this {
    if (this.#state !== "created") throw new AssistantConfigurationError("Plugins must be installed before initialize().");
    this.#extraPlugins.push(plugin);
    return this;
  }

  /** Resolves the provider, sets up plugins and prepares storage. Safe to call more than once. */
  initialize(): Promise<this> {
    if (this.#state === "shutting_down" || this.#state === "closed") return Promise.reject(new ShuttingDownError());
    this.#initPromise ??= this.#initialize().catch((error: unknown) => {
      this.#initPromise = undefined;
      this.#state = "created";
      throw error;
    });
    return this.#initPromise.then(() => this);
  }

  async #initialize(): Promise<void> {
    this.#state = "initializing";
    const config = this.#config;
    const logger = config.logger ?? silentLogger;
    for (const plugin of [...(config.plugins ?? []), ...this.#extraPlugins]) await this.#installPlugin(plugin, logger);
    await this.#store.initialize?.();
    if (this.#memoryStore && this.#memoryStore !== (this.#store as unknown)) await this.#memoryStore.initialize?.();
    this.#runtime = await this.#buildRuntime(config);
    this.#state = "ready";
    logger.info({ assistant: config.name, provider: this.#runtime.provider.name, model: this.#runtime.provider.model, tools: this.#runtime.registry.names() }, "assistant ready");
  }

  async #installPlugin(plugin: AssistantPlugin, logger: Logger): Promise<void> {
    const source = `plugin:${plugin.name}`;
    for (const tool of plugin.tools ?? []) this.#pluginTools.push({ tool, source });
    if (plugin.instructions) this.#pluginInstructions.push({ plugin: plugin.name, text: plugin.instructions });
    if (plugin.services) this.#addServices(plugin.services, source);
    if (plugin.hooks) this.#pluginHooks.push(plugin.hooks);
    const api: PluginSetupApi = {
      assistantName: this.#config.name,
      logger: logger.child ? logger.child({ plugin: plugin.name }) : logger,
      registerTool: (tool) => {
        this.#pluginTools.push({ tool, source });
      },
      addInstructions: (text) => {
        this.#pluginInstructions.push({ plugin: plugin.name, text });
      },
      provideServices: (services) => this.#addServices(services, source),
    };
    try {
      await plugin.setup?.(api);
    } catch (error) {
      throw new AssistantConfigurationError(`Plugin "${plugin.name}" failed to set up.`, { cause: error });
    }
  }

  #addServices(services: Services, source: string): void {
    for (const [key, value] of Object.entries(services)) {
      if (key in this.#pluginServices || (this.#config.services && key in this.#config.services)) {
        throw new AssistantConfigurationError(`Service "${key}" from ${source} collides with an existing service.`);
      }
      this.#pluginServices[key] = value;
    }
  }

  #buildRegistry(config: AssistantConfig<S, C>): ToolRegistry {
    const registry = new ToolRegistry();
    for (const tool of config.tools ?? []) registry.register(tool, "config");
    for (const { tool, source } of this.#pluginTools) registry.register(tool, source);
    for (const tool of this.#runtimeTools.values()) registry.register(tool, "runtime");
    if (this.#memoryStore && config.memory?.longTerm?.tool !== false && !registry.has("save_user_memory")) {
      registry.register(this.#memoryTool(this.#memoryStore), "memory");
    }
    return registry;
  }

  #memoryTool(store: MemoryStore): AnyTool {
    return createTool({
      name: "save_user_memory",
      description:
        "Save a durable fact about the current user (a preference, their name, an important detail) for future conversations. Never save passwords, payment data or other secrets.",
      parameters: memoryFactSchema,
      execute: async ({ fact }, ctx) => {
        // Anonymous callers share one scope, so their facts could leak to each other.
        if (!ctx.principal) throw new ToolUserError("Memory is not available for anonymous users.");
        await store.addFact(ctx.scope, { content: fact, metadata: { conversationId: ctx.conversationId } });
        return "Saved.";
      },
    });
  }

  async #buildRuntime(config: AssistantConfig<S, C>): Promise<Runtime> {
    const provider = await resolveProvider(config.provider);
    const generation = generationFrom(config);
    const capabilities = provider.capabilities(generation.model ?? provider.model);
    const registry = this.#buildRegistry(config);
    const policy: ToolPolicy = {
      permissions: config.toolPolicy?.permissions ?? {},
      allowExecution: config.toolPolicy?.allowExecution ?? true,
      allowSideEffects: config.toolPolicy?.allowSideEffects ?? true,
    };
    if (!capabilities.tools && registry.definitions(policy).length > 0) {
      throw new AssistantConfigurationError(
        `Model "${generation.model ?? provider.model}" (${provider.name}) does not support tool calling, but tools are registered. Use a tool-capable model, disable the tools, or override provider.capabilities.tools.`,
      );
    }
    const limits = resolveLimits(config);
    const hookSets: Hooks[] = [...this.#pluginHooks, ...(config.hooks ? [config.hooks] : [])];
    const collect = <K extends keyof Hooks>(key: K): NonNullable<Hooks[K]>[] =>
      hookSets.map((hooks) => hooks[key]).filter((hook): hook is NonNullable<Hooks[K]> => typeof hook === "function");
    return {
      config,
      provider,
      capabilities,
      generation,
      registry,
      policy,
      limits,
      logger: config.logger ?? silentLogger,
      services: { ...this.#pluginServices, ...config.services },
      hooks: {
        beforeRun: collect("beforeRun"),
        afterRun: collect("afterRun"),
        onError: collect("onError"),
        beforeToolCall: collect("beforeToolCall"),
        afterToolCall: collect("afterToolCall"),
      },
      semaphore: this.#runtime?.semaphore.limit === limits.maxConcurrentRuns ? this.#runtime.semaphore : new Semaphore(limits.maxConcurrentRuns),
    };
  }

  async #ready(): Promise<Runtime> {
    if (this.#state === "shutting_down" || this.#state === "closed") throw new ShuttingDownError();
    if (!this.#runtime) await this.initialize();
    if (!this.#runtime) throw new AssistantError("Assistant failed to initialize.");
    return this.#runtime;
  }

  /** Sends a message and waits for the final answer. */
  async chat<T = unknown>(input: ChatInput<T>): Promise<RunResult<T>> {
    return this.#startRun<T>(input, false).result();
  }

  /** Sends a message and streams events. See AssistantStream. */
  stream<T = unknown>(input: ChatInput<T>): AssistantStream<T> {
    return this.#startRun<T>(input, true);
  }

  /** Continues a run paused for approval, applying the user's decisions. */
  resumeWithApprovals(input: ResumeInput & { readonly stream?: boolean | undefined }): AssistantStream {
    const runId = createId("run");
    const controller = new AbortController();
    const decisions = new Map(input.decisions.map((decision) => [decision.toolCallId, { approved: decision.approved, reason: decision.reason }]));
    return new AssistantStream(runId, controller, () =>
      this.#run(
        {
          message: "",
          conversationId: input.conversationId,
          principal: input.principal,
          clientContext: input.clientContext,
          context: input.context,
          signal: input.signal,
        },
        { kind: "resume", decisions },
        input.stream !== false,
        runId,
        controller,
      ),
    );
  }

  #startRun<T>(input: ChatInput<T>, streaming: boolean): AssistantStream<T> {
    const runId = createId("run");
    const controller = new AbortController();
    return new AssistantStream<T>(runId, controller, () =>
      this.#run(input, { kind: "message", message: input.message, metadata: input.metadata }, streaming, runId, controller) as AsyncGenerator<
        AssistantEvent,
        RunResult<T>
      >,
    );
  }

  async *#run(input: ChatInput, mode: RunMode, streaming: boolean, runId: string, controller: AbortController): AsyncGenerator<AssistantEvent, RunResult> {
    const runtime = await this.#ready();
    const { config, limits } = runtime;
    if (mode.kind === "message") this.#validateMessage(mode.message, limits);
    if (input.conversationId !== undefined && !isSafeId(input.conversationId)) {
      throw new ValidationError("conversationId must be 1-128 characters: letters, digits, _ and -.", { issues: [{ path: "conversationId", message: "Invalid id" }] });
    }
    const depth = input.depth ?? 0;
    if (depth > limits.maxDepth) throw new BudgetExceededError(`Delegation depth ${depth} exceeds the limit of ${limits.maxDepth}.`, { budget: "depth", limit: limits.maxDepth });
    const scope = scopeOf(input.principal, config.defaultTenantId);

    const release = runtime.semaphore.acquire();
    const deadline = deadlineSignal(limits.maxDurationMs, () => new ExecutionTimeoutError(`The run exceeded ${limits.maxDurationMs} ms.`, { timeoutMs: limits.maxDurationMs }));
    const signal = anySignal(input.signal, controller.signal, deadline.signal) ?? controller.signal;
    this.#inflight.add(controller);
    const hookContext: RunHookContext = { runId, scope, principal: input.principal, conversationId: input.conversationId, message: mode.kind === "message" ? mode.message : "" };
    const startedAt = Date.now();
    let unlock: (() => void) | undefined;
    this.#telemetry.emit({ type: "run.started", runId, conversationId: input.conversationId, scope });
    try {
      for (const hook of runtime.hooks.beforeRun) await hook(hookContext);
      if (input.conversationId !== undefined) {
        unlock = await this.#locks.acquire(`${scope.tenantId}\u0000${scope.userId}\u0000${input.conversationId}`, signal);
      }
      const appContext = await this.#resolveContext(runtime, input, scope);
      const memory = config.memory;
      const summarize = memory?.summarize?.enabled === true ? memory.summarize : undefined;
      const env: RunEnvironment = {
        runId,
        mode,
        conversationId: input.conversationId,
        scope,
        principal: input.principal,
        provider: runtime.provider,
        capabilities: runtime.capabilities,
        generation: { ...runtime.generation, ...input.generation },
        registry: runtime.registry,
        policy: runtime.policy,
        limits,
        identity: { name: config.name, description: config.description, instructions: config.instructions },
        behavior: config.behavior ?? {},
        instructionBuilder: config.instructionBuilder,
        pluginInstructions: this.#pluginInstructions,
        extraInstructions: input.instructions,
        store: this.#store,
        memoryStore: this.#memoryStore,
        maxFacts: memory?.longTerm?.maxFacts ?? 20,
        semantic: memory?.semantic
          ? { memory: memory.semantic.memory, topK: memory.semantic.topK ?? 3, rememberExchanges: memory.semantic.rememberExchanges ?? true }
          : undefined,
        history: {
          maxMessages: memory?.maxMessages ?? 50,
          maxTokens: memory?.maxHistoryTokens ?? 8_000,
          countTokens: memory?.countTokens ?? estimateTokens,
        },
        summarize: summarize
          ? {
              triggerMessages: summarize.triggerMessages ?? 40,
              keepRecentMessages: summarize.keepRecentMessages ?? 10,
              provider: summarize.provider ?? runtime.provider,
              instructions: summarize.instructions,
            }
          : undefined,
        services: runtime.services,
        appContext: appContext.context,
        renderedContext: appContext.rendered,
        logger: runtime.logger.child ? runtime.logger.child({ runId }) : runtime.logger,
        telemetry: this.#telemetry,
        logContent: config.observability?.logContent === true,
        pricing: config.observability?.pricing,
        beforeToolCall: runtime.hooks.beforeToolCall,
        afterToolCall: runtime.hooks.afterToolCall,
        approvalHandler: config.approvals?.handler,
        approvalTimeoutMs: config.approvals?.timeoutMs ?? 15 * 60_000,
        streaming,
        signal,
        outputSchema: input.output,
        fallbackMessage: config.behavior?.fallbackMessage ?? DEFAULT_FALLBACK,
        now: () => new Date(),
      };
      const result = yield* runEngine(env);
      for (const hook of runtime.hooks.afterRun) await hook(hookContext, { content: result.content, status: result.status });
      this.#telemetry.emit({
        type: "run.completed",
        runId,
        durationMs: Date.now() - startedAt,
        steps: result.steps,
        toolCalls: result.toolCalls.length,
        usage: result.usage,
        estimatedCostUsd: result.estimatedCostUsd,
        status: result.status,
        finishReason: result.finishReason,
      });
      return result;
    } catch (error) {
      const normalized = signal.aborted ? abortReason(signal) : error;
      const assistantError = isAssistantError(normalized)
        ? normalized
        : new AssistantError("The run failed unexpectedly.", { code: "INTERNAL_ERROR", cause: normalized });
      for (const hook of runtime.hooks.onError) {
        try {
          await hook(hookContext, assistantError);
        } catch (hookError) {
          runtime.logger.error({ ...errorFields(hookError), runId }, "onError hook threw");
        }
      }
      const level = assistantError.code === "ABORTED" || assistantError.expose ? "info" : "error";
      runtime.logger[level]({ ...errorFields(assistantError), runId }, "run failed");
      this.#telemetry.emit({ type: "run.failed", runId, durationMs: Date.now() - startedAt, code: assistantError.code, message: assistantError.message });
      throw assistantError;
    } finally {
      unlock?.();
      deadline.clear();
      release();
      this.#inflight.delete(controller);
      if (this.#inflight.size === 0) this.#drained?.();
    }
  }

  #validateMessage(message: unknown, limits: ResolvedLimits): void {
    if (typeof message !== "string" || message.trim() === "") {
      throw new ValidationError("message must be a non-empty string.", { issues: [{ path: "message", message: "Required" }] });
    }
    if (message.length > limits.maxInputChars) {
      throw new ValidationError(`message is longer than ${limits.maxInputChars} characters.`, {
        issues: [{ path: "message", message: `Too long (max ${limits.maxInputChars})` }],
      });
    }
  }

  async #resolveContext(runtime: Runtime, input: ChatInput, scope: Scope): Promise<{ context: AppContext; rendered: string | undefined }> {
    const settings = runtime.config.context;
    let context: AppContext;
    if (input.context) {
      context = input.context;
    } else {
      let clientContext: Record<string, unknown> | undefined;
      if (input.clientContext !== undefined) {
        if (!settings?.clientSchema) {
          runtime.logger.debug({}, "client context discarded: no context.clientSchema configured");
        } else {
          const parsed = await settings.clientSchema.safeParseAsync(input.clientContext);
          if (!parsed.success) throw new ValidationError("Invalid client context.", { issues: zodIssues(parsed.error) });
          clientContext = parsed.data;
        }
      }
      context = settings?.resolve
        ? await settings.resolve({ principal: input.principal, scope, clientContext, conversationId: input.conversationId })
        : (clientContext ?? {});
    }
    const rendered = renderAppContext(context, { expose: settings?.expose, render: settings?.render ? (value) => settings.render?.(value) : undefined, maxChars: settings?.maxChars ?? 4_000 });
    return { context, rendered };
  }

  /** Tool management. Changes apply to runs that start afterwards. */
  readonly tools = {
    register: (tool: AnyTool<S, C>): void => {
      if (this.#runtimeTools.has(tool.name)) throw new AssistantConfigurationError(`Tool "${tool.name}" is already registered.`);
      this.#runtimeTools.set(tool.name, tool);
      try {
        this.#rebuildRegistry();
      } catch (error) {
        this.#runtimeTools.delete(tool.name);
        throw error;
      }
    },
    unregister: (name: string): boolean => {
      const removed = this.#runtimeTools.delete(name);
      if (removed) this.#rebuildRegistry();
      return removed;
    },
    list: (): ToolInfo[] => {
      const registry = this.#runtime?.registry ?? this.#buildRegistry(this.#config);
      return registry.list(this.#runtime?.policy ?? { permissions: this.#config.toolPolicy?.permissions ?? {}, allowExecution: this.#config.toolPolicy?.allowExecution ?? true, allowSideEffects: this.#config.toolPolicy?.allowSideEffects ?? true });
    },
    has: (name: string): boolean => (this.#runtime?.registry ?? this.#buildRegistry(this.#config)).has(name),
  };

  #rebuildRegistry(): void {
    const registry = this.#buildRegistry(this.#config);
    if (this.#runtime) this.#runtime = { ...this.#runtime, registry };
  }

  /** Conversation management, always scoped to the principal. Every method reports errors by rejecting. */
  readonly conversations = {
    create: (principal: Principal | undefined, input?: CreateConversationInput): Promise<ConversationRecord> =>
      this.#scoped(principal, (scope) => {
        if (input?.id !== undefined && !isSafeId(input.id)) throw new ValidationError("Invalid conversation id.");
        return this.#store.createConversation(scope, input);
      }),
    get: (principal: Principal | undefined, id: string): Promise<ConversationRecord | null> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.getConversation(scope, id) : Promise.resolve(null))),
    list: (principal: Principal | undefined, options: ListConversationsOptions = {}): Promise<Page<ConversationRecord>> =>
      this.#scoped(principal, (scope) => this.#store.listConversations(scope, { limit: Math.min(Math.max(options.limit ?? 20, 1), 100), cursor: options.cursor })),
    messages: (principal: Principal | undefined, id: string, options?: GetMessagesOptions): Promise<StoredMessage[]> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.getMessages(scope, id, options) : Promise.resolve([]))),
    rename: (principal: Principal | undefined, id: string, title: string): Promise<ConversationRecord | null> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.updateConversation(scope, id, { title }) : Promise.resolve(null))),
    delete: (principal: Principal | undefined, id: string): Promise<boolean> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.deleteConversation(scope, id) : Promise.resolve(false))),
    clear: (principal: Principal | undefined, id: string): Promise<void> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.clearMessages(scope, id) : Promise.resolve())),
  };

  /** Long-term memory management. Requires `memory.longTerm.enabled`. Every method reports errors by rejecting. */
  readonly memory = {
    remember: (principal: Principal, content: string): Promise<MemoryFact> => this.#scoped(principal, (scope) => this.#requireMemory().addFact(scope, { content })),
    list: (principal: Principal, limit?: number): Promise<MemoryFact[]> => this.#scoped(principal, (scope) => this.#requireMemory().listFacts(scope, { limit })),
    forget: (principal: Principal, id: string): Promise<boolean> => this.#scoped(principal, (scope) => this.#requireMemory().deleteFact(scope, id)),
    clear: (principal: Principal): Promise<void> => this.#scoped(principal, (scope) => this.#requireMemory().clearFacts(scope)),
  };

  #requireMemory(): MemoryStore {
    if (!this.#memoryStore) throw new AssistantConfigurationError("Long-term memory is disabled. Set memory.longTerm.enabled to true.");
    return this.#memoryStore;
  }

  /** Resolves the scope and runs `action`, turning synchronous throws (invalid principal or id) into rejections. */
  #scoped<T>(principal: Principal | undefined, action: (scope: Scope) => Promise<T>): Promise<T> {
    try {
      return action(this.#scope(principal));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #scope(principal: Principal | undefined): Scope {
    return scopeOf(principal, this.#config.defaultTenantId);
  }

  /** The configured logger (a silent one by default). Integrations log through it. */
  get logger(): Logger {
    return this.#config.logger ?? silentLogger;
  }

  /** Subscribes to telemetry events. Returns an unsubscribe function. */
  on<T extends TelemetryEventType | "*">(type: T, listener: (event: T extends "*" ? TelemetryEvent : Extract<TelemetryEvent, { type: T }>) => void): () => void {
    return this.#telemetry.on(type, listener);
  }

  /** The configuration with secrets redacted and instances summarised. Safe to log. */
  getConfig(): Record<string, unknown> {
    return redactSecrets(this.#config) as Record<string, unknown>;
  }

  /** The browser-safe configuration served by `/config`. Built from an allowlist. */
  getPublicConfig(features: { anonymousSessions?: boolean } = {}): PublicAssistantConfig {
    const registry = this.#runtime?.registry ?? this.#buildRegistry(this.#config);
    const policy = this.#runtime?.policy ?? {
      permissions: this.#config.toolPolicy?.permissions ?? {},
      allowExecution: this.#config.toolPolicy?.allowExecution ?? true,
      allowSideEffects: this.#config.toolPolicy?.allowSideEffects ?? true,
    };
    return {
      protocolVersion: PROTOCOL_VERSION,
      name: this.#config.name,
      ...(this.#config.description !== undefined ? { description: this.#config.description } : {}),
      streaming: this.#config.streaming?.enabled ?? true,
      ui: pickUi(this.#config.ui),
      features: {
        conversations: true,
        anonymousSessions: features.anonymousSessions === true,
        approvals: registry.list(policy).some((tool) => tool.permission === "approval"),
      },
    };
  }

  /**
   * Validates and applies a partial configuration. Runs already in progress keep their snapshot.
   * `plugins` and `memory` stores cannot change at runtime.
   */
  async updateConfig(patch: Partial<AssistantConfig<S, C>>): Promise<void> {
    for (const key of RUNTIME_IMMUTABLE) {
      if (key in patch) throw new AssistantConfigurationError(`"${key}" cannot be changed at runtime. Create a new assistant instead.`);
    }
    if (patch.memory?.store !== undefined || patch.memory?.longTerm?.store !== undefined) {
      throw new AssistantConfigurationError("Memory stores cannot be changed at runtime. Create a new assistant instead.");
    }
    const next = mergeConfig(this.#config as unknown as Record<string, unknown>, patch as Record<string, unknown>) as unknown as AssistantConfig<S, C>;
    validateAssistantConfig(next);
    if (this.#runtime) {
      const runtime = await this.#buildRuntime(next);
      this.#config = next;
      this.#runtime = runtime;
    } else {
      this.#buildRegistry(next);
      this.#config = next;
    }
  }

  /** Number of runs in progress. */
  get activeRuns(): number {
    return this.#inflight.size;
  }

  /**
   * Stops accepting runs, waits up to `timeoutMs` for in-flight runs, aborts the rest, then
   * tears down plugins and closes stores.
   */
  async shutdown(options: ShutdownOptions = {}): Promise<void> {
    if (this.#state === "closed" || this.#state === "shutting_down") return;
    this.#state = "shutting_down";
    const timeoutMs = options.timeoutMs ?? 10_000;
    if (this.#inflight.size > 0) {
      const drained = new Promise<void>((resolve) => {
        this.#drained = resolve;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([drained, new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
      clearTimeout(timer);
      if (this.#inflight.size > 0) {
        for (const controller of this.#inflight) controller.abort(new ShuttingDownError());
        await Promise.race([drained, new Promise<void>((resolve) => (timer = setTimeout(resolve, 1_000)))]);
        clearTimeout(timer);
      }
    }
    const logger = this.#runtime?.logger ?? silentLogger;
    const plugins = [...(this.#config.plugins ?? []), ...this.#extraPlugins].reverse();
    const failures: unknown[] = [];
    for (const plugin of plugins) {
      try {
        await plugin.teardown?.();
      } catch (error) {
        failures.push(error);
        logger.error({ ...errorFields(error), plugin: plugin.name }, "plugin teardown failed");
      }
    }
    try {
      await this.#store.close?.();
      if (this.#memoryStore && this.#memoryStore !== (this.#store as unknown)) await this.#memoryStore.close?.();
    } catch (error) {
      failures.push(error);
      logger.error(errorFields(error), "closing a store failed");
    }
    this.#telemetry.clear();
    this.#state = "closed";
    if (failures.length > 0) throw new AggregateError(failures, "Assistant shutdown completed with errors.");
  }

  [inspect.custom](): string {
    return `Assistant ${inspect(this.getConfig(), { depth: 4 })}`;
  }

  toJSON(): Record<string, unknown> {
    return this.getConfig();
  }
}

/** Creates an assistant. Configuration is validated immediately; call `initialize()` before serving traffic. */
export function createAssistant<S extends Services = Services, C extends AppContext = AppContext>(config: AssistantConfig<S, C>): Assistant<S, C> {
  return new Assistant(config);
}

