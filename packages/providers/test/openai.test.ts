import { describe, expect, it } from "vitest";
import {
  ContextLimitError,
  ExecutionTimeoutError,
  isAssistantError,
  NetworkError,
  OperationAbortedError,
  ProviderAuthenticationError,
  ProviderError,
  RateLimitError,
  type ModelRequest,
} from "@assistkit/core";
import { openai } from "@assistkit/providers/openai";
import { openrouter } from "@assistkit/providers/openrouter";
import { ollama } from "@assistkit/providers/ollama";
import { openaiCompatible } from "@assistkit/providers/openai-compatible";
import { collect, FAST_RETRY, hangingStream, json, mockFetch, NO_RETRY, sse } from "./helpers.js";

const KEY = "sk-test-secret-value";

const weatherTool = {
  name: "get_weather",
  description: "Weather for a city",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
};

function completion(overrides: Record<string, unknown> = {}): Response {
  return json({
    id: "chatcmpl-1",
    model: "gpt-5-mini-2026",
    choices: [{ message: { content: "Hello!" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    ...overrides,
  });
}

describe("openai adapter", () => {
  it("requires an API key", () => {
    expect(() => openai({ model: "gpt-5-mini" })).toThrow(ProviderAuthenticationError);
  });

  it("generates text and maps the request body", async () => {
    const mock = mockFetch([completion()]);
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    const request: ModelRequest = {
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
      temperature: 0.2,
      maxTokens: 50,
      stop: ["END"],
      providerOptions: { user: "u-1" },
    };
    const response = await provider.generate(request);
    expect(response).toMatchObject({ content: "Hello!", finishReason: "stop", model: "gpt-5-mini-2026", id: "chatcmpl-1" });
    expect(response.usage).toEqual({ inputTokens: 10, outputTokens: 3, totalTokens: 13 });

    const sent = mock.requests[0];
    expect(sent?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(sent?.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(sent?.body).toMatchObject({
      model: "gpt-4.1",
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Hi" },
      ],
      temperature: 0.2,
      max_completion_tokens: 50,
      stop: ["END"],
      user: "u-1",
    });
  });

  it("disables sampling capabilities for reasoning models", () => {
    const provider = openai({ model: "o4-mini", apiKey: KEY });
    expect(provider.capabilities()).toMatchObject({ temperature: false, topP: false, tools: true, jsonSchema: true });
    expect(provider.capabilities("gpt-4.1")).toMatchObject({ temperature: true });
  });

  it("sends tools, tool history and JSON schema output", async () => {
    const mock = mockFetch([
      completion({
        choices: [{ message: { content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Oslo"}' } }] }, finish_reason: "tool_calls" }],
      }),
    ]);
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    const response = await provider.generate({
      messages: [
        { role: "user", content: "Weather?" },
        { role: "assistant", content: "", toolCalls: [{ id: "call_0", name: "get_weather", arguments: '{"city":"Rome"}' }] },
        { role: "tool", toolCallId: "call_0", toolName: "get_weather", content: "sunny" },
      ],
      tools: [weatherTool],
      toolChoice: { name: "get_weather" },
      responseFormat: { type: "json", schema: { type: "object" }, name: "answer" },
    });
    expect(response.finishReason).toBe("tool_calls");
    expect(response.toolCalls).toEqual([{ id: "call_1", name: "get_weather", arguments: '{"city":"Oslo"}' }]);
    expect(mock.requests[0]?.body).toMatchObject({
      tools: [{ type: "function", function: weatherTool }],
      tool_choice: { type: "function", function: { name: "get_weather" } },
      response_format: { type: "json_schema", json_schema: { name: "answer", schema: { type: "object" } } },
      messages: [
        { role: "user", content: "Weather?" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_0", type: "function", function: { name: "get_weather", arguments: '{"city":"Rome"}' } }] },
        { role: "tool", tool_call_id: "call_0", content: "sunny" },
      ],
    });
  });

  it("maps refusals to content_filter", async () => {
    const mock = mockFetch([completion({ choices: [{ message: { content: null, refusal: "I can't help with that." }, finish_reason: "stop" }] })]);
    const response = await openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch }).generate({ messages: [{ role: "user", content: "x" }] });
    expect(response).toMatchObject({ content: "I can't help with that.", finishReason: "content_filter" });
  });

  it("streams text and assembles tool calls from deltas", async () => {
    const mock = mockFetch([
      sse([
        { data: { id: "c1", model: "gpt-4.1", choices: [{ delta: { content: "Checking" } }] } },
        { data: { choices: [{ delta: { content: " now" } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "get_weather", arguments: '{"ci' } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 1, id: "call_b", function: { name: "get_weather", arguments: '{"city":"Rome"}' } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ty":"Oslo"}' } }] } }] } },
        { data: { choices: [{ delta: {}, finish_reason: "tool_calls" }] } },
        { data: { choices: [], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } } },
        { data: "[DONE]" },
      ]),
    ]);
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    const events = await collect(provider.stream({ messages: [{ role: "user", content: "Weather?" }], tools: [weatherTool] }));
    expect(events.flatMap((event) => (event.type === "text-delta" ? [event.delta] : []))).toEqual(["Checking", " now"]);
    const finish = events.at(-1);
    expect(finish?.type).toBe("finish");
    if (finish?.type !== "finish") return;
    expect(finish.response).toMatchObject({
      content: "Checking now",
      finishReason: "tool_calls",
      usage: { inputTokens: 5, outputTokens: 7, totalTokens: 12 },
      toolCalls: [
        { id: "call_a", name: "get_weather", arguments: '{"city":"Oslo"}' },
        { id: "call_b", name: "get_weather", arguments: '{"city":"Rome"}' },
      ],
    });
    expect(mock.requests[0]?.body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("maps HTTP errors to normalized errors without leaking the key", async () => {
    const cases: [Response, new (...args: never[]) => Error][] = [
      [json({ error: { message: "bad key" } }, 401), ProviderAuthenticationError],
      [json({ error: { message: "This model's maximum context length is 8192 tokens" } }, 400), ContextLimitError],
      [json({ error: { message: "invalid parameter" } }, 400), ProviderError],
    ];
    for (const [reply, type] of cases) {
      const mock = mockFetch([reply]);
      const error = await openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY })
        .generate({ messages: [{ role: "user", content: "x" }] })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(type);
      expect(JSON.stringify(error)).not.toContain(KEY);
      expect((error as Error).message).not.toContain(KEY);
    }
  });

  it("retries 429 and 5xx responses, honouring Retry-After", async () => {
    const mock = mockFetch([json({ error: { message: "slow down" } }, 429, { "retry-after": "0" }), json({ error: { message: "boom" } }, 503), completion()]);
    const response = await openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch, retry: FAST_RETRY }).generate({ messages: [{ role: "user", content: "x" }] });
    expect(response.content).toBe("Hello!");
    expect(mock.requests).toHaveLength(3);
  });

  it("stops retrying after maxAttempts and reports the rate limit", async () => {
    const mock = mockFetch([json({}, 429, { "retry-after": "0" }), json({}, 429, { "retry-after": "2" })]);
    const error = await openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch, retry: { ...FAST_RETRY, maxAttempts: 2 } })
      .generate({ messages: [{ role: "user", content: "x" }] })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitError);
    expect(isAssistantError(error) && error.details["retryAfterMs"]).toBe(2000);
  });

  it("wraps network failures", async () => {
    const provider = openai({
      model: "gpt-4.1",
      apiKey: KEY,
      retry: NO_RETRY,
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    await expect(provider.generate({ messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(NetworkError);
  });

  it("times out slow requests", async () => {
    const provider = openai({
      model: "gpt-4.1",
      apiKey: KEY,
      timeoutMs: 30,
      retry: NO_RETRY,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        }),
    });
    await expect(provider.generate({ messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(ExecutionTimeoutError);
  });

  it("cancels an in-flight stream", async () => {
    const mock = mockFetch([(_request, signal) => hangingStream(signal, `data: ${JSON.stringify({ choices: [{ delta: { content: "par" } }] })}\n\n`)]);
    const controller = new AbortController();
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    const received: string[] = [];
    const run = (async () => {
      for await (const event of provider.stream({ messages: [{ role: "user", content: "x" }], signal: controller.signal })) {
        if (event.type === "text-delta") {
          received.push(event.delta);
          controller.abort();
        }
      }
    })();
    await expect(run).rejects.toBeInstanceOf(OperationAbortedError);
    expect(received).toEqual(["par"]);
  });

  it("raises errors reported inside the stream", async () => {
    const mock = mockFetch([sse([{ data: { choices: [{ delta: { content: "par" } }] } }, { data: { error: { message: "server overloaded" } } }])]);
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    await expect(collect(provider.stream({ messages: [{ role: "user", content: "x" }] }))).rejects.toThrow(/server overloaded/);
  });

  it("creates embeddings in input order", async () => {
    const mock = mockFetch([
      json({
        model: "text-embedding-3-small",
        data: [
          { index: 1, embedding: [0, 1] },
          { index: 0, embedding: [1, 0] },
        ],
        usage: { prompt_tokens: 4 },
      }),
    ]);
    const provider = openai({ model: "gpt-4.1", apiKey: KEY, fetch: mock.fetch });
    const result = await provider.embed?.({ input: ["a", "b"], dimensions: 2 });
    expect(result).toEqual({ embeddings: [[1, 0], [0, 1]], model: "text-embedding-3-small", usage: { inputTokens: 4 } });
    expect(mock.requests[0]?.url).toBe("https://api.openai.com/v1/embeddings");
    expect(mock.requests[0]?.body).toEqual({ model: "text-embedding-3-small", input: ["a", "b"], dimensions: 2 });
  });
});

describe("OpenAI-compatible adapters", () => {
  it("openrouter uses its endpoint and attribution headers", async () => {
    const mock = mockFetch([completion()]);
    await openrouter({ model: "anthropic/claude-sonnet-5", apiKey: KEY, siteUrl: "https://shop.example", appName: "Shop", fetch: mock.fetch }).generate({
      messages: [{ role: "user", content: "x" }],
      maxTokens: 10,
    });
    const sent = mock.requests[0];
    expect(sent?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(sent?.headers).toMatchObject({ "http-referer": "https://shop.example", "x-title": "Shop", authorization: `Bearer ${KEY}` });
    expect(sent?.body).toMatchObject({ max_tokens: 10 });
  });

  it("ollama needs no key and targets localhost", async () => {
    const mock = mockFetch([completion()]);
    const provider = ollama({ model: "llama3.2", fetch: mock.fetch });
    await provider.generate({ messages: [{ role: "user", content: "x" }] });
    expect(mock.requests[0]?.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(mock.requests[0]?.headers["authorization"]).toBeUndefined();
    expect(provider.capabilities()).toMatchObject({ jsonMode: true, jsonSchema: false, embeddings: false });
  });

  it("openai-compatible requires a baseURL and takes capability overrides", async () => {
    expect(() => openaiCompatible({ model: "m", baseURL: "" })).toThrow(/baseURL/);
    const mock = mockFetch([completion()]);
    const provider = openaiCompatible({ model: "m", baseURL: "http://localhost:8000/v1/", name: "vllm", capabilities: { tools: false }, fetch: mock.fetch });
    expect(provider.name).toBe("vllm");
    expect(provider.capabilities()).toMatchObject({ tools: false, jsonSchema: false });
    await provider.generate({ messages: [{ role: "user", content: "x" }] });
    expect(mock.requests[0]?.url).toBe("http://localhost:8000/v1/chat/completions");
  });
});
