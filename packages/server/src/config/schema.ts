import { AssistantConfigurationError, isModelProvider, type ValidationIssue } from "@assistkit/core";
import { z } from "zod";
import { isKnowledgeBase } from "../knowledge/types.js";
import { isConversationStore, isMemoryStore } from "../memory/types.js";
import { isZodSchema } from "../tools/create.js";
import type { AssistantConfig } from "./types.js";

const fn = (label: string) => z.custom<(...args: never[]) => unknown>((value) => typeof value === "function", { error: `Expected ${label} to be a function` });
const optionalFn = (label: string) => fn(label).optional();
const positiveInt = z.number().int().positive();
const nonEmpty = z.string().trim().min(1);
const stringList = z.array(nonEmpty).max(100);

const retrySchema = z.strictObject({
  maxAttempts: positiveInt.max(10).optional(),
  initialDelayMs: z.number().int().nonnegative().optional(),
  maxDelayMs: z.number().int().nonnegative().optional(),
  backoffMultiplier: z.number().min(1).max(10).optional(),
  jitter: z.boolean().optional(),
});

const capabilitiesSchema = z.strictObject({
  streaming: z.boolean().optional(),
  tools: z.boolean().optional(),
  parallelToolCalls: z.boolean().optional(),
  jsonMode: z.boolean().optional(),
  jsonSchema: z.boolean().optional(),
  temperature: z.boolean().optional(),
  topP: z.boolean().optional(),
  stop: z.boolean().optional(),
  systemMessages: z.boolean().optional(),
  embeddings: z.boolean().optional(),
  maxContextTokens: positiveInt.optional(),
});

const samplingShape = {
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: positiveInt.optional(),
  topP: z.number().min(0).max(1).optional(),
  stop: z.array(z.string().min(1)).max(16).optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
};

export const providerConfigSchema = z.looseObject({
  type: nonEmpty,
  model: nonEmpty,
  apiKey: z.string().optional(),
  baseURL: z.url({ protocol: /^https?$/ }).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  timeoutMs: positiveInt.optional(),
  retry: retrySchema.optional(),
  capabilities: capabilitiesSchema.optional(),
  ...samplingShape,
});

const providerSchema = z.union([
  z.custom((value) => isModelProvider(value), { error: "Expected a ModelProvider" }),
  providerConfigSchema,
]);

const behaviorSchema = z.strictObject({
  personality: z.string().max(2_000).optional(),
  tone: z.string().max(200).optional(),
  language: z.string().max(100).optional(),
  matchUserLanguage: z.boolean().optional(),
  responseStyle: z.enum(["concise", "balanced", "detailed"]).optional(),
  responseFormat: z.enum(["markdown", "plain"]).optional(),
  maxResponseWords: positiveInt.optional(),
  communicationStyle: z.string().max(2_000).optional(),
  expertise: stringList.optional(),
  rules: stringList.optional(),
  allowedActions: stringList.optional(),
  prohibitedActions: stringList.optional(),
  safety: stringList.optional(),
  explainActions: z.boolean().optional(),
  fallbackMessage: z.string().max(2_000).optional(),
});

const limitsSchema = z.strictObject({
  maxSteps: positiveInt.max(100).optional(),
  maxToolCalls: z.number().int().nonnegative().max(1_000).optional(),
  maxDurationMs: positiveInt.optional(),
  maxTokens: positiveInt.optional(),
  maxConcurrentTools: positiveInt.max(64).optional(),
  maxConcurrentRuns: positiveInt.optional(),
  maxInputChars: positiveInt.optional(),
  maxToolResultChars: positiveInt.optional(),
  toolTimeoutMs: positiveInt.optional(),
  maxDepth: positiveInt.max(20).optional(),
});

const permissionSchema = z.enum(["auto", "approval", "disabled"]);

const memorySchema = z.strictObject({
  store: z.custom((value) => isConversationStore(value), { error: "Expected a ConversationStore" }).optional(),
  maxMessages: positiveInt.max(10_000).optional(),
  maxHistoryTokens: positiveInt.optional(),
  countTokens: optionalFn("memory.countTokens"),
  longTerm: z
    .strictObject({
      enabled: z.boolean().optional(),
      store: z.custom((value) => isMemoryStore(value), { error: "Expected a MemoryStore" }).optional(),
      maxFacts: positiveInt.max(1_000).optional(),
      tool: z.boolean().optional(),
    })
    .optional(),
  semantic: z
    .strictObject({
      memory: z.custom(
        (value) =>
          typeof value === "object" &&
          value !== null &&
          typeof (value as { recall?: unknown }).recall === "function" &&
          typeof (value as { remember?: unknown }).remember === "function",
        { error: "Expected a SemanticMemory" },
      ),
      topK: positiveInt.max(50).optional(),
      rememberExchanges: z.boolean().optional(),
    })
    .optional(),
  summarize: z
    .strictObject({
      enabled: z.boolean().optional(),
      triggerMessages: positiveInt.optional(),
      keepRecentMessages: z.number().int().nonnegative().optional(),
      provider: z.custom((value) => isModelProvider(value), { error: "Expected a ModelProvider" }).optional(),
      instructions: z.string().optional(),
    })
    .optional(),
});

const colorsSchema = z.strictObject({
  primary: z.string().max(100).optional(),
  primaryText: z.string().max(100).optional(),
  background: z.string().max(100).optional(),
  surface: z.string().max(100).optional(),
  text: z.string().max(100).optional(),
  mutedText: z.string().max(100).optional(),
  border: z.string().max(100).optional(),
  userBubble: z.string().max(100).optional(),
  userBubbleText: z.string().max(100).optional(),
  assistantBubble: z.string().max(100).optional(),
  assistantBubbleText: z.string().max(100).optional(),
});

const safeUrl = z.string().max(2_000).refine((value) => /^(https?:\/\/|\/(?!\/)|data:image\/(png|jpeg|gif|webp);base64,)/i.test(value), {
  error: "Expected an http(s) URL, a root-relative path or a data:image URL",
});

export const uiConfigSchema = z.strictObject({
  title: z.string().max(200).optional(),
  subtitle: z.string().max(500).optional(),
  theme: z.enum(["light", "dark", "auto"]).optional(),
  colors: colorsSchema.optional(),
  darkColors: colorsSchema.optional(),
  fontFamily: z.string().max(300).optional(),
  fontSize: z.string().max(50).optional(),
  radius: z.string().max(50).optional(),
  position: z.enum(["bottom-right", "bottom-left", "top-right", "top-left"]).optional(),
  width: z.string().max(50).optional(),
  height: z.string().max(50).optional(),
  avatarUrl: safeUrl.optional(),
  userAvatarUrl: safeUrl.optional(),
  brandName: z.string().max(200).optional(),
  logoUrl: safeUrl.optional(),
  welcomeMessage: z.string().max(4_000).optional(),
  suggestedQuestions: z.array(z.string().min(1).max(300)).max(10).optional(),
  inputPlaceholder: z.string().max(200).optional(),
  launcherLabel: z.string().max(100).optional(),
  showTimestamps: z.boolean().optional(),
});

const pluginSchema = z.custom(
  (value) => typeof value === "object" && value !== null && typeof (value as { name?: unknown }).name === "string",
  { error: "Expected a plugin object with a name" },
);

export const assistantConfigSchema = z.strictObject({
  configVersion: z.literal(1).optional(),
  name: nonEmpty.max(200),
  description: z.string().max(2_000).optional(),
  provider: providerSchema,
  generation: z.strictObject({ model: nonEmpty.optional(), ...samplingShape }).optional(),
  instructions: z.string().max(100_000).optional(),
  behavior: behaviorSchema.optional(),
  tools: z.array(z.custom((value) => typeof value === "object" && value !== null, { error: "Expected a tool object" })).optional(),
  toolPolicy: z
    .strictObject({
      permissions: z.record(z.string(), permissionSchema).optional(),
      allowExecution: z.boolean().optional(),
      allowSideEffects: z.boolean().optional(),
    })
    .optional(),
  services: z.record(z.string(), z.unknown()).optional(),
  context: z
    .strictObject({
      clientSchema: z.custom((value) => isZodSchema(value), { error: "Expected a Zod schema" }).optional(),
      resolve: optionalFn("context.resolve"),
      expose: z.array(z.string()).optional(),
      render: optionalFn("context.render"),
      maxChars: positiveInt.optional(),
    })
    .optional(),
  memory: memorySchema.optional(),
  knowledge: z.custom((value) => isKnowledgeBase(value), { error: "Expected a KnowledgeBase (createKnowledge() from @assistkit/knowledge)" }).optional(),
  limits: limitsSchema.optional(),
  streaming: z.strictObject({ enabled: z.boolean().optional(), heartbeatMs: positiveInt.optional() }).optional(),
  approvals: z.strictObject({ handler: optionalFn("approvals.handler"), timeoutMs: positiveInt.optional() }).optional(),
  plugins: z.array(pluginSchema).optional(),
  ui: uiConfigSchema.optional(),
  defaultTenantId: z.string().regex(/^[A-Za-z0-9_.:@-]{1,200}$/).optional(),
  logger: z
    .custom(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        ["debug", "info", "warn", "error"].every((level) => typeof (value as Record<string, unknown>)[level] === "function"),
      { error: "Expected a logger with debug, info, warn and error methods" },
    )
    .optional(),
  observability: z
    .strictObject({
      logContent: z.boolean().optional(),
      pricing: z
        .record(z.string(), z.strictObject({ inputPerMillion: z.number().nonnegative(), outputPerMillion: z.number().nonnegative() }))
        .optional(),
      onEvent: optionalFn("observability.onEvent"),
    })
    .optional(),
  hooks: z
    .strictObject({
      beforeRun: optionalFn("hooks.beforeRun"),
      afterRun: optionalFn("hooks.afterRun"),
      beforeToolCall: optionalFn("hooks.beforeToolCall"),
      afterToolCall: optionalFn("hooks.afterToolCall"),
      onError: optionalFn("hooks.onError"),
    })
    .optional(),
  instructionBuilder: optionalFn("instructionBuilder"),
});

export function zodIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

/** Validates a full configuration. Throws AssistantConfigurationError listing every issue. */
export function validateAssistantConfig(config: unknown): asserts config is AssistantConfig {
  const result = assistantConfigSchema.safeParse(config);
  if (!result.success) {
    throw new AssistantConfigurationError("Invalid assistant configuration", { issues: zodIssues(result.error) });
  }
}

export interface ResolvedLimits {
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly maxDurationMs: number;
  readonly maxTokens: number | undefined;
  readonly maxConcurrentTools: number;
  readonly maxConcurrentRuns: number;
  readonly maxInputChars: number;
  readonly maxToolResultChars: number;
  readonly toolTimeoutMs: number;
  readonly maxDepth: number;
}

export const DEFAULT_LIMITS: ResolvedLimits = Object.freeze({
  maxSteps: 8,
  maxToolCalls: 16,
  maxDurationMs: 120_000,
  maxTokens: undefined,
  maxConcurrentTools: 4,
  maxConcurrentRuns: 100,
  maxInputChars: 16_000,
  maxToolResultChars: 16_000,
  toolTimeoutMs: 30_000,
  maxDepth: 3,
});

export function resolveLimits(config: AssistantConfig): ResolvedLimits {
  const limits = config.limits ?? {};
  return {
    maxSteps: limits.maxSteps ?? DEFAULT_LIMITS.maxSteps,
    maxToolCalls: limits.maxToolCalls ?? DEFAULT_LIMITS.maxToolCalls,
    maxDurationMs: limits.maxDurationMs ?? DEFAULT_LIMITS.maxDurationMs,
    maxTokens: limits.maxTokens ?? DEFAULT_LIMITS.maxTokens,
    maxConcurrentTools: limits.maxConcurrentTools ?? DEFAULT_LIMITS.maxConcurrentTools,
    maxConcurrentRuns: limits.maxConcurrentRuns ?? DEFAULT_LIMITS.maxConcurrentRuns,
    maxInputChars: limits.maxInputChars ?? DEFAULT_LIMITS.maxInputChars,
    maxToolResultChars: limits.maxToolResultChars ?? DEFAULT_LIMITS.maxToolResultChars,
    toolTimeoutMs: limits.toolTimeoutMs ?? DEFAULT_LIMITS.toolTimeoutMs,
    maxDepth: limits.maxDepth ?? DEFAULT_LIMITS.maxDepth,
  };
}
