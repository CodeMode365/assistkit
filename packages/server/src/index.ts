/**
 * @assistkit/server: the server-side assistant runtime.
 *
 * Everything a host application needs is exported here, including the shared core types and
 * errors, so most applications import from this package only.
 */
export * from "@assistkit/core";

export { Assistant, createAssistant, type AssistantState, type ListConversationsOptions, type ShutdownOptions, type UploadDocumentInput } from "./assistant.js";
export { AssistantStream } from "./stream.js";

export type {
  ApprovalsConfig,
  AssistantConfig,
  BehaviorConfig,
  ContextConfig,
  ContextResolveArgs,
  GenerationSettings,
  Hooks,
  LimitsConfig,
  MemoryConfig,
  ModelPricing,
  ObservabilityConfig,
  ProviderConfig,
  ResponseFormatPreference,
  ResponseStyle,
  RunHookContext,
  StreamingConfig,
  SummarizationConfig,
  ToolPolicyConfig,
} from "./config/types.js";
export { assistantConfigSchema, DEFAULT_LIMITS, resolveLimits, validateAssistantConfig, type ResolvedLimits } from "./config/schema.js";
export { configFromEnv, defineConfig, interpolateEnv, loadConfig, mergeConfig, type ConfigLayer, type LoadConfigOptions } from "./config/load.js";
export { isSecretKey, REDACTED, redactSecrets } from "./config/redact.js";

export type { ApprovalDecisionInput, ChatInput, ResumeInput, RunFinishReason, RunMessage, RunResult } from "./engine/types.js";
export {
  composeSystemPrompt,
  dataBlock,
  defaultInstructionBuilder,
  renderAppContext,
  SECURITY_POLICY,
  type InstructionBuilder,
  type InstructionInput,
  type KnowledgeInstructions,
} from "./engine/instructions.js";
export { estimateTokens } from "./engine/history.js";

export type { AssistantEvent, AssistantEventListener, TelemetryEvent, TelemetryEventType } from "./events.js";
export { childLogger, silentLogger, type Logger } from "./logger.js";
export { ANONYMOUS_USER, DEFAULT_TENANT, sameScope, scopeOf, type Principal, type Scope } from "./scope.js";
export { definePlugin, type AssistantPlugin, type PluginDefinition, type PluginSetupApi } from "./plugins.js";

export { createTool, toolParametersSchema } from "./tools/create.js";
export type {
  AnyTool,
  AppContext,
  Services,
  Tool,
  ToolAuthorizationContext,
  ToolCallRecord,
  ToolCallStatus,
  ToolContext,
  ToolInfo,
  ToolPermission,
} from "./tools/types.js";
export type { AfterToolCallHook, ApprovalDecision, ApprovalHandler, ApprovalRequest, BeforeToolCallHook, ToolHookContext } from "./tools/executor.js";

export {
  isKnowledgeBase,
  type ConversationNamespace,
  type DocumentFile,
  type DocumentPassage,
  type DocumentReadResult,
  type DocumentRecord,
  type DocumentUpload,
  type KnowledgeBase,
  type KnowledgeScope,
  type UploadPolicy,
} from "./knowledge/types.js";

export { createInMemoryStore, InMemoryStore, type InMemoryStoreOptions } from "./memory/in-memory.js";
export {
  isConversationStore,
  isMemoryStore,
  type ConversationRecord,
  type ConversationStore,
  type ConversationSummary,
  type CreateConversationInput,
  type GetMessagesOptions,
  type ListOptions,
  type MemoryFact,
  type MemoryStore,
  type MessageUpdate,
  type NewMessage,
  type Page,
  type PendingRun,
  type PendingToolCall,
  type SemanticMemory,
  type SemanticMemoryHit,
  type StoredMessage,
  type StoredRole,
  type UpdateConversationPatch,
} from "./memory/types.js";
