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
  ConflictError,
  ForbiddenError,
  isAssistantError,
  isModelProvider,
  isSafeId,
  NotFoundError,
  OverloadedError,
  PayloadTooLargeError,
  PROTOCOL_VERSION,
  raceAbort,
  ShuttingDownError,
  throwIfAborted,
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
import { redactDocuments, sourcesFromMetadata } from "./knowledge/citations.js";
import { knowledgeTools } from "./knowledge/tools.js";
import type { ConversationNamespace, DocumentFile, DocumentRecord, KnowledgeBase, UploadPolicy } from "./knowledge/types.js";
import { InMemoryStore } from "./memory/in-memory.js";
import { isMemoryStore, type ConversationRecord, type ConversationStore, type CreateConversationInput, type GetMessagesOptions, type MemoryFact, type MemoryStore, type Page, type StoredMessage } from "./memory/types.js";
import type { AssistantPlugin, PluginSetupApi } from "./plugins.js";
import { WindowLimiter } from "./rate-limit.js";
import { cut } from "./text.js";
import { scopeOf, type Principal, type Scope } from "./scope.js";
import { AssistantStream } from "./stream.js";
import { createTool } from "./tools/create.js";
import type { AfterToolCallHook, BeforeToolCallHook } from "./tools/executor.js";
import { ToolRegistry, type ToolPolicy } from "./tools/registry.js";
import type { AnyTool, AppContext, Services, ToolInfo } from "./tools/types.js";

export type AssistantState = "created" | "initializing" | "ready" | "shutting_down" | "closed";

const DEFAULT_FALLBACK = "I'm sorry, I couldn't complete that request. Please try again or rephrase it.";
const SAMPLING_KEYS = ["temperature", "maxTokens", "topP", "stop", "providerOptions"] as const;
const RUNTIME_IMMUTABLE: readonly string[] = ["plugins", "knowledge"];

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

export interface UploadDocumentInput {
  /** File name with its extension. Shown to the user and the model. */
  readonly name: string;
  /**
   * The file's bytes, or a function that reads them once the upload has been authorized. The signal is aborted
   * when the upload is cancelled, takes longer than `uploads.readTimeoutMs`, or the assistant shuts down.
   */
  readonly data: Uint8Array | ((maxBytes: number, signal: AbortSignal) => Promise<Uint8Array>);
  readonly signal?: AbortSignal | undefined;
}

/** Base name without control or bidirectional formatting characters, which could disguise a file name. */
function cleanFileName(name: unknown): string {
  const base = typeof name === "string" ? (name.split(/[/\\]/).at(-1) ?? "") : "";
  // eslint-disable-next-line no-control-regex -- removing control characters is the point.
  const cleaned = base.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if (cleaned === "" || cleaned.length > 255) throw new ValidationError("A file name of 1-255 characters is required.", { issues: [{ path: "name", message: "Invalid file name" }] });
  return cleaned;
}

/** Reads and writes of the history per deleted document, before giving up on a conversation others keep changing. */
const MAX_REDACTIONS = 5;
const READ_TIMEOUT_MS = 60_000;

class UploadTimeoutError extends AssistantError {
  constructor() {
    super("The file took too long to arrive. Try again with a faster connection or a smaller file.", { code: "EXECUTION_TIMEOUT", status: 408, retryable: true, expose: true });
  }
}

/** Reads the file, giving up in time even if the function ignores its signal: a stalled client must not hold a place. */
async function readUpload(read: (maxBytes: number, signal: AbortSignal) => Promise<Uint8Array>, policy: UploadPolicy, signal: AbortSignal): Promise<Uint8Array> {
  throwIfAborted(signal);
  const deadline = deadlineSignal(policy.readTimeoutMs ?? READ_TIMEOUT_MS, () => new UploadTimeoutError());
  const combined = anySignal(signal, deadline.signal) ?? deadline.signal;
  try {
    return await raceAbort(read(policy.maxFileBytes, combined), combined);
  } finally {
    deadline.clear();
  }
}

/** Held by whatever changes the messages of a conversation. */
function conversationLock(scope: Scope, conversationId: string): string {
  return `${scope.tenantId}\u0000${scope.userId}\u0000${conversationId}`;
}

const memoryFactSchema = z.object({
  fact: z.string().trim().min(3).max(500).describe("One durable fact or preference about the user, written as a short sentence."),
});

export class Assistant<S extends Services = Services, C extends AppContext = AppContext> {
  #config: AssistantConfig<S, C>;
  #state: AssistantState = "created";
  #runtime: Runtime | undefined;
  #initPromise: Promise<void> | undefined;
  /** Stops an initialization in progress. */
  #starting: AbortController | undefined;
  readonly #extraPlugins: AssistantPlugin[] = [];
  readonly #pluginInstructions: { plugin: string; text: string }[] = [];
  #pluginServices: Services = {};
  readonly #pluginHooks: Hooks[] = [];
  readonly #pluginTools: { tool: AnyTool; source: string }[] = [];
  readonly #runtimeTools = new Map<string, AnyTool>();
  readonly #store: ConversationStore;
  readonly #memoryStore: MemoryStore | undefined;
  readonly #knowledge: KnowledgeBase | undefined;
  readonly #telemetry: TelemetryEmitter;
  readonly #locks = new KeyedMutex();
  readonly #inflight = new Set<AbortController>();
  /** Uploads being read or indexed, which hold their file in memory. */
  #activeUploads = 0;
  readonly #uploadLimiter: WindowLimiter | undefined;
  #drained: (() => void) | undefined;

  constructor(config: AssistantConfig<S, C>) {
    validateAssistantConfig(config);
    this.#config = config;
    this.#store = config.memory?.store ?? new InMemoryStore();
    this.#knowledge = config.knowledge;
    const uploadLimit = config.knowledge?.uploads?.rateLimit;
    if (uploadLimit) this.#uploadLimiter = new WindowLimiter(uploadLimit.max, uploadLimit.windowMs);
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
    if (!this.#initPromise) {
      const starting = new AbortController();
      this.#starting = starting;
      this.#state = "initializing";
      this.#initPromise = this.#initialize(starting.signal)
        .catch((error: unknown) => {
          this.#initPromise = undefined;
          // Plugins are set up again on the next attempt.
          this.#pluginTools.length = 0;
          this.#pluginInstructions.length = 0;
          this.#pluginHooks.length = 0;
          this.#pluginServices = {};
          this.#runtime = undefined;
          // A shutdown that started in the meantime decides the state.
          if (!starting.signal.aborted) this.#state = "created";
          throw error;
        })
        .finally(() => {
          this.#starting = undefined;
        });
    }
    return this.#initPromise.then(() => this);
  }

  async #initialize(signal: AbortSignal): Promise<void> {
    const config = this.#config;
    const logger = config.logger ?? silentLogger;
    for (const plugin of [...(config.plugins ?? []), ...this.#extraPlugins]) {
      await this.#installPlugin(plugin, logger);
      throwIfAborted(signal);
    }
    await this.#store.initialize?.();
    if (this.#memoryStore && this.#memoryStore !== (this.#store as unknown)) await this.#memoryStore.initialize?.();
    this.#runtime = await this.#buildRuntime(config);
    throwIfAborted(signal);
    // Last: indexing may take a while and call a paid API, so configuration errors surface first.
    await this.#knowledge?.initialize?.({ logger, signal });
    throwIfAborted(signal);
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
    if (this.#knowledge) for (const tool of knowledgeTools(this.#knowledge, resolveLimits(config).maxToolResultChars)) registry.register(tool, "knowledge");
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
    // `#runtime` exists before initialize() finishes, so the state decides.
    if (this.#state !== "ready") await this.initialize();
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
        unlock = await this.#locks.acquire(conversationLock(scope, input.conversationId), signal);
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
        knowledge: this.#knowledge,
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
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#deleteConversation(scope, id) : Promise.resolve(false))),
    clear: (principal: Principal | undefined, id: string): Promise<void> =>
      this.#scoped(principal, (scope) => (isSafeId(id) ? this.#store.clearMessages(scope, id) : Promise.resolve())),
  };

  async #deleteConversation(scope: Scope, id: string): Promise<boolean> {
    const namespace: ConversationNamespace = { kind: "conversation", tenantId: scope.tenantId, userId: scope.userId, conversationId: id };
    // Documents first: if that fails, the conversation is still there and the delete can be repeated.
    await this.#knowledge?.deleteConversation(namespace);
    const deleted = await this.#store.deleteConversation(scope, id);
    // Again, for an upload that finished in between. One that finishes later finds no conversation and
    // removes its own document.
    if (deleted) await this.#knowledge?.deleteConversation(namespace);
    return deleted;
  }

  /**
   * Documents a user attached to a conversation. Requires `knowledge` with uploads enabled. Every method
   * reports errors by rejecting.
   */
  readonly documents = {
    /** Whether `knowledge` can hold uploads at all. Stays true while uploads are turned off. */
    supported: (): boolean => this.#knowledge?.uploads !== undefined,
    /** Whether new files are accepted now. False when the check itself fails, which is logged. */
    uploadsEnabled: async (): Promise<boolean> => {
      const policy = this.#knowledge?.uploads;
      if (!policy) return false;
      try {
        // Only a clear yes counts: a setting that is missing or misspelt must not open uploads.
        if (!policy.enabled) return true;
        const answer: unknown = await policy.enabled();
        return answer === true;
      } catch (error) {
        this.logger.error(errorFields(error), "checking whether uploads are enabled failed; uploads are refused");
        return false;
      }
    },
    /** Indexes a file for one conversation, creating the conversation when it does not exist yet. */
    upload: (principal: Principal, conversationId: string, input: UploadDocumentInput): Promise<DocumentRecord> => this.#uploadDocument(principal, conversationId, input),
    list: async (principal: Principal, conversationId: string): Promise<readonly DocumentRecord[]> => {
      const { knowledge } = this.#requireUploads();
      await this.#ready();
      return knowledge.listDocuments(this.#documentNamespace(principal, conversationId));
    },
    delete: async (principal: Principal, conversationId: string, documentId: string): Promise<boolean> => {
      const { knowledge } = this.#requireUploads();
      await this.#ready();
      const namespace = this.#documentNamespace(principal, conversationId);
      if (!isSafeId(documentId)) return false;
      const deleted = await knowledge.deleteDocument(namespace, documentId);
      // Predefined documents can be cited here too, but are not the user's to delete.
      if (!deleted && (await knowledge.read({ tenantId: namespace.tenantId }, documentId, { from: 0, maxChars: 1 }))) return false;
      // Also when the document is already gone, so that a delete that failed halfway can be repeated.
      const redacted = await this.#redactHistory(namespace, documentId);
      return deleted || redacted;
    },
    /**
     * The file as the user sent it, if `uploads.fileStore` keeps files; null otherwise. No HTTP route serves it.
     * If you add one, send it as an attachment with `X-Content-Type-Options: nosniff`: the content is untrusted.
     */
    file: async (principal: Principal, conversationId: string, documentId: string): Promise<DocumentFile | null> => {
      const { knowledge } = this.#requireUploads();
      await this.#ready();
      const namespace = this.#documentNamespace(principal, conversationId);
      return isSafeId(documentId) ? ((await knowledge.getFile?.(namespace, documentId)) ?? null) : null;
    },
  };

  /** Takes a deleted document's passages out of the saved messages. True when there were any. */
  async #redactHistory(namespace: ConversationNamespace, documentId: string): Promise<boolean> {
    const { tenantId, userId, conversationId } = namespace;
    const store = this.#store;
    if (!store.updateMessages) {
      this.logger.warn({ conversationId }, "the conversation store cannot update messages; passages of a deleted document stay in the history");
      return false;
    }
    const scope: Scope = { tenantId, userId };
    // Waits for a run in progress, which may still save passages it found before the delete.
    const release = await this.#locks.acquire(conversationLock(scope, conversationId));
    try {
      let changed = false;
      for (let attempt = 0; attempt < MAX_REDACTIONS; attempt += 1) {
        const messages = await store.getMessages(scope, conversationId);
        // Another server may delete a document of this conversation at the same time, and one write can undo the
        // other. So whoever wrote reads again, and also looks for documents that are gone in the meantime.
        const deleted = attempt === 0 ? new Set([documentId]) : new Set([documentId, ...(await this.#missingDocuments(namespace, messages))]);
        const updates = redactDocuments(messages, deleted);
        const summary = (await store.getConversation(scope, conversationId))?.summary;
        // Messages that the summary covers but the store no longer keeps may have quoted the document.
        const forgotten = (messages[0]?.seq ?? Infinity) > 1;
        // The summary first: a repeated delete finds nothing left to redact once the messages are updated.
        if (summary && (forgotten || updates.some((update) => update.seq <= summary.throughSeq))) {
          await store.updateConversation(scope, conversationId, { summary: null });
          changed = true;
        }
        if (updates.length === 0) return changed;
        await store.updateMessages(scope, conversationId, updates);
        changed = true;
      }
      throw new ConflictError("The conversation is being changed elsewhere. Try to delete the document again.");
    } finally {
      release();
    }
  }

  /** Documents quoted in the messages that no longer exist. */
  async #missingDocuments(namespace: ConversationNamespace, messages: readonly StoredMessage[]): Promise<string[]> {
    const knowledge = this.#knowledge;
    if (!knowledge) return [];
    const attached = new Set((await knowledge.listDocuments(namespace)).map((document) => document.id));
    const others = [...new Set(messages.flatMap((message) => sourcesFromMetadata(message.metadata).map((source) => source.documentId)))].filter((id) => !attached.has(id));
    const found = await Promise.all(others.map((id) => knowledge.read({ tenantId: namespace.tenantId }, id, { from: 0, maxChars: 1 })));
    return others.filter((_id, index) => found[index] === null);
  }

  #requireUploads(): { knowledge: KnowledgeBase; policy: UploadPolicy } {
    const policy = this.#knowledge?.uploads;
    if (!this.#knowledge || !policy) throw new AssistantConfigurationError("Documents cannot be uploaded. Set the `uploads` option of createKnowledge().");
    return { knowledge: this.#knowledge, policy };
  }

  #documentNamespace(principal: Principal | undefined, conversationId: string): ConversationNamespace {
    // Callers without a principal share one scope, so their files could leak to each other.
    if (!principal) throw new ForbiddenError("Documents need an identified user.");
    if (!isSafeId(conversationId)) throw new ValidationError("Invalid conversation id.", { issues: [{ path: "conversationId", message: "Invalid id" }] });
    const scope = this.#scope(principal);
    return { kind: "conversation", tenantId: scope.tenantId, userId: scope.userId, conversationId };
  }

  async #uploadDocument(principal: Principal, conversationId: string, input: UploadDocumentInput): Promise<DocumentRecord> {
    const { knowledge, policy } = this.#requireUploads();
    await this.#ready();
    const namespace = this.#documentNamespace(principal, conversationId);
    const name = cleanFileName(input.name);
    if (!(await this.documents.uploadsEnabled())) throw new ForbiddenError("Document uploads are turned off.");
    if (policy.authorize && !(await policy.authorize(principal))) throw new ForbiddenError("You may not upload documents.");
    this.#uploadLimiter?.take(`${namespace.tenantId}\u0000${namespace.userId}`);

    const scope: Scope = { tenantId: namespace.tenantId, userId: namespace.userId };
    const controller = new AbortController();
    const signal = anySignal(input.signal, controller.signal) ?? controller.signal;
    // Uploads count as work in progress, so shutdown() waits for them.
    this.#inflight.add(controller);
    let unlock: (() => void) | undefined;
    let counted = false;
    try {
      // One upload at a time per user, before the file is read: the document limit holds within this
      // process, and one user cannot occupy every parser.
      unlock = await this.#locks.acquire(`documents\u0000${scope.tenantId}\u0000${scope.userId}`, signal);
      if ((await knowledge.listDocuments(namespace)).length >= policy.maxDocuments) {
        throw new ConflictError(`A conversation can have at most ${policy.maxDocuments} documents. Remove one first.`);
      }
      if (this.#activeUploads >= (policy.maxConcurrent ?? Infinity)) throw new OverloadedError("Too many documents are being uploaded. Try again shortly.");
      this.#activeUploads += 1;
      counted = true;
      const data = typeof input.data === "function" ? await readUpload(input.data, policy, signal) : input.data;
      if (data.byteLength > policy.maxFileBytes) throw new PayloadTooLargeError("The file is too large.");
      const existed = (await this.#store.getConversation(scope, conversationId)) !== null;
      const document = await knowledge.addDocument(namespace, { name, data, signal });
      try {
        await this.#attachToConversation(scope, conversationId, name, existed);
        // The user cancelled after the file was indexed, and will not see it in the conversation.
        throwIfAborted(signal);
      } catch (error) {
        await knowledge.deleteDocument(namespace, document.id);
        throw error;
      }
      return document;
    } catch (error) {
      throw signal.aborted ? abortReason(signal) : error;
    } finally {
      if (counted) this.#activeUploads -= 1;
      unlock?.();
      this.#inflight.delete(controller);
      if (this.#inflight.size === 0) this.#drained?.();
    }
  }

  /** Makes sure the document's conversation exists, so that deleting the conversation also removes the document. */
  async #attachToConversation(scope: Scope, conversationId: string, title: string, existed: boolean): Promise<void> {
    if (await this.#store.getConversation(scope, conversationId)) return;
    if (existed) throw new NotFoundError("The conversation was deleted.");
    try {
      await this.#store.createConversation(scope, { id: conversationId, title: title.length > 80 ? `${cut(title, 77)}…` : title });
    } catch (error) {
      // The first message created it in the meantime.
      if (!(isAssistantError(error) && error.code === "CONFLICT")) throw error;
    }
  }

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

  /**
   * The browser-safe configuration served by `/config`. Built from an allowlist. Uploads are left out unless
   * you pass `uploads: await assistant.documents.uploadsEnabled()`, because the check can be asynchronous.
   */
  getPublicConfig(features: { anonymousSessions?: boolean; uploads?: boolean } = {}): PublicAssistantConfig {
    const registry = this.#runtime?.registry ?? this.#buildRegistry(this.#config);
    const policy = this.#runtime?.policy ?? {
      permissions: this.#config.toolPolicy?.permissions ?? {},
      allowExecution: this.#config.toolPolicy?.allowExecution ?? true,
      allowSideEffects: this.#config.toolPolicy?.allowSideEffects ?? true,
    };
    const uploads = features.uploads === true ? this.#knowledge?.uploads : undefined;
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
        ...(uploads ? { uploads: { maxFileBytes: uploads.maxFileBytes, maxDocuments: uploads.maxDocuments, accept: [...uploads.accept] } } : {}),
      },
    };
  }

  /**
   * Validates and applies a partial configuration. Runs already in progress keep their snapshot.
   * `plugins`, `knowledge` and `memory` stores cannot change at runtime.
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

  /** Number of runs and document uploads in progress. */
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
    if (this.#initPromise && this.#starting) {
      this.#starting.abort(new ShuttingDownError());
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Whoever called initialize() gets its error.
      await Promise.race([this.#initPromise.catch(() => undefined), new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
      clearTimeout(timer);
    }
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
    const logger = this.logger;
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
    try {
      await this.#knowledge?.close?.();
    } catch (error) {
      failures.push(error);
      logger.error(errorFields(error), "closing the knowledge base failed");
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

