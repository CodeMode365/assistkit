import { AssistantConfigurationError, isModelProvider, type ModelProvider, type ValidationIssue } from "@assistkit/core";
// Type-only: erased at runtime, so the optional Anthropic SDK is loaded only on demand.
import type * as AnthropicModule from "@assistkit/providers/anthropic";

/** Declarative provider settings, as they appear in an assistant config file. */
export interface ProviderSpec {
  readonly type: string;
  readonly model: string;
  readonly [key: string]: unknown;
}

export type ProviderFactory = (spec: ProviderSpec) => ModelProvider | Promise<ModelProvider>;

export const BUILTIN_PROVIDER_TYPES = ["openai", "anthropic", "gemini", "openrouter", "ollama", "openai-compatible"] as const;
export type BuiltinProviderType = (typeof BUILTIN_PROVIDER_TYPES)[number];

/**
 * Keys that belong to the runtime (sampling defaults applied per request), not to the adapter.
 * They are removed before the adapter options are built.
 */
const RUNTIME_KEYS = new Set(["type", "temperature", "maxTokens", "topP", "stop", "providerOptions"]);

type Kind = "string" | "number" | "boolean" | "object" | "function";

/** Adapter option names and their expected types, for validating config-file input. */
const COMMON_OPTIONS: Readonly<Record<string, Kind>> = {
  model: "string",
  apiKey: "string",
  baseURL: "string",
  headers: "object",
  timeoutMs: "number",
  retry: "object",
  capabilities: "object",
  fetch: "function",
};

const ADAPTER_OPTIONS: Readonly<Record<BuiltinProviderType, Readonly<Record<string, Kind>>>> = {
  openai: { embeddingModel: "string", organization: "string", project: "string", maxTokensField: "string", streamUsage: "boolean" },
  anthropic: { defaultMaxTokens: "number", effort: "string", promptCaching: "boolean", refusalFallback: "string", client: "object" },
  gemini: { embeddingModel: "string", safetySettings: "object" },
  openrouter: { embeddingModel: "string", siteUrl: "string", appName: "string", maxTokensField: "string", streamUsage: "boolean" },
  ollama: { embeddingModel: "string", maxTokensField: "string", streamUsage: "boolean" },
  "openai-compatible": { name: "string", embeddingModel: "string", maxTokensField: "string", streamUsage: "boolean" },
};

function kindOf(value: unknown): Kind | "other" {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || typeof value === "function") return typeof value as Kind;
  if (typeof value === "object" && value !== null) return "object";
  return "other";
}

/**
 * Builds the adapter options from a spec: keeps only the keys the adapter understands and checks
 * their types. Unknown keys are rejected so a typo (for example "apikey") fails loudly.
 */
function adapterOptions(type: BuiltinProviderType, spec: ProviderSpec): Record<string, unknown> {
  const allowed: Record<string, Kind> = { ...COMMON_OPTIONS, ...ADAPTER_OPTIONS[type] };
  const options: Record<string, unknown> = {};
  const issues: ValidationIssue[] = [];
  for (const [key, value] of Object.entries(spec)) {
    if (RUNTIME_KEYS.has(key) || value === undefined) continue;
    const expected = allowed[key];
    if (!expected) {
      issues.push({ path: `provider.${key}`, message: `not an option of the "${type}" provider` });
      continue;
    }
    // `refusalFallback: false` is the documented way to turn the fallback off.
    const actual = kindOf(value);
    if (actual !== expected && !(key === "refusalFallback" && value === false)) {
      issues.push({ path: `provider.${key}`, message: `expected ${expected}, received ${actual}` });
      continue;
    }
    options[key] = value;
  }
  if (typeof spec.model !== "string" || spec.model.trim() === "") issues.push({ path: "provider.model", message: "required" });
  if (issues.length > 0) throw new AssistantConfigurationError(`Invalid ${type} provider settings.`, { issues });
  return options;
}

const customFactories = new Map<string, ProviderFactory>();

/**
 * Registers a custom provider type for config-driven setup (`provider: { type: "my-llm", ... }`).
 * Passing a ModelProvider instance as `provider` needs no registration.
 */
export function registerProviderType(type: string, factory: ProviderFactory): void {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(type)) throw new AssistantConfigurationError(`Invalid provider type name "${type}".`);
  if ((BUILTIN_PROVIDER_TYPES as readonly string[]).includes(type)) {
    throw new AssistantConfigurationError(`"${type}" is a built-in provider type and cannot be replaced.`);
  }
  customFactories.set(type, factory);
}

export function unregisterProviderType(type: string): boolean {
  return customFactories.delete(type);
}

function isBuiltin(type: string): type is BuiltinProviderType {
  return (BUILTIN_PROVIDER_TYPES as readonly string[]).includes(type);
}

/**
 * Creates a provider from declarative settings. Adapters are loaded on demand, so the Anthropic
 * SDK (an optional peer dependency) is only required when the "anthropic" type is used.
 */
export async function createProvider(spec: ProviderSpec): Promise<ModelProvider> {
  // Specs often come from JSON files, so check the shape at runtime too.
  const input: unknown = spec;
  if (typeof input !== "object" || input === null || typeof (input as { type?: unknown }).type !== "string") {
    throw new AssistantConfigurationError('provider.type is required, for example { type: "openai", model: "gpt-5-mini" }.');
  }
  const custom = customFactories.get(spec.type);
  if (custom) {
    const provider = await custom(spec);
    if (!isModelProvider(provider)) throw new AssistantConfigurationError(`The factory for provider type "${spec.type}" did not return a ModelProvider.`);
    return provider;
  }
  if (!isBuiltin(spec.type)) {
    throw new AssistantConfigurationError(
      `Unknown provider type "${spec.type}". Use one of ${BUILTIN_PROVIDER_TYPES.join(", ")}, register a custom type with registerProviderType(), or pass a ModelProvider instance.`,
    );
  }
  const options = adapterOptions(spec.type, spec);
  switch (spec.type) {
    case "openai": {
      const { openai } = await import("@assistkit/providers/openai");
      return openai(options as unknown as Parameters<typeof openai>[0]);
    }
    case "openrouter": {
      const { openrouter } = await import("@assistkit/providers/openrouter");
      return openrouter(options as unknown as Parameters<typeof openrouter>[0]);
    }
    case "ollama": {
      const { ollama } = await import("@assistkit/providers/ollama");
      return ollama(options as unknown as Parameters<typeof ollama>[0]);
    }
    case "openai-compatible": {
      const { openaiCompatible } = await import("@assistkit/providers/openai-compatible");
      return openaiCompatible(options as unknown as Parameters<typeof openaiCompatible>[0]);
    }
    case "gemini": {
      const { gemini } = await import("@assistkit/providers/gemini");
      return gemini(options as unknown as Parameters<typeof gemini>[0]);
    }
    case "anthropic": {
      let module: typeof AnthropicModule;
      try {
        module = await import("@assistkit/providers/anthropic");
      } catch (error) {
        throw new AssistantConfigurationError('provider.type "anthropic" needs the official SDK. Install it: npm install @anthropic-ai/sdk', { cause: error });
      }
      return module.anthropic(options as unknown as Parameters<typeof module.anthropic>[0]);
    }
  }
}
