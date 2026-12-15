import type { ModelProvider } from "@assistkit/core";
import { createOpenAIChatProvider, type OpenAIChatOptions } from "../openai/index.js";

export type OllamaOptions = Omit<OpenAIChatOptions, "name" | "requireApiKey" | "baseCapabilities" | "organization" | "project">;

/**
 * Ollama through its OpenAI-compatible endpoint (default http://localhost:11434/v1).
 * No API key is needed. Tool calling depends on the model; disable it with
 * `capabilities: { tools: false }` for models without tool support.
 */
export function ollama(options: OllamaOptions): ModelProvider {
  return createOpenAIChatProvider({
    timeoutMs: 120_000,
    ...options,
    baseURL: options.baseURL ?? "http://localhost:11434/v1",
    name: "ollama",
    requireApiKey: false,
    maxTokensField: options.maxTokensField ?? "max_tokens",
    baseCapabilities: { jsonMode: true, jsonSchema: false, embeddings: options.embeddingModel !== undefined, temperature: true, topP: true, stop: true },
  });
}
