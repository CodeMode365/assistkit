/**
 * Runs the code examples from the Testing and Browser client guides, so the docs cannot drift
 * from what the packages actually do.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createMockProvider, type MockResponder, type MockTurn } from "@assistkit/core/testing";
import { createKnowledge, text } from "@assistkit/knowledge";
import { createAssistant, createTool } from "@assistkit/server";
import { createAssistantHandler } from "@assistkit/server/http";
import { createAssistantClient, createChatStore } from "@assistkit/client";
import { getOrder } from "../src/playground/runtime";

const refundOrder = createTool({
  name: "refund_order",
  description: "Refund an order",
  parameters: z.object({ orderId: z.string(), amount: z.number() }),
  requires: ["orders:refund"],
  execute: ({ orderId }) => ({ orderId, refunded: true }),
});

describe("Testing guide examples", () => {
  it("first test: tool call then answer", async () => {
    const model = createMockProvider({
      responses: [{ toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] }, { content: "Order 42 has shipped." }],
    });
    const assistant = createAssistant({ name: "test", provider: model, tools: [getOrder] });
    const result = await assistant.chat({ message: "Where is order 42?" });
    expect(result.toolCalls[0]).toMatchObject({ toolName: "get_order", status: "success" });
    expect(result.content).toBe("Order 42 has shipped.");
    await assistant.shutdown();
  });

  it("function responder reacts to tool results", async () => {
    const model = createMockProvider({
      fallback: (request) => {
        const last = request.messages.at(-1);
        if (last?.role === "tool") return { content: `The tool said: ${last.content}` };
        return { toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] };
      },
    });
    const assistant = createAssistant({ name: "test", provider: model, tools: [getOrder] });
    const result = await assistant.chat({ message: "Where is order 42?" });
    expect(result.content).toMatch(/^The tool said: .*shipped/);
    expect(model.requests[0]?.tools?.map((tool) => tool.name)).toEqual(["get_order"]);
    await assistant.shutdown();
  });

  it("note in the guide: requests share one growing message list", async () => {
    // If this starts failing, the runtime now copies messages per request: remove the note in Testing.tsx.
    const seen: string[][] = [];
    const record = (turn: MockTurn): MockResponder => (request) => {
      seen.push(request.messages.map((message) => message.role));
      return turn;
    };
    const model = createMockProvider({
      responses: [record({ toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] }), record({ content: "done" })],
    });
    const assistant = createAssistant({ name: "test", provider: model, tools: [getOrder] });
    await assistant.chat({ message: "hi" });
    expect(seen[0]).toEqual(["system", "user"]);
    expect(model.requests[0]?.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool"]);
    await assistant.shutdown();
  });

  it("permission test: refund without permission is denied", async () => {
    const model = createMockProvider({
      responses: [{ toolCalls: [{ name: "refund_order", arguments: { orderId: "42", amount: 10 } }] }, { content: "ok" }],
    });
    const assistant = createAssistant({ name: "test", provider: model, tools: [refundOrder] });
    const result = await assistant.chat({ message: "Refund 42", principal: { userId: "u1", permissions: [] } });
    expect(result.toolCalls[0]).toMatchObject({ status: "denied", error: { code: "TOOL_PERMISSION_DENIED" } });
    await assistant.shutdown();
  });

  it("streaming test: stopping mid-answer ends with ABORTED", async () => {
    const model = createMockProvider({ responses: [{ content: "A long answer ".repeat(50) }], chunkDelayMs: 5 });
    const assistant = createAssistant({ name: "test", provider: model });
    const run = assistant.stream({ message: "Tell me everything" });
    const types: string[] = [];
    for await (const event of run) {
      types.push(event.type);
      if (types.filter((type) => type === "text.delta").length === 3) run.abort();
    }
    await expect(run.result()).rejects.toMatchObject({ code: "ABORTED" });
    await assistant.shutdown();
  });

  it("HTTP test and client test against the handler", async () => {
    const assistant = createAssistant({ name: "test", provider: createMockProvider() });
    const handler = createAssistantHandler(assistant, {
      basePath: "/api/assistant",
      authenticate: ({ request }) => (request.headers.get("authorization") === "Bearer test-user" ? { userId: "test-user" } : null),
    });
    const response = await handler(
      new Request("http://test/api/assistant/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Hi" }),
      }),
    );
    expect(response.status).toBe(401);

    const client = createAssistantClient({
      endpoint: "/api/assistant",
      fetch: (input, init) => handler(new Request(input instanceof Request ? input : new URL(String(input), "http://test"), init)),
      headers: { authorization: "Bearer test-user" },
    });
    const chat = createChatStore(client);
    await chat.send("Hi");
    expect(chat.getState().messages.at(-1)?.content).toBe("Echo: Hi");
    chat.destroy();
    await assistant.shutdown();
  });
});

describe("Documents guide examples", () => {
  it("returns the cited source", async () => {
    const model = createMockProvider({
      responses: [{ toolCalls: [{ name: "search_documents", arguments: { query: "refunds" } }] }, { content: "Refunds are paid within thirty days [1]." }],
    });
    const knowledge = createKnowledge({
      embedder: { provider: createMockProvider() },
      sources: [text({ name: "faq.md", url: "/faq", content: "# Refunds\nRefunds are paid within thirty days." })],
      parsing: { isolation: "inline" }, // the worker file exists only in the built package
    });
    const assistant = createAssistant({ name: "test", provider: model, knowledge });
    const result = await assistant.chat({ message: "How long do refunds take?" });
    expect(result.sources).toMatchObject([{ number: 1, title: "faq.md", location: "Refunds", url: "/faq" }]);
    await assistant.shutdown();
  });

  it("indexes once per deployment and reports what changed", async () => {
    const knowledge = createKnowledge({ embedder: { provider: createMockProvider() }, sources: [text({ name: "a.md", content: "Hello" })], syncOnInitialize: false, parsing: { isolation: "inline" } });
    expect(await knowledge.sync()).toEqual({ added: 1, updated: 0, unchanged: 0, removed: 0, failed: [] });
  });
});
