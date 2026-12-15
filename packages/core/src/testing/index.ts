/**
 * Deterministic model provider for tests, examples and local development without API keys.
 */
// Subpath entries import the package's main entry by name, so bundles share one module instance.
import {
  abortReason,
  DEFAULT_CAPABILITIES,
  sleep,
  throwIfAborted,
  type EmbedRequest,
  type EmbedResponse,
  type FinishReason,
  type Message,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ModelStreamEvent,
  type ProviderCapabilities,
  type TokenUsage,
  type ToolCall,
} from "@assistkit/core";

export interface MockToolCall {
  readonly name: string;
  readonly arguments?: Readonly<Record<string, unknown>> | string | undefined;
  readonly id?: string | undefined;
}

export interface MockTurn {
  readonly content?: string | undefined;
  readonly toolCalls?: readonly MockToolCall[] | undefined;
  readonly finishReason?: FinishReason | undefined;
  readonly usage?: TokenUsage | undefined;
  /** Thrown instead of responding (simulates provider failures). */
  readonly error?: Error | undefined;
}

export type MockResponder = MockTurn | ((request: ModelRequest, callIndex: number) => MockTurn | Promise<MockTurn>);

export interface MockProviderOptions {
  /** Responses consumed in order. When exhausted, `fallback` answers. */
  readonly responses?: readonly MockResponder[] | undefined;
  /** Default: echoes the last user message. */
  readonly fallback?: MockResponder | undefined;
  readonly model?: string | undefined;
  readonly capabilities?: Partial<ProviderCapabilities> | undefined;
  /** Characters per streamed text delta. Default 8. */
  readonly chunkSize?: number | undefined;
  /** Delay before each streamed chunk, to exercise cancellation. Default 0. */
  readonly chunkDelayMs?: number | undefined;
  /** Dimensions of deterministic embeddings. Default 16. */
  readonly embeddingDimensions?: number | undefined;
}

export interface MockProvider extends ModelProvider {
  /** Every request received, in order. */
  readonly requests: ModelRequest[];
  readonly embedRequests: EmbedRequest[];
  /** Queues more responses. */
  enqueue(...responses: MockResponder[]): void;
  reset(): void;
}

function lastUserText(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") return message.content;
  }
  return "";
}

const echo: MockResponder = (request) => ({ content: `Echo: ${lastUserText(request.messages)}` });

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Deterministic embedding: hashes character trigrams into a fixed-size, L2-normalised vector,
 * so texts sharing words are closer than unrelated texts.
 */
export function deterministicEmbedding(text: string, dimensions = 16): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  const normalised = ` ${text.toLowerCase().replace(/\s+/g, " ").trim()} `;
  for (let index = 0; index + 3 <= normalised.length; index += 1) {
    let hash = 2166136261;
    for (let offset = 0; offset < 3; offset += 1) {
      hash ^= normalised.charCodeAt(index + offset);
      hash = Math.imul(hash, 16777619);
    }
    const bucket = Math.abs(hash) % dimensions;
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

export function createMockProvider(options: MockProviderOptions = {}): MockProvider {
  const queue: MockResponder[] = [...(options.responses ?? [])];
  const requests: ModelRequest[] = [];
  const embedRequests: EmbedRequest[] = [];
  const model = options.model ?? "mock-model";
  const capabilities: ProviderCapabilities = { ...DEFAULT_CAPABILITIES, embeddings: true, jsonMode: true, ...options.capabilities };
  const chunkSize = Math.max(1, options.chunkSize ?? 8);
  let callIndex = 0;

  async function nextTurn(request: ModelRequest): Promise<{ response: ModelResponse; turn: MockTurn }> {
    throwIfAborted(request.signal);
    requests.push(request);
    const responder = queue.shift() ?? options.fallback ?? echo;
    const index = callIndex;
    callIndex += 1;
    const turn = typeof responder === "function" ? await responder(request, index) : responder;
    if (turn.error) throw turn.error;
    const toolCalls: ToolCall[] = (turn.toolCalls ?? []).map((call, position) => ({
      id: call.id ?? `call_${index}_${position}`,
      name: call.name,
      arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}),
    }));
    const content = turn.content ?? "";
    const promptText = request.messages.map((message) => message.content).join("\n");
    const inputTokens = estimateTokens(promptText);
    const outputTokens = estimateTokens(content + toolCalls.map((call) => call.arguments).join(""));
    const response: ModelResponse = {
      content,
      toolCalls,
      finishReason: turn.finishReason ?? (toolCalls.length > 0 ? "tool_calls" : "stop"),
      usage: turn.usage ?? { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      model: request.model ?? model,
      id: `mock_${index}`,
    };
    return { response, turn };
  }

  return {
    name: "mock",
    model,
    requests,
    embedRequests,
    capabilities: () => capabilities,
    enqueue: (...responses) => {
      queue.push(...responses);
    },
    reset: () => {
      queue.length = 0;
      queue.push(...(options.responses ?? []));
      requests.length = 0;
      embedRequests.length = 0;
      callIndex = 0;
    },
    async generate(request) {
      return (await nextTurn(request)).response;
    },
    async *stream(request): AsyncGenerator<ModelStreamEvent> {
      const { response } = await nextTurn(request);
      for (let start = 0; start < response.content.length; start += chunkSize) {
        if (options.chunkDelayMs) await sleep(options.chunkDelayMs, request.signal);
        if (request.signal?.aborted === true) throw abortReason(request.signal);
        yield { type: "text-delta", delta: response.content.slice(start, start + chunkSize) };
      }
      for (const toolCall of response.toolCalls) yield { type: "tool-call", toolCall };
      yield { type: "finish", response };
    },
    embed(request): Promise<EmbedResponse> {
      embedRequests.push(request);
      throwIfAborted(request.signal);
      const dimensions = request.dimensions ?? options.embeddingDimensions ?? 16;
      return Promise.resolve({
        embeddings: request.input.map((text) => deterministicEmbedding(text, dimensions)),
        model: request.model ?? `${model}-embedding`,
        usage: { inputTokens: request.input.reduce((sum, text) => sum + estimateTokens(text), 0) },
      });
    },
  };
}
