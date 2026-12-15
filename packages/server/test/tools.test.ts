import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createAssistant, createTool, ToolUserError, type AnyTool, type AssistantConfig, type AssistantEvent, type ChatInput, type ToolCallRecord } from "@assistkit/server";
import { createMockProvider, type MockResponder } from "@assistkit/core/testing";

/** Runs one model turn that calls `tool` with `args`, then answers "done". */
async function callOnce(tool: AnyTool, args: Record<string, unknown> | string, config: Partial<AssistantConfig> = {}, chat: Partial<ChatInput> = {}) {
  const responses: MockResponder[] = [{ toolCalls: [{ name: tool.name, arguments: args, id: "call_1" }] }, { content: "done" }];
  const provider = createMockProvider({ responses });
  const assistant = createAssistant({ name: "t", provider, tools: [tool], ...config });
  const result = await assistant.chat({ message: "go", ...chat });
  const record = result.toolCalls[0] as ToolCallRecord;
  const toolMessage = provider.requests[1]?.messages.find((message) => message.role === "tool");
  return { result, record, toolMessage: toolMessage?.role === "tool" ? toolMessage : undefined, provider, assistant };
}

const echoTool = createTool({
  name: "echo",
  description: "Echo the text",
  parameters: z.object({ text: z.string().max(20) }),
  execute: ({ text }) => ({ text }),
});

describe("tool execution", () => {
  it("validates arguments and returns errors to the model", async () => {
    const invalid = await callOnce(echoTool, { text: 5 });
    expect(invalid.record).toMatchObject({ status: "error", error: { code: "INVALID_ARGUMENTS" } });
    expect(invalid.toolMessage).toMatchObject({ isError: true });
    expect(invalid.toolMessage?.content).toMatch(/text/);

    const notJson = await callOnce(echoTool, "{oops");
    expect(notJson.record).toMatchObject({ status: "error", error: { code: "INVALID_ARGUMENTS" } });
  });

  it("reports unknown tools with the available names", async () => {
    const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "missing" }] }, { content: "ok" }] });
    const assistant = createAssistant({ name: "t", provider, tools: [echoTool] });
    const result = await assistant.chat({ message: "go" });
    expect(result.toolCalls[0]).toMatchObject({ status: "error", error: { code: "TOOL_NOT_FOUND" } });
    expect(result.toolCalls[0]?.error?.message).toContain("echo");
  });

  it("passes services, context, principal and scope to tools", async () => {
    let seen: unknown;
    const tool = createTool({
      name: "search",
      description: "Search",
      parameters: z.object({ q: z.string() }),
      execute: ({ q }, ctx) => {
        seen = { principal: ctx.principal, scope: ctx.scope, context: ctx.context, attempt: ctx.attempt };
        return (ctx.services["catalog"] as { search: (query: string) => string[] }).search(q);
      },
    });
    const { record } = await callOnce(
      tool,
      { q: "lamp" },
      { services: { catalog: { search: (q: string) => [`${q}-1`] } } },
      { principal: { userId: "u1", tenantId: "acme" }, context: { page: "/lamps" } },
    );
    expect(record).toMatchObject({ status: "success", result: ["lamp-1"] });
    expect(seen).toMatchObject({ principal: { userId: "u1" }, scope: { tenantId: "acme", userId: "u1" }, context: { page: "/lamps" }, attempt: 1 });
  });

  it("exposes ToolUserError messages but hides unexpected errors", async () => {
    const userError = createTool({
      name: "u",
      description: "u",
      parameters: z.object({}),
      execute: () => {
        throw new ToolUserError("Order 42 is already shipped.");
      },
    });
    const internal = createTool({
      name: "i",
      description: "i",
      parameters: z.object({}),
      execute: () => {
        throw new Error("SQL error near password_hash");
      },
    });
    expect((await callOnce(userError, {})).toolMessage?.content).toBe("Order 42 is already shipped.");
    const hidden = await callOnce(internal, {});
    expect(hidden.record).toMatchObject({ status: "error", error: { code: "TOOL_EXECUTION_ERROR" } });
    expect(hidden.toolMessage?.content).not.toContain("password_hash");
  });

  it("times out slow tools and aborts their signal", async () => {
    let aborted = false;
    const slow = createTool({
      name: "slow",
      description: "slow",
      parameters: z.object({}),
      timeoutMs: 20,
      execute: (_args, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener("abort", () => {
            aborted = true;
          });
          setTimeout(resolve, 500, "late");
        }),
    });
    const { record } = await callOnce(slow, {});
    expect(record).toMatchObject({ status: "error", error: { code: "EXECUTION_TIMEOUT" }, attempts: 1 });
    expect(aborted).toBe(true);
  });

  it("retries idempotent tools only", async () => {
    let calls = 0;
    const flaky = (idempotent: boolean) =>
      createTool({
        name: "flaky",
        description: "flaky",
        parameters: z.object({}),
        idempotent,
        retry: { initialDelayMs: 1, maxDelayMs: 2, jitter: false },
        execute: () => {
          calls += 1;
          if (calls < 3) throw new Error("transient");
          return "ok";
        },
      });
    expect((await callOnce(flaky(true), {})).record).toMatchObject({ status: "success", attempts: 3 });
    calls = 0;
    expect((await callOnce(flaky(false), {})).record).toMatchObject({ status: "error", attempts: 1 });
  });

  it("validates tool output and truncates long results", async () => {
    const badOutput = createTool({ name: "b", description: "b", parameters: z.object({}), output: z.object({ ok: z.boolean() }), execute: () => ({ ok: "yes" }) as unknown as { ok: boolean } });
    expect((await callOnce(badOutput, {})).record).toMatchObject({ status: "error", error: { code: "INVALID_TOOL_OUTPUT" } });
    const big = createTool({ name: "big", description: "big", parameters: z.object({}), execute: () => "x".repeat(500) });
    const { toolMessage } = await callOnce(big, {}, { limits: { maxToolResultChars: 100 } });
    expect(toolMessage?.content.startsWith("x".repeat(100))).toBe(true);
    expect(toolMessage?.content).toContain("truncated 400 characters");
  });

  it("runs calls concurrently but returns results to the model in request order", async () => {
    const delays: Record<string, number> = { a: 40, b: 5, c: 20 };
    let active = 0;
    let peak = 0;
    const wait = createTool({
      name: "wait",
      description: "wait",
      parameters: z.object({ id: z.string() }),
      execute: async ({ id }) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, delays[id]));
        active -= 1;
        return id;
      },
    });
    const provider = createMockProvider({
      responses: [{ toolCalls: ["a", "b", "c"].map((id) => ({ name: "wait", arguments: { id }, id })) }, { content: "done" }],
    });
    const assistant = createAssistant({ name: "t", provider, tools: [wait], limits: { maxConcurrentTools: 2 } });
    const result = await assistant.chat({ message: "go" });
    expect(peak).toBe(2);
    // Completion order: b (5 ms), then c (starts when b frees a slot, ends at 25 ms), then a (40 ms).
    expect(result.toolCalls.map((record) => record.toolCallId)).toEqual(["b", "c", "a"]);
    const order = provider.requests[1]?.messages.flatMap((message) => (message.role === "tool" ? [message.toolCallId] : []));
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("supports registering tools at runtime", async () => {
    const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "echo", arguments: { text: "hi" } }] }, { content: "done" }] });
    const assistant = createAssistant({ name: "t", provider });
    assistant.tools.register(echoTool);
    expect(() => {
      assistant.tools.register(echoTool);
    }).toThrow(/already registered/);
    expect(assistant.tools.list().map((tool) => tool.name)).toEqual(["echo"]);
    expect((await assistant.chat({ message: "go" })).toolCalls[0]).toMatchObject({ status: "success" });
    expect(assistant.tools.unregister("echo")).toBe(true);
    expect(assistant.tools.has("echo")).toBe(false);
  });
});

describe("tool permissions", () => {
  it("checks required permissions against the trusted principal", async () => {
    const refund = createTool({ name: "refund", description: "Refund", parameters: z.object({}), requires: ["orders:refund"], execute: () => "refunded" });
    const denied = await callOnce(refund, {}, {}, { principal: { userId: "u1", permissions: ["orders:read"] } });
    expect(denied.record).toMatchObject({ status: "denied", error: { code: "TOOL_PERMISSION_DENIED" } });
    const allowed = await callOnce(refund, {}, {}, { principal: { userId: "u1", permissions: ["orders:refund"] } });
    expect(allowed.record.status).toBe("success");
  });

  it("denies when authorize() rejects or throws", async () => {
    const own = createTool({
      name: "view_order",
      description: "View an order",
      parameters: z.object({ orderId: z.string() }),
      authorize: ({ principal, arguments: args }) => (args as { orderId: string }).orderId.startsWith(`${principal?.userId ?? "?"}-`),
      execute: ({ orderId }) => orderId,
    });
    expect((await callOnce(own, { orderId: "u2-9" }, {}, { principal: { userId: "u1" } })).record.status).toBe("denied");
    expect((await callOnce(own, { orderId: "u1-9" }, {}, { principal: { userId: "u1" } })).record.status).toBe("success");
    const throwing = createTool({
      name: "x",
      description: "x",
      parameters: z.object({}),
      authorize: () => {
        throw new Error("policy engine down");
      },
      execute: () => "ok",
    });
    expect((await callOnce(throwing, {})).record.status).toBe("denied");
  });

  it("hides disabled tools from the model and denies calls to them", async () => {
    const other = createTool({ name: "other", description: "Other", parameters: z.object({}), execute: () => "ok" });
    const { record, provider } = await callOnce(echoTool, { text: "x" }, { tools: [echoTool, other], toolPolicy: { permissions: { echo: "disabled" } } });
    expect(provider.requests[0]?.tools?.map((tool) => tool.name)).toEqual(["other"]);
    expect(record).toMatchObject({ status: "denied", error: { code: "TOOL_DISABLED" } });

    // With no tools offered, tool calls the model invents are ignored, never executed.
    const only = await callOnce(echoTool, { text: "x" }, { toolPolicy: { permissions: { echo: "disabled" } } });
    expect(only.provider.requests[0]?.tools).toBeUndefined();
    expect(only.result.toolCalls).toEqual([]);
  });

  it("lets beforeToolCall hooks deny calls", async () => {
    const { record } = await callOnce(echoTool, { text: "x" }, { hooks: { beforeToolCall: () => ({ deny: "Blocked by policy." }) } });
    expect(record).toMatchObject({ status: "denied", error: { code: "TOOL_DENIED_BY_POLICY", message: "Blocked by policy." } });
  });

  it("asks the approval handler for side-effecting tools", async () => {
    const cancel = createTool({ name: "cancel_order", description: "Cancel", parameters: z.object({ id: z.string() }), sideEffects: true, execute: ({ id }) => `cancelled ${id}` });
    const handler = vi.fn(() => ({ approved: false, reason: "Outside business hours" }));
    const denied = await callOnce(cancel, { id: "7" }, { approvals: { handler } });
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ toolName: "cancel_order", arguments: { id: "7" } }));
    expect(denied.record).toMatchObject({ status: "denied", error: { code: "APPROVAL_DENIED" } });
    expect(denied.toolMessage?.content).toContain("Outside business hours");
    const approved = await callOnce(cancel, { id: "7" }, { approvals: { handler: () => ({ approved: true }) } });
    expect(approved.record).toMatchObject({ status: "success", result: "cancelled 7" });
  });

  it("denies approval-gated calls in stateless runs without a handler", async () => {
    const cancel = createTool({ name: "cancel_order", description: "Cancel", parameters: z.object({}), permission: "approval", execute: () => "cancelled" });
    const { record } = await callOnce(cancel, {});
    expect(record).toMatchObject({ status: "denied", error: { code: "APPROVAL_REQUIRED" } });
  });
});

describe("human approval", () => {
  function approvalSetup() {
    const executed: string[] = [];
    const cancel = createTool({
      name: "cancel_order",
      description: "Cancel an order",
      parameters: z.object({ id: z.string() }),
      sideEffects: true,
      describeCall: ({ id }) => `Cancel order ${id}`,
      execute: ({ id }) => {
        executed.push(id);
        return `cancelled ${id}`;
      },
    });
    const lookup = createTool({ name: "lookup", description: "Lookup", parameters: z.object({}), execute: () => "status: open" });
    const provider = createMockProvider({
      responses: [
        { content: "Let me do that.", toolCalls: [{ name: "lookup", id: "l1" }, { name: "cancel_order", arguments: { id: "42" }, id: "c1" }] },
        (request) => ({
          content: `Final: ${request.messages
            .filter((message) => message.role === "tool")
            .map((message) => message.content)
            .join(" | ")}`,
        }),
      ],
    });
    const assistant = createAssistant({ name: "t", provider, tools: [cancel, lookup], approvals: { timeoutMs: 60_000 } });
    return { assistant, provider, executed };
  }
  const principal = { userId: "u1" };

  it("pauses, persists the pending run and resumes after approval", async () => {
    const { assistant, executed } = approvalSetup();
    const events: AssistantEvent[] = [];
    for await (const event of assistant.stream({ message: "cancel 42", conversationId: "c1", principal })) events.push(event);
    const paused = events.find((event) => event.type === "run.completed");
    expect(paused).toMatchObject({
      result: { status: "awaiting_approval", content: "", pendingApprovals: [{ toolCallId: "c1", toolName: "cancel_order", description: "Cancel order 42" }] },
    });
    expect(events.some((event) => event.type === "approval.required")).toBe(true);
    expect(executed).toEqual([]);
    expect((await assistant.conversations.get(principal, "c1"))?.pending?.calls).toHaveLength(1);

    const resumed = await assistant.resumeWithApprovals({ conversationId: "c1", principal, decisions: [{ toolCallId: "c1", approved: true }] }).result();
    expect(executed).toEqual(["42"]);
    expect(resumed).toMatchObject({ status: "completed", content: "Final: status: open | cancelled 42" });
    expect((await assistant.conversations.get(principal, "c1"))?.pending).toBeUndefined();
    const roles = (await assistant.conversations.messages(principal, "c1")).map((message) => message.role);
    expect(roles).toEqual(["user", "assistant", "tool", "tool", "assistant"]);
  });

  it("treats a missing decision as a denial", async () => {
    const { assistant, executed } = approvalSetup();
    await assistant.chat({ message: "cancel 42", conversationId: "c1", principal });
    const resumed = await assistant.resumeWithApprovals({ conversationId: "c1", principal, decisions: [] }).result();
    expect(executed).toEqual([]);
    expect(resumed.toolCalls[0]).toMatchObject({ status: "denied", error: { code: "APPROVAL_DENIED" } });
    expect(resumed.content).toContain("did not approve");
  });

  it("denies pending actions when the user sends a new message instead", async () => {
    const { assistant, executed } = approvalSetup();
    await assistant.chat({ message: "cancel 42", conversationId: "c1", principal });
    await assistant.chat({ message: "never mind", conversationId: "c1", principal });
    expect(executed).toEqual([]);
    const tools = (await assistant.conversations.messages(principal, "c1")).filter((message) => message.role === "tool");
    expect(tools.at(-1)?.content).toContain("moved on without approving");
    // Tool results stay adjacent to the assistant turn that requested them.
    const roles = (await assistant.conversations.messages(principal, "c1")).map((message) => message.role);
    expect(roles).toEqual(["user", "assistant", "tool", "tool", "user", "assistant"]);
    expect((await assistant.conversations.get(principal, "c1"))?.pending).toBeUndefined();
  });

  it("rejects resume without a pending run and from another user", async () => {
    const { assistant } = approvalSetup();
    await expect(assistant.resumeWithApprovals({ conversationId: "nope", principal, decisions: [] }).result()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await assistant.chat({ message: "cancel 42", conversationId: "c1", principal });
    await expect(
      assistant.resumeWithApprovals({ conversationId: "c1", principal: { userId: "intruder" }, decisions: [{ toolCallId: "c1", approved: true }] }).result(),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("expires stale approvals", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { assistant, executed } = approvalSetup();
      await assistant.chat({ message: "cancel 42", conversationId: "c1", principal });
      vi.setSystemTime(Date.now() + 61_000);
      const resumed = await assistant.resumeWithApprovals({ conversationId: "c1", principal, decisions: [{ toolCallId: "c1", approved: true }] }).result();
      expect(executed).toEqual([]);
      expect(resumed.toolCalls[0]?.error?.message).toContain("expired");
    } finally {
      vi.useRealTimers();
    }
  });
});
