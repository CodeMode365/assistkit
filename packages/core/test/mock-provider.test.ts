import { describe, expect, it } from "vitest";
import { createMockProvider, deterministicEmbedding } from "@assistkit/core/testing";
import type { ModelStreamEvent } from "@assistkit/core";

describe("mock provider", () => {
  it("returns scripted turns in order and records requests", async () => {
    const provider = createMockProvider({
      responses: [{ toolCalls: [{ name: "lookup", arguments: { id: 1 } }] }, { content: "done" }],
    });
    const first = await provider.generate({ messages: [{ role: "user", content: "hi" }] });
    expect(first.finishReason).toBe("tool_calls");
    expect(first.toolCalls[0]).toMatchObject({ name: "lookup", arguments: '{"id":1}' });
    const second = await provider.generate({ messages: [{ role: "user", content: "hi" }] });
    expect(second.content).toBe("done");
    expect(provider.requests).toHaveLength(2);
  });

  it("echoes the last user message when the script is exhausted", async () => {
    const provider = createMockProvider();
    const response = await provider.generate({ messages: [{ role: "user", content: "ping" }] });
    expect(response.content).toBe("Echo: ping");
  });

  it("streams text deltas followed by a finish event", async () => {
    const provider = createMockProvider({ responses: [{ content: "hello world" }], chunkSize: 4 });
    const events: ModelStreamEvent[] = [];
    for await (const event of provider.stream({ messages: [] })) events.push(event);
    expect(events.flatMap((event) => (event.type === "text-delta" ? [event.delta] : []))).toEqual([
      "hell",
      "o wo",
      "rld",
    ]);
    expect(events.at(-1)?.type).toBe("finish");
  });

  it("produces normalised embeddings where similar texts score higher", () => {
    const dot = (a: number[], b: number[]): number => a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0);
    const refund = deterministicEmbedding("refund policy for orders", 64);
    const similar = deterministicEmbedding("what is the refund policy", 64);
    const unrelated = deterministicEmbedding("zebra migration patterns", 64);
    expect(dot(refund, refund)).toBeCloseTo(1, 5);
    expect(dot(refund, similar)).toBeGreaterThan(dot(refund, unrelated));
  });
});
