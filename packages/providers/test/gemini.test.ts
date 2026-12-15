import { describe, expect, it } from "vitest";
import { ContextLimitError, ExecutionTimeoutError, ProviderAuthenticationError, ProviderError } from "@assistkit/core";
import { gemini, toGeminiSchema } from "@assistkit/providers/gemini";
import { collect, FAST_RETRY, json, mockFetch, NO_RETRY, sse } from "./helpers.js";

const KEY = "AIza-test-secret";

describe("gemini adapter", () => {
  it("requires an API key", () => {
    expect(() => gemini({ model: "gemini-2.5-flash" })).toThrow(ProviderAuthenticationError);
  });

  it("sends the key in a header, never in the URL, and maps the body", async () => {
    const mock = mockFetch([
      json({
        candidates: [{ content: { parts: [{ text: "thinking...", thought: true }, { text: "Hi there" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 2, thoughtsTokenCount: 5, totalTokenCount: 15 },
        modelVersion: "gemini-2.5-flash-001",
        responseId: "r1",
      }),
    ]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch });
    const response = await provider.generate({
      messages: [
        { role: "system", content: "Be kind." },
        { role: "user", content: "Hello" },
      ],
      temperature: 0.5,
      maxTokens: 100,
      responseFormat: { type: "json", schema: { type: "object" } },
    });
    expect(response).toMatchObject({ content: "Hi there", finishReason: "stop", model: "gemini-2.5-flash-001", id: "r1" });
    expect(response.usage).toEqual({ inputTokens: 8, outputTokens: 7, totalTokens: 15 });
    const sent = mock.requests[0];
    expect(sent?.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    expect(sent?.url).not.toContain(KEY);
    expect(sent?.headers["x-goog-api-key"]).toBe(KEY);
    expect(sent?.body).toEqual({
      contents: [{ role: "user", parts: [{ text: "Hello" }] }],
      systemInstruction: { parts: [{ text: "Be kind." }] },
      generationConfig: { temperature: 0.5, maxOutputTokens: 100, responseMimeType: "application/json", responseJsonSchema: { type: "object" } },
    });
  });

  it("returns function calls and replays thought signatures", async () => {
    const mock = mockFetch([
      json({
        candidates: [{ content: { parts: [{ functionCall: { name: "lookup", args: { sku: "A1" }, id: "fc1" }, thoughtSignature: "sig-123" }] }, finishReason: "STOP" }],
      }),
      json({ candidates: [{ content: { parts: [{ text: "In stock" }] }, finishReason: "STOP" }] }),
    ]);
    const provider = gemini({ model: "gemini-2.5-pro", apiKey: KEY, fetch: mock.fetch });
    const tools = [{ name: "lookup", description: "Find product", parameters: { type: "object", properties: { sku: { type: "string" } }, additionalProperties: false } }];
    const first = await provider.generate({ messages: [{ role: "user", content: "Is A1 in stock?" }], tools, toolChoice: "required" });
    expect(first.finishReason).toBe("tool_calls");
    const call = first.toolCalls[0];
    expect(call).toEqual({ id: "fc1", name: "lookup", arguments: '{"sku":"A1"}', providerMetadata: { thoughtSignature: "sig-123" } });
    expect(mock.requests[0]?.body).toMatchObject({
      tools: [{ functionDeclarations: [{ name: "lookup", description: "Find product", parameters: { type: "object", properties: { sku: { type: "string" } } } }] }],
      toolConfig: { functionCallingConfig: { mode: "ANY" } },
    });
    if (!call) return;
    await provider.generate({
      messages: [
        { role: "user", content: "Is A1 in stock?" },
        { role: "assistant", content: "", toolCalls: [call] },
        { role: "tool", toolCallId: "fc1", toolName: "lookup", content: '{"stock":3}' },
      ],
      tools,
    });
    expect(mock.requests[1]?.body).toMatchObject({
      contents: [
        { role: "user", parts: [{ text: "Is A1 in stock?" }] },
        { role: "model", parts: [{ functionCall: { name: "lookup", args: { sku: "A1" }, id: "fc1" }, thoughtSignature: "sig-123" }] },
        { role: "user", parts: [{ functionResponse: { name: "lookup", id: "fc1", response: { result: '{"stock":3}' } } }] },
      ],
    });
  });

  it("streams text and function calls", async () => {
    const mock = mockFetch([
      sse([
        { data: { candidates: [{ content: { parts: [{ text: "Let me " }] } }] } },
        { data: { candidates: [{ content: { parts: [{ text: "check." }] } }] } },
        { data: { candidates: [{ content: { parts: [{ functionCall: { name: "lookup", args: { sku: "B2" } } }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 } } },
      ]),
    ]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch });
    const events = await collect(provider.stream({ messages: [{ role: "user", content: "B2?" }] }));
    expect(mock.requests[0]?.url).toContain(":streamGenerateContent?alt=sse");
    expect(events.map((event) => event.type)).toEqual(["text-delta", "text-delta", "tool-call", "finish"]);
    const finish = events.at(-1);
    if (finish?.type !== "finish") throw new Error("missing finish");
    expect(finish.response).toMatchObject({ content: "Let me check.", finishReason: "tool_calls", usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } });
    expect(finish.response.toolCalls[0]).toMatchObject({ name: "lookup", arguments: '{"sku":"B2"}' });
  });

  it("maps blocked prompts and safety stops to content_filter", async () => {
    const mock = mockFetch([json({ promptFeedback: { blockReason: "SAFETY" } }), json({ candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] })]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch });
    expect((await provider.generate({ messages: [{ role: "user", content: "x" }] })).finishReason).toBe("content_filter");
    expect((await provider.generate({ messages: [{ role: "user", content: "x" }] })).finishReason).toBe("content_filter");
  });

  it("retries retryable failures and times out slow requests", async () => {
    const mock = mockFetch([json({ error: { message: "unavailable" } }, 503), json({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch, retry: FAST_RETRY });
    expect((await provider.generate({ messages: [{ role: "user", content: "x" }] })).content).toBe("ok");
    expect(mock.requests).toHaveLength(2);

    const slow = gemini({
      model: "gemini-2.5-flash",
      apiKey: KEY,
      timeoutMs: 20,
      retry: NO_RETRY,
      fetch: (_input, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason as Error);
          });
        }),
    });
    await expect(slow.generate({ messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(ExecutionTimeoutError);
  });

  it("raises errors reported inside the stream", async () => {
    const mock = mockFetch([sse([{ data: { error: { code: 500, message: "internal" } } }])]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch });
    await expect(collect(provider.stream({ messages: [{ role: "user", content: "x" }] }))).rejects.toBeInstanceOf(ProviderError);
  });

  it("recognises context-limit errors", async () => {
    const mock = mockFetch([json({ error: { message: "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576)." } }, 400)]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch, retry: NO_RETRY });
    await expect(provider.generate({ messages: [{ role: "user", content: "x" }] })).rejects.toBeInstanceOf(ContextLimitError);
  });

  it("creates batch embeddings", async () => {
    const mock = mockFetch([json({ embeddings: [{ values: [1, 2] }, { values: [3, 4] }] })]);
    const provider = gemini({ model: "gemini-2.5-flash", apiKey: KEY, fetch: mock.fetch });
    const result = await provider.embed?.({ input: ["a", "b"], dimensions: 2 });
    expect(result).toEqual({ embeddings: [[1, 2], [3, 4]], model: "gemini-embedding-001" });
    expect(mock.requests[0]?.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents");
    expect(mock.requests[0]?.body).toMatchObject({ requests: [{ model: "models/gemini-embedding-001", content: { parts: [{ text: "a" }] }, outputDimensionality: 2 }, {}] });
  });

  it("converts JSON Schema to the supported OpenAPI subset", () => {
    expect(
      toGeminiSchema({
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        additionalProperties: false,
        properties: {
          note: { type: ["string", "null"], description: "optional" },
          kind: { const: "a" },
          tags: { type: "array", items: { type: "string", default: "x" } },
        },
        required: ["kind"],
      }),
    ).toEqual({
      type: "object",
      properties: {
        note: { type: "string", nullable: true, description: "optional" },
        kind: { enum: ["a"] },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["kind"],
    });
  });
});
