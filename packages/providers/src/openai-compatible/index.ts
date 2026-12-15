import { AssistantConfigurationError, type ModelProvider } from "@assistkit/core";
import { createOpenAIChatProvider, type OpenAIChatOptions } from "../openai/index.js";

export interface OpenAICompatibleOptions extends Omit<OpenAIChatOptions, "baseURL" | "requireApiKey" | "baseCapabilities"> {
  /** e.g. "https://api.together.xyz/v1" or "http://localhost:8000/v1". */
  readonly baseURL: string;
}

/**
 * Any server that implements the OpenAI Chat Completions API (vLLM, LM Studio, Together, Groq,
 * DeepSeek, Azure-compatible gateways, ...). The API key is optional because local servers often
 * need none. JSON-schema output is off by default; enable it with `capabilities.jsonSchema`.
 */
export function openaiCompatible(options: OpenAICompatibleOptions): ModelProvider {
  if (!options.baseURL) throw new AssistantConfigurationError('openai-compatible: "baseURL" is required.');
  return createOpenAIChatProvider({
    maxTokensField: "max_tokens",
    ...options,
    name: options.name ?? "openai-compatible",
    requireApiKey: false,
    baseCapabilities: { jsonMode: false, jsonSchema: false, embeddings: options.embeddingModel !== undefined, temperature: true, topP: true, stop: true },
  });
}
