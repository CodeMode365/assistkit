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
});
