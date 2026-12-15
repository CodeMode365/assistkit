import { describe, expect, it } from "vitest";
import { ContextLimitError, ExecutionTimeoutError, OperationAbortedError, ProviderAuthenticationError, ProviderError, RateLimitError } from "@assistkit/core";
import { anthropic, toAnthropicMessages } from "@assistkit/providers/anthropic";
import { collect, hangingStream, json, mockFetch, NO_RETRY, sse } from "./helpers.js";

const KEY = "sk-ant-test-secret";

function message(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig-abc" },
      { type: "text", text: "Hello!" },
    ],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 20, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 },
    ...overrides,
  };
}

describe("anthropic adapter", () => {
  it("calls the Messages API with refusal fallbacks, caching and structured output", async () => {
    const mock = mockFetch([json(message())]);
    const provider = anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY, effort: "high" });
    const response = await provider.generate({
      messages: [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "Hi" },
      ],
      stop: ["END"],
      responseFormat: { type: "json", schema: { type: "object", properties: { a: { type: "string" } } } },
    });
    expect(response).toMatchObject({ content: "Hello!", finishReason: "stop", model: "claude-opus-5-5", id: "msg_1" });
    expect(response.usage).toEqual({ inputTokens: 120, outputTokens: 5, totalTokens: 125 });

    const sent = mock.requests[0];
    expect(sent?.url).toContain("/v1/messages");
    // SDK 1.x sends the API key as a bearer token.
    expect(sent?.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(sent?.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(sent?.body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      system: "You are helpful.",
      messages: [{ role: "user", content: "Hi" }],
      stop_sequences: ["END"],
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: { type: "object", properties: { a: { type: "string" } } } } },
    });
    expect(sent?.body).not.toHaveProperty("temperature");
    expect(sent?.body).not.toHaveProperty("thinking");
  });

  it("skips the fallback beta for models without it and when disabled", async () => {
    const mock = mockFetch([json(message({ model: "claude-haiku-5-5" })), json(message())]);
    await anthropic({ model: "claude-haiku-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY }).generate({ messages: [{ role: "user", content: "x" }] });
    await anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY, refusalFallback: false }).generate({ messages: [{ role: "user", content: "x" }] });
    for (const request of mock.requests) {
      expect(request.headers["anthropic-beta"]).toBeUndefined();
      expect(request.body).not.toHaveProperty("fallbacks");
    }
  });

  it("reports capabilities without sampling parameters", () => {
    expect(anthropic({ model: "claude-opus-5-5", apiKey: KEY }).capabilities()).toMatchObject({ temperature: false, topP: false, tools: true, jsonSchema: true, embeddings: false });
  });

  it("returns tool calls and replays the exact assistant content in the same run", async () => {
    const assistantContent = [
      { type: "thinking", thinking: "", signature: "sig-1" },
      { type: "tool_use", id: "toolu_1", name: "lookup", input: { sku: "A1" } },
      { type: "tool_use", id: "toolu_2", name: "lookup", input: { sku: "B2" } },
    ];
    const mock = mockFetch([json(message({ content: assistantContent, stop_reason: "tool_use" })), json(message())]);
    const provider = anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY });
    const tools = [{ name: "lookup", description: "Find", parameters: { type: "object", properties: { sku: { type: "string" } } } }];
    const first = await provider.generate({ messages: [{ role: "user", content: "Check A1 and B2" }], tools, toolChoice: "required" });
    expect(first.finishReason).toBe("tool_calls");
    expect(first.toolCalls).toEqual([
      { id: "toolu_1", name: "lookup", arguments: '{"sku":"A1"}' },
      { id: "toolu_2", name: "lookup", arguments: '{"sku":"B2"}' },
    ]);
    // Forced tool choice is not sent: current models reject it.
    expect(mock.requests[0]?.body).not.toHaveProperty("tool_choice");
    expect(mock.requests[0]?.body).toMatchObject({ tools: [{ name: "lookup", description: "Find", input_schema: tools[0]?.parameters }] });

    await provider.generate({
      messages: [
        { role: "user", content: "Check A1 and B2" },
        { role: "assistant", content: first.content, toolCalls: first.toolCalls, providerMetadata: first.providerMetadata },
        { role: "tool", toolCallId: "toolu_1", toolName: "lookup", content: "3 left" },
        { role: "tool", toolCallId: "toolu_2", toolName: "lookup", content: "not found", isError: true },
      ],
      tools,
    });
    expect(mock.requests[1]?.body).toMatchObject({
      messages: [
        { role: "user", content: "Check A1 and B2" },
        { role: "assistant", content: assistantContent },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: "3 left" },
            { type: "tool_result", tool_use_id: "toolu_2", content: "not found", is_error: true },
          ],
        },
      ],
    });
  });

  it("rebuilds assistant turns without replay data from text and tool calls", () => {
    const { messages } = toAnthropicMessages([
      { role: "user", content: "q" },
      { role: "assistant", content: "Looking", toolCalls: [{ id: "t1", name: "f", arguments: "not json" }] },
      { role: "tool", toolCallId: "t1", toolName: "f", content: "ok" },
      { role: "assistant", content: "Done" },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "q" },
      { role: "assistant", content: [{ type: "text", text: "Looking" }, { type: "tool_use", id: "t1", name: "f", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
      { role: "assistant", content: [{ type: "text", text: "Done" }] },
    ]);
  });

  it("never returns tool calls from refused or truncated turns", async () => {
    const toolUse = [{ type: "tool_use", id: "toolu_1", name: "lookup", input: { sku: "A" } }];
    const mock = mockFetch([json(message({ content: toolUse, stop_reason: "refusal" })), json(message({ content: toolUse, stop_reason: "max_tokens" }))]);
    const provider = anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY });
    const refused = await provider.generate({ messages: [{ role: "user", content: "x" }] });
    expect(refused).toMatchObject({ toolCalls: [], finishReason: "content_filter" });
    const truncated = await provider.generate({ messages: [{ role: "user", content: "x" }] });
    expect(truncated).toMatchObject({ toolCalls: [], finishReason: "length" });
  });

  it("streams text deltas and finishes with the final message", async () => {
    const final = message({ content: [{ type: "text", text: "Hi there" }] });
    const mock = mockFetch([
      sse([
        { event: "message_start", data: { type: "message_start", message: { ...final, content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 1 } } } },
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: " there" } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ]),
    ]);
    const provider = anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY });
    const events = await collect(provider.stream({ messages: [{ role: "user", content: "x" }] }));
    expect(events.map((event) => event.type)).toEqual(["text-delta", "text-delta", "finish"]);
    const finish = events.at(-1);
    if (finish?.type !== "finish") throw new Error("missing finish");
    expect(finish.response).toMatchObject({ content: "Hi there", finishReason: "stop", usage: { outputTokens: 4 } });
    expect(mock.requests[0]?.body).toMatchObject({ stream: true, max_tokens: 64000 });
  });

  it("maps SDK errors to normalized errors", async () => {
    const cases: [Response, new (...args: never[]) => Error][] = [
      [json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401), ProviderAuthenticationError],
      [json({ type: "error", error: { type: "rate_limit_error", message: "slow" } }, 429, { "retry-after": "3" }), RateLimitError],
      [json({ type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 2000000 tokens > 1000000 maximum" } }, 400), ContextLimitError],
      [json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529), ProviderError],
    ];
    for (const [reply, type] of cases) {
      const mock = mockFetch([reply]);
      const error = await anthropic({ model: "claude-haiku-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY })
        .generate({ messages: [{ role: "user", content: "x" }] })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(type);
      expect((error as Error).message).not.toContain(KEY);
      if (error instanceof RateLimitError) expect(error.retryAfterMs).toBe(3000);
      if (type === ProviderError) expect((error as ProviderError).retryable).toBe(true);
    }
  });

  it("retries through the SDK and maps timeouts", async () => {
    const overloaded = json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529, { "retry-after-ms": "1" });
    const mock = mockFetch([overloaded, json(message())]);
    const provider = anthropic({ model: "claude-haiku-5-5", apiKey: KEY, fetch: mock.fetch, retry: { maxAttempts: 2 } });
    expect((await provider.generate({ messages: [{ role: "user", content: "x" }] })).content).toBe("Hello!");
    expect(mock.requests).toHaveLength(2);

    const slow = anthropic({
      model: "claude-haiku-5-5",
      apiKey: KEY,
      timeoutMs: 20,
      retry: NO_RETRY,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    });
    await expect(slow.generate({ messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(ExecutionTimeoutError);
  });

  it("cancels an in-flight stream", async () => {
    const start = `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { ...message(), content: [], stop_reason: null } })}\n\nevent: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "par" } })}\n\n`;
    const mock = mockFetch([(_request, signal) => hangingStream(signal, start)]);
    const controller = new AbortController();
    const provider = anthropic({ model: "claude-opus-5-5", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY });
    const run = (async () => {
      for await (const event of provider.stream({ messages: [{ role: "user", content: "x" }], signal: controller.signal })) {
        if (event.type === "text-delta") controller.abort();
      }
    })();
    await expect(run).rejects.toBeInstanceOf(OperationAbortedError);
  });
});
