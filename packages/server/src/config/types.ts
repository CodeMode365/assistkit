import type { ModelProvider, ProviderCapabilities, RetryPolicy, UiConfig } from "@assistkit/core";
import type { z } from "zod";
import type { Logger } from "../logger.js";
import type { KnowledgeBase } from "../knowledge/types.js";
import type { ConversationStore, MemoryStore, SemanticMemory } from "../memory/types.js";
import type { Principal, Scope } from "../scope.js";
import type { AfterToolCallHook, ApprovalHandler, BeforeToolCallHook } from "../tools/executor.js";
import type { AnyTool, AppContext, Services, ToolPermission } from "../tools/types.js";
import type { AssistantPlugin } from "../plugins.js";
import type { InstructionBuilder } from "../engine/instructions.js";
import type { AssistantEventListener } from "../events.js";

/** Connection and default generation settings for a provider adapter from `@assistkit/providers`. */
export interface ProviderConfig {
  /** "openai" | "anthropic" | "gemini" | "openrouter" | "ollama" | "openai-compatible" | a registered custom type. */
  readonly type: string;
  readonly model: string;
  readonly apiKey?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly timeoutMs?: number | undefined;
  readonly retry?: Partial<RetryPolicy> | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly topP?: number | undefined;
  readonly stop?: readonly string[] | undefined;
  /** Overrides detected model capabilities. */
  readonly capabilities?: Partial<ProviderCapabilities> | undefined;
  /** Merged into every request body. */
  readonly providerOptions?: Readonly<Record<string, unknown>> | undefined;
  /** Adapter-specific settings. */
  readonly [key: string]: unknown;
}

export interface GenerationSettings {
  readonly model?: string | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly topP?: number | undefined;
  readonly stop?: readonly string[] | undefined;
  readonly providerOptions?: Readonly<Record<string, unknown>> | undefined;
}

export type ResponseStyle = "concise" | "balanced" | "detailed";
export type ResponseFormatPreference = "markdown" | "plain";

export interface BehaviorConfig {
  readonly personality?: string | undefined;
  /** e.g. "friendly", "professional", "playful". */
  readonly tone?: string | undefined;
  /** BCP 47 tag or language name, e.g. "en" or "German". */
  readonly language?: string | undefined;
  /** Reply in the user's language when it differs from `language`. Default true. */
  readonly matchUserLanguage?: boolean | undefined;
  readonly responseStyle?: ResponseStyle | undefined;
  readonly responseFormat?: ResponseFormatPreference | undefined;
  /** Soft cap communicated to the model. */
  readonly maxResponseWords?: number | undefined;
  readonly communicationStyle?: string | undefined;
  readonly expertise?: readonly string[] | undefined;
  readonly rules?: readonly string[] | undefined;
  readonly allowedActions?: readonly string[] | undefined;
  readonly prohibitedActions?: readonly string[] | undefined;
  readonly safety?: readonly string[] | undefined;
  /** Ask the model to mention which actions it took (never its private reasoning). Default false. */
  readonly explainActions?: boolean | undefined;
  /** Shown when a run ends without an answer (budget exhausted). */
  readonly fallbackMessage?: string | undefined;
}

export interface LimitsConfig {
  /** Model calls per run. The last step withholds tools so the model must answer. Default 8. */
  readonly maxSteps?: number | undefined;
  /** Tool calls per run. Default 16. */
  readonly maxToolCalls?: number | undefined;
  /** Wall-clock budget per run. Default 120000. */
  readonly maxDurationMs?: number | undefined;
  /** Total tokens (input + output, all steps) per run. Default: unlimited. */
  readonly maxTokens?: number | undefined;
  /** Concurrent tool calls within one step. Default 4. */
  readonly maxConcurrentTools?: number | undefined;
  /** Concurrent runs per assistant instance; excess runs fail fast with OVERLOADED. Default 100. */
  readonly maxConcurrentRuns?: number | undefined;
  /** Maximum characters of a user message. Default 16000. */
  readonly maxInputChars?: number | undefined;
  /** Tool results are truncated to this many characters. Default 16000. */
  readonly maxToolResultChars?: number | undefined;
  /** Default per-call tool timeout. Default 30000. */
  readonly toolTimeoutMs?: number | undefined;
  /** Nested assistant delegation depth. Default 3. */
  readonly maxDepth?: number | undefined;
}

export interface ToolPolicyConfig {
  readonly permissions?: Readonly<Record<string, ToolPermission>> | undefined;
  /** Default true. */
  readonly allowExecution?: boolean | undefined;
  /** Default true. Side-effecting tools still default to "approval". */
  readonly allowSideEffects?: boolean | undefined;
}

export interface SummarizationConfig {
  readonly enabled?: boolean | undefined;
  /** Summarise once this many unsummarised messages exist. Default 40. */
  readonly triggerMessages?: number | undefined;
  /** Messages kept verbatim after summarising. Default 10. */
  readonly keepRecentMessages?: number | undefined;
  /** A cheaper model for summaries. Default: the assistant's provider. */
  readonly provider?: ModelProvider | undefined;
  readonly instructions?: string | undefined;
}

export interface MemoryConfig {
  /** Conversation store. Default: a bounded in-memory store. */
  readonly store?: ConversationStore | undefined;
  /** History messages loaded per run. Default 50. */
  readonly maxMessages?: number | undefined;
  /** Approximate token budget for loaded history. Default 8000. */
  readonly maxHistoryTokens?: number | undefined;
  /** Token estimator. Default: characters / 4. */
  readonly countTokens?: ((text: string) => number) | undefined;
  readonly longTerm?:
    | {
        readonly enabled?: boolean | undefined;
        /** Default: `store` when it implements MemoryStore, otherwise in-memory. */
        readonly store?: MemoryStore | undefined;
        /** Facts injected per run. Default 20. */
        readonly maxFacts?: number | undefined;
        /** Offer a `save_user_memory` tool to the model. Default true. */
        readonly tool?: boolean | undefined;
      }
    | undefined;
  readonly semantic?:
    | {
        readonly memory: SemanticMemory;
        /** Hits injected per run. Default 3. */
        readonly topK?: number | undefined;
        /** Store each completed exchange for later recall. Default true. */
        readonly rememberExchanges?: boolean | undefined;
      }
    | undefined;
  readonly summarize?: SummarizationConfig | undefined;
}

export interface ContextResolveArgs {
  readonly principal: Principal | undefined;
  readonly scope: Scope;
  /** Validated client hints (only present when `clientSchema` is configured). */
  readonly clientContext: Readonly<Record<string, unknown>> | undefined;
  readonly conversationId: string | undefined;
}

export interface ContextConfig<C extends AppContext = AppContext> {
  /** Schema for untrusted client hints. Without it, client context is discarded. */
  readonly clientSchema?: z.ZodType<Record<string, unknown>> | undefined;
  /** Builds the trusted app context on the server. Default: the validated client hints. */
  resolve?(args: ContextResolveArgs): C | Promise<C>;
  /** Keys of the app context shown to the model. Default: all. */
  readonly expose?: readonly string[] | undefined;
  /** Custom rendering of the app context for the model; return undefined to omit. */
  render?(context: C): string | undefined;
  /** Maximum characters of rendered context. Default 4000. */
  readonly maxChars?: number | undefined;
}

export interface ModelPricing {
  /** USD per 1M input tokens. */
  readonly inputPerMillion: number;
  /** USD per 1M output tokens. */
  readonly outputPerMillion: number;
}

export interface ObservabilityConfig {
  /** Include message text and tool arguments in logs and events. Default false. */
  readonly logContent?: boolean | undefined;
  /** Model id → pricing, used to estimate cost. AssistKit ships no prices. */
  readonly pricing?: Readonly<Record<string, ModelPricing>> | undefined;
  /** Called for every assistant event. */
  readonly onEvent?: AssistantEventListener | undefined;
}

export interface RunHookContext {
  readonly runId: string;
  readonly scope: Scope;
  readonly principal: Principal | undefined;
  readonly conversationId: string | undefined;
  readonly message: string;
}

export interface Hooks {
  /** Throw (for example a RateLimitError) to reject the run before any model call. */
  readonly beforeRun?: ((context: RunHookContext) => void | Promise<void>) | undefined;
  readonly afterRun?: ((context: RunHookContext, result: { readonly content: string; readonly status: string }) => void | Promise<void>) | undefined;
  readonly beforeToolCall?: BeforeToolCallHook | undefined;
  readonly afterToolCall?: AfterToolCallHook | undefined;
  readonly onError?: ((context: RunHookContext, error: unknown) => void | Promise<void>) | undefined;
}

export interface ApprovalsConfig {
  /** Server-side approver. Without it, approval-gated tools pause the run for a human. */
  readonly handler?: ApprovalHandler | undefined;
  /** Pending approvals expire after this long. Default 15 minutes. */
  readonly timeoutMs?: number | undefined;
}

export interface StreamingConfig {
  /** Advertised to clients through the public config. Default true. */
  readonly enabled?: boolean | undefined;
  /** SSE heartbeat interval. Default 15000. */
  readonly heartbeatMs?: number | undefined;
}

export interface AssistantConfig<S extends Services = Services, C extends AppContext = AppContext> {
  /** Configuration format version. Default 1. */
  readonly configVersion?: 1 | undefined;
  readonly name: string;
  readonly description?: string | undefined;
  /** A provider instance, or a config resolved by `@assistkit/providers` during `initialize()`. */
  readonly provider: ModelProvider | ProviderConfig;
  /** Overrides generation settings from the provider config. */
  readonly generation?: GenerationSettings | undefined;
  readonly instructions?: string | undefined;
  readonly behavior?: BehaviorConfig | undefined;
  readonly tools?: readonly AnyTool<S, C>[] | undefined;
  readonly toolPolicy?: ToolPolicyConfig | undefined;
  /** Exposed to tools as `ctx.services`. */
  readonly services?: S | undefined;
  readonly context?: ContextConfig<C> | undefined;
  readonly memory?: MemoryConfig | undefined;
  /** Documents to answer from, created with `createKnowledge()` from `@assistkit/knowledge`. */
  readonly knowledge?: KnowledgeBase | undefined;
  readonly limits?: LimitsConfig | undefined;
  readonly streaming?: StreamingConfig | undefined;
  readonly approvals?: ApprovalsConfig | undefined;
  readonly plugins?: readonly AssistantPlugin[] | undefined;
  /** Browser presentation settings, served by `/config`. */
  readonly ui?: UiConfig | undefined;
  /** Tenant used when a principal has none. Default "default". */
  readonly defaultTenantId?: string | undefined;
  readonly logger?: Logger | undefined;
  readonly observability?: ObservabilityConfig | undefined;
  readonly hooks?: Hooks | undefined;
  /** Replaces the default system prompt builder. The security policy section is always appended. */
  readonly instructionBuilder?: InstructionBuilder | undefined;
}
