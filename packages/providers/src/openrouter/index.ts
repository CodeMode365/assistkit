import type { ModelProvider } from "@assistkit/core";
import { createOpenAIChatProvider, type OpenAIChatOptions } from "../openai/index.js";

export interface OpenRouterOptions extends Omit<OpenAIChatOptions, "name" | "requireApiKey" | "baseCapabilities" | "organization" | "project"> {
  /** Sent as HTTP-Referer for OpenRouter attribution. */
  readonly siteUrl?: string | undefined;
  /** Sent as X-Title for OpenRouter attribution. */
  readonly appName?: string | undefined;
}

/** OpenRouter (https://openrouter.ai), an OpenAI-compatible router over many model vendors. */
export function openrouter(options: OpenRouterOptions): ModelProvider {
  const headers: Record<string, string> = { ...options.headers };
  if (options.siteUrl) headers["http-referer"] = options.siteUrl;
  if (options.appName) headers["x-title"] = options.appName;
  return createOpenAIChatProvider({
    ...options,
    baseURL: options.baseURL ?? "https://openrouter.ai/api/v1",
    headers,
    name: "openrouter",
    maxTokensField: options.maxTokensField ?? "max_tokens",
    // Support varies per routed model; JSON-schema output is opt-in through capabilities.
    baseCapabilities: { jsonMode: true, jsonSchema: false, embeddings: options.embeddingModel !== undefined, temperature: true, topP: true, stop: true },
  });
}
