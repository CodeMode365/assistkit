import { describe, expect, it } from "vitest";
import { createPlaygroundAssistant } from "../playground/assistant.js";

describe("playground assistant (mock model)", () => {
  it("answers plain messages with help text", async () => {
    const assistant = await createPlaygroundAssistant({});
    const result = await assistant.chat({ message: "hello there" });
    expect(result.status).toBe("completed");
    expect(result.content).toContain('You said: "hello there"');
  });

  it("calls the get_time tool and reports its result", async () => {
    const assistant = await createPlaygroundAssistant({});
    const result = await assistant.chat({ message: "What time is it?" });
    expect(result.toolCalls[0]).toMatchObject({ toolName: "get_time", status: "success" });
    expect(result.content).toContain("UTC");
  });

  it("pauses cancel_order for approval", async () => {
    const assistant = await createPlaygroundAssistant({});
    const result = await assistant.chat({ message: "Cancel order 42", conversationId: "c1", principal: { userId: "u1" } });
    expect(result.status).toBe("awaiting_approval");
    expect(result.pendingApprovals[0]).toMatchObject({ toolName: "cancel_order", description: "Cancel order 42" });
  });

  it.each([
    ["How long does a refund take?", "returns.md", "10 days"],
    ["What is the price of the Team plan?", "plans.csv", "$29"],
    ["How long is international shipping?", "shipping.html", "7 to 14 days"],
  ])("answers %j from %s", async (message, title, fact) => {
    const assistant = await createPlaygroundAssistant({});
    const result = await assistant.chat({ message });
    expect(result.content).toContain(fact);
    expect(result.sources).toMatchObject([{ title }]);
  });

  it("answers from an attached file", async () => {
    const assistant = await createPlaygroundAssistant({});
    const principal = { userId: "u1" };
    await assistant.documents.upload(principal, "c1", { name: "menu.txt", data: new TextEncoder().encode("The soup of the day is pumpkin.") });
    const result = await assistant.chat({ message: "Which soup is it?", conversationId: "c1", principal });
    expect(result.content).toContain("pumpkin");
    expect(result.sources).toMatchObject([{ title: "menu.txt" }]);
  });
});
