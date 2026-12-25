import { AssistantConfigurationError, isAssistantError, KnowledgeRetrievalError, throwIfAborted } from "@assistkit/server";
import type { ModelProvider } from "@assistkit/server";

export interface EmbedderOptions {
  /** Any provider with embeddings (OpenAI, Gemini, Ollama, ...). It can differ from the chat provider. */
  readonly provider: Pick<ModelProvider, "name" | "embed">;
  /** Embedding model. Default: the provider's `embeddingModel`. */
  readonly model?: string | undefined;
  /** Shorter vectors, for models that support it. */
  readonly dimensions?: number | undefined;
  /** Texts per request. Default 64. */
  readonly batchSize?: number | undefined;
}

export interface EmbeddingInfo {
  /** Identifies vectors that can be compared with each other. */
  readonly model: string;
  readonly dimensions: number;
}

const CONCURRENT_BATCHES = 3;

export class Embedder {
  readonly #options: EmbedderOptions;
  readonly #embed: NonNullable<ModelProvider["embed"]>;
  #info: Promise<EmbeddingInfo> | undefined;

  constructor(options: EmbedderOptions) {
    const { provider } = options;
    if (typeof provider.embed !== "function") {
      throw new AssistantConfigurationError(`The "${provider.name}" provider cannot create embeddings. Set \`embedder.provider\` to one that can, for example OpenAI, Gemini or Ollama.`);
    }
    this.#options = options;
    this.#embed = provider.embed.bind(provider);
  }

  /** The model and vector size, learned from one small request the first time. */
  info(): Promise<EmbeddingInfo> {
    this.#info ??= this.#request(["dimensions"], undefined)
      .then(({ vectors, model }) => ({
        model: `${this.#options.provider.name}/${this.#options.model ?? model}`,
        dimensions: vectors[0]?.length ?? 0,
      }))
      .catch((error: unknown) => {
        this.#info = undefined;
        throw error;
      });
    return this.#info;
  }

  async embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    const { dimensions } = await this.info();
    const size = this.#options.batchSize ?? 64;
    const batches = Array.from({ length: Math.ceil(texts.length / size) }, (_unused, index) => texts.slice(index * size, (index + 1) * size));
    const results: number[][][] = [];
    for (let start = 0; start < batches.length; start += CONCURRENT_BATCHES) {
      throwIfAborted(signal);
      const group = await Promise.all(batches.slice(start, start + CONCURRENT_BATCHES).map((batch) => this.#request(batch, signal)));
      results.push(...group.map((result) => result.vectors));
    }
    const vectors = results.flat();
    if (vectors.some((vector) => vector.length !== dimensions)) throw new KnowledgeRetrievalError("The embedding model returned vectors of different sizes.");
    return vectors;
  }

  async #request(input: readonly string[], signal: AbortSignal | undefined): Promise<{ vectors: number[][]; model: string }> {
    const { model, dimensions, provider } = this.#options;
    try {
      const response = await this.#embed({ input, ...(model !== undefined ? { model } : {}), ...(dimensions !== undefined ? { dimensions } : {}), ...(signal ? { signal } : {}) });
      const vectors = response.embeddings;
      if (vectors.length !== input.length || vectors.some((vector) => vector.length === 0 || !vector.every(Number.isFinite))) {
        throw new KnowledgeRetrievalError(`The "${provider.name}" provider returned invalid embeddings.`);
      }
      return { vectors, model: response.model };
    } catch (error) {
      throwIfAborted(signal);
      if (isAssistantError(error)) throw error;
      throw new KnowledgeRetrievalError("Creating embeddings failed.", { cause: error });
    }
  }
}
