import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  AssistantConfigurationError,
  BudgetExceededError,
  ExecutionTimeoutError,
  OperationAbortedError,
  OutputValidationError,
  OverloadedError,
  ProviderError,
  ShuttingDownError,
  ValidationError,
  createAssistant,
  createTool,
  type AssistantConfig,
  type AssistantEvent,
  type TelemetryEvent,
} from "@assistkit/server";
import { createMockProvider, type MockProvider } from "@assistkit/core/testing";

function setup(overrides: Partial<AssistantConfig> = {}, provider: MockProvider = createMockProvider()) {
  const assistant = createAssistant({ name: "Shop helper", provider, ...overrides });
  return { assistant, provider };
}

function systemPrompt(provider: MockProvider, index = 0): string {
  const message = provider.requests[index]?.messages[0];
  return message?.role === "system" ? message.content : "";
}

describe("createAssistant", () => {
  it("validates configuration with path-specific issues", () => {
    const error = (() => {
      try {
        createAssistant({ name: "", provider: { type: "openai", model: "m", baseURL: "ftp://x" }, limits: { maxSteps: 0 }, extra: true } as unknown as AssistantConfig);
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(AssistantConfigurationError);
    const paths = (error as AssistantConfigurationError).issues.map((issue) => issue.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "provider.baseURL", "limits.maxSteps", ""]));
    expect((error as Error).message).toContain("limits.maxSteps");
  });

  it("rejects invalid tool definitions at construction", () => {
    expect(() =>
      setup({
        tools: [createTool({ name: "bad name!", description: "x", parameters: z.object({}), execute: () => "ok" })],
      }),
    ).toThrow(AssistantConfigurationError);
  });

  it("resolves a provider config through @assistkit/providers", async () => {
    const assistant = createAssistant({ name: "a", provider: { type: "openai", model: "gpt-4.1", apiKey: "sk-secret-1234567890" } });
    await assistant.initialize();
    expect(assistant.state).toBe("ready");
    const config = assistant.getConfig();
    expect(JSON.stringify(config)).not.toContain("sk-secret-1234567890");
    expect((config["provider"] as Record<string, unknown>)["apiKey"]).toBe("[REDACTED]");
    await assistant.shutdown();
  });

  it("fails initialization when tools are registered for a model without tool support", async () => {
    const { assistant } = setup(
      { tools: [createTool({ name: "lookup", description: "Look up", parameters: z.object({}), execute: () => "ok" })] },
      createMockProvider({ capabilities: { tools: false } }),
    );
    await expect(assistant.initialize()).rejects.toThrow(/does not support tool calling/);
    expect(assistant.state).toBe("created");
  });
});

describe("chat", () => {
  it("answers, reports usage and builds a system prompt with identity, behavior and the security policy", async () => {
    const { assistant, provider } = setup({
      description: "Helps customers of Example Shop",
      instructions: "Recommend products from the catalog only.",
      behavior: { tone: "friendly", responseStyle: "concise", rules: ["Never discuss competitors."], language: "English" },
    });
    const result = await assistant.chat({ message: "Hello there" });
    expect(result).toMatchObject({ status: "completed", content: "Echo: Hello there", finishReason: "stop", steps: 1, conversationId: undefined });
    expect(result.usage?.totalTokens).toBeGreaterThan(0);
    const prompt = systemPrompt(provider);
    expect(prompt).toContain("Shop helper");
    expect(prompt).toContain("Recommend products from the catalog only.");
    expect(prompt).toContain("Never discuss competitors.");
    expect(prompt).toContain("friendly");
    expect(prompt).toMatch(/security/i);
  });

  it("persists conversations and replays history", async () => {
    const { assistant, provider } = setup();
    const principal = { userId: "u1" };
    await assistant.chat({ message: "My name is Ada", conversationId: "c1", principal });
    await assistant.chat({ message: "What is my name?", conversationId: "c1", principal });
    const second = provider.requests[1]?.messages.map((message) => `${message.role}:${message.content}`);
    expect(second?.slice(1)).toEqual(["user:My name is Ada", "assistant:Echo: My name is Ada", "user:What is my name?"]);
    const conversation = await assistant.conversations.get(principal, "c1");
    expect(conversation?.title).toBe("My name is Ada");
    const messages = await assistant.conversations.messages(principal, "c1");
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("validates input", async () => {
    const { assistant } = setup({ limits: { maxInputChars: 10 } });
    await expect(assistant.chat({ message: "   " })).rejects.toBeInstanceOf(ValidationError);
    await expect(assistant.chat({ message: "x".repeat(11) })).rejects.toBeInstanceOf(ValidationError);
    await expect(assistant.chat({ message: "hi", conversationId: "../etc/passwd" })).rejects.toBeInstanceOf(ValidationError);
    await expect(assistant.chat({ message: "hi", depth: 4 })).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it("drops sampling settings the model does not support", async () => {
    const provider = createMockProvider({ capabilities: { temperature: false } });
    const { assistant } = setup({ generation: { temperature: 0.3, maxTokens: 99 } }, provider);
    await assistant.chat({ message: "hi" });
    expect(provider.requests[0]).toMatchObject({ maxTokens: 99 });
    expect(provider.requests[0]?.temperature).toBeUndefined();
  });

  it("folds the system prompt into the first user turn when system messages are unsupported", async () => {
    const provider = createMockProvider({ capabilities: { systemMessages: false } });
    const { assistant } = setup({}, provider);
    await assistant.chat({ message: "hi" });
    const messages = provider.requests[0]?.messages ?? [];
    expect(messages.some((message) => message.role === "system")).toBe(false);
    expect(messages[0]?.content).toContain("Shop helper");
    expect(messages[0]?.content.endsWith("hi")).toBe(true);
  });

  it("replaces an empty model answer with the fallback message", async () => {
    const { assistant } = setup({ behavior: { fallbackMessage: "Sorry, try again." } }, createMockProvider({ responses: [{ content: "" }] }));
    expect((await assistant.chat({ message: "hi" })).content).toBe("Sorry, try again.");
  });

  it("propagates provider failures as normalized errors and emits telemetry", async () => {
    const failure = new ProviderError("upstream down", { provider: "mock", retryable: true });
    const { assistant } = setup({}, createMockProvider({ responses: [{ error: failure }] }));
    const events: TelemetryEvent[] = [];
    assistant.on("*", (event) => events.push(event));
    await expect(assistant.chat({ message: "hi" })).rejects.toBe(failure);
    expect(events.map((event) => event.type)).toEqual(["run.started", "provider.request", "provider.error", "run.failed"]);
  });

  it("wraps unexpected errors without exposing them", async () => {
    const { assistant } = setup({}, createMockProvider({ responses: [{ error: new Error("db password=hunter2") }] }));
    const error = await assistant.chat({ message: "hi" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).expose).toBe(false);
    expect((error as ProviderError).message).not.toContain("hunter2");
  });

  it("runs hooks and estimates cost", async () => {
    const beforeRun = vi.fn();
    const afterRun = vi.fn();
    const { assistant } = setup(
      { hooks: { beforeRun, afterRun }, observability: { pricing: { "mock-model": { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 } } } },
      createMockProvider({ model: "mock-model", responses: [{ content: "ok", usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 } }] }),
    );
    const result = await assistant.chat({ message: "hi", principal: { userId: "u1", tenantId: "t1" } });
    expect(result.estimatedCostUsd).toBe(5);
    expect(beforeRun).toHaveBeenCalledWith(expect.objectContaining({ scope: { tenantId: "t1", userId: "u1" }, message: "hi" }));
    expect(afterRun).toHaveBeenCalledWith(expect.objectContaining({ runId: result.runId }), { content: "ok", status: "completed" });
  });
});

describe("structured output", () => {
  const schema = z.object({ sku: z.string(), quantity: z.number().int() });

  it("parses and validates JSON output", async () => {
    const { assistant, provider } = setup({}, createMockProvider({ capabilities: { jsonSchema: true }, responses: [{ content: '```json\n{"sku":"A1","quantity":2}\n```' }] }));
    const result = await assistant.chat({ message: "order", output: schema });
    expect(result.output).toEqual({ sku: "A1", quantity: 2 });
    expect(provider.requests[0]?.responseFormat).toMatchObject({ type: "json", schema: { type: "object" } });
  });

  it("repairs invalid output once, then fails", async () => {
    const repaired = setup({}, createMockProvider({ responses: [{ content: '{"sku":"A1"}' }, { content: '{"sku":"A1","quantity":1}' }] }));
    expect((await repaired.assistant.chat({ message: "order", output: schema })).output).toEqual({ sku: "A1", quantity: 1 });
    expect(repaired.provider.requests[1]?.messages.at(-1)?.content).toMatch(/corrected JSON/);

    const broken = setup({}, createMockProvider({ responses: [{ content: "nope" }, { content: "still nope" }] }));
    await expect(broken.assistant.chat({ message: "order", output: schema })).rejects.toBeInstanceOf(OutputValidationError);
  });
});

describe("budgets", () => {
  const loopTool = createTool({ name: "lookup", description: "Look something up", parameters: z.object({}), execute: () => "result" });

  it("withholds tools on the last step so the model must answer", async () => {
    const provider = createMockProvider({ fallback: (request) => (request.tools ? { toolCalls: [{ name: "lookup" }] } : { content: "final answer" }) });
    const { assistant } = setup({ tools: [loopTool], limits: { maxSteps: 3 } }, provider);
    const result = await assistant.chat({ message: "loop forever" });
    expect(result).toMatchObject({ content: "final answer", steps: 3 });
    expect(result.toolCalls).toHaveLength(2);
    expect(provider.requests[2]?.tools).toBeUndefined();
  });

  it("denies tool calls beyond maxToolCalls", async () => {
    const provider = createMockProvider({
      responses: [{ toolCalls: [{ name: "lookup", id: "a" }, { name: "lookup", id: "b" }, { name: "lookup", id: "c" }] }, { content: "done" }],
    });
    const { assistant } = setup({ tools: [loopTool], limits: { maxToolCalls: 2 } }, provider);
    const result = await assistant.chat({ message: "go" });
    expect(result.toolCalls.map((record) => [record.toolCallId, record.status])).toEqual([
      ["a", "success"],
      ["b", "success"],
      ["c", "denied"],
    ]);
    const toolCallIds = (provider.requests[1]?.messages ?? []).flatMap((message) => (message.role === "tool" ? [message.toolCallId] : []));
    expect(toolCallIds).toEqual(["a", "b", "c"]);
  });

  it("stops at the token budget with the fallback message", async () => {
    const provider = createMockProvider({ fallback: { toolCalls: [{ name: "lookup" }], usage: { inputTokens: 60, outputTokens: 0, totalTokens: 60 } } });
    const { assistant } = setup({ tools: [loopTool], limits: { maxTokens: 100 } }, provider);
    const result = await assistant.chat({ message: "go" });
    expect(result).toMatchObject({ finishReason: "budget_exceeded", steps: 2 });
  });

  it("enforces the run duration", async () => {
    const slow = createTool({
      name: "slow",
      description: "Slow",
      parameters: z.object({}),
      execute: (_args, ctx) => new Promise((resolve) => setTimeout(resolve, 1_000, "late")).then((value) => (ctx.signal.aborted ? "aborted" : value)),
    });
    const { assistant } = setup({ tools: [slow], limits: { maxDurationMs: 50 } }, createMockProvider({ responses: [{ toolCalls: [{ name: "slow" }] }] }));
    await expect(assistant.chat({ message: "go" })).rejects.toBeInstanceOf(ExecutionTimeoutError);
  });

  it("rejects runs over the concurrency limit", async () => {
    const { assistant } = setup({ limits: { maxConcurrentRuns: 1 } }, createMockProvider({ chunkDelayMs: 20 }));
    const first = assistant.stream({ message: "one two three four" });
    const iterator = first[Symbol.asyncIterator]();
    await iterator.next();
    await expect(assistant.chat({ message: "second" })).rejects.toBeInstanceOf(OverloadedError);
    for (let next = await iterator.next(); next.done !== true; next = await iterator.next()) {
      // drain the first run
    }
    expect((await assistant.chat({ message: "third" })).content).toBe("Echo: third");
  });
});

describe("stream", () => {
  it("emits lifecycle, text and tool events in order", async () => {
    const tool = createTool({ name: "lookup", description: "Look up", parameters: z.object({ q: z.string() }), execute: ({ q }) => ({ found: q }) });
    const provider = createMockProvider({ chunkSize: 4, responses: [{ toolCalls: [{ name: "lookup", arguments: { q: "x" }, id: "t1" }] }, { content: "Found it for you" }] });
    const { assistant } = setup({ tools: [tool] }, provider);
    const events: AssistantEvent[] = [];
    for await (const event of assistant.stream({ message: "find x" })) events.push(event);
    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "step.started",
      "step.completed",
      "tool.started",
      "tool.completed",
      "step.started",
      "text.delta",
      "text.delta",
      "text.delta",
      "text.delta",
      "step.completed",
      "run.completed",
    ]);
    const completed = events.find((event) => event.type === "tool.completed");
    expect(completed).toMatchObject({ status: "success", result: { found: "x" } });
    const text = events.flatMap((event) => (event.type === "text.delta" ? [event.delta] : []));
    expect(text.join("")).toBe("Found it for you");
  });

  it("aborts the run when the consumer stops iterating", async () => {
    const provider = createMockProvider({ chunkSize: 1, chunkDelayMs: 5 });
    const { assistant } = setup({}, provider);
    const stream = assistant.stream({ message: "a long message to echo back", conversationId: "c-abort", principal: { userId: "u" } });
    for await (const event of stream) {
      if (event.type === "text.delta") break;
    }
    expect(stream.signal.aborted).toBe(true);
    await expect(stream.result()).rejects.toBeInstanceOf(OperationAbortedError);
    expect(assistant.activeRuns).toBe(0);
    // Nothing is persisted for an aborted run.
    expect(await assistant.conversations.messages({ userId: "u" }, "c-abort")).toEqual([]);
  });

  it("yields an error event instead of throwing during iteration", async () => {
    const { assistant } = setup({}, createMockProvider({ responses: [{ error: new ProviderError("down", { provider: "mock" }) }] }));
    const events: AssistantEvent[] = [];
    for await (const event of assistant.stream({ message: "hi" })) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { code: "PROVIDER_ERROR" } });
  });

  it("text() yields only the answer text", async () => {
    const { assistant } = setup();
    let text = "";
    for await (const delta of assistant.stream({ message: "hey" }).text()) text += delta;
    expect(text).toBe("Echo: hey");
  });
});

describe("configuration access", () => {
  it("serves an allowlisted public config", () => {
    const { assistant } = setup({
      ui: { title: "Help", welcomeMessage: "Hi!", colors: { primary: "#000" }, suggestedQuestions: ["Where is my order?"] },
      instructions: "secret internal instructions",
      tools: [createTool({ name: "refund", description: "Refund", parameters: z.object({}), sideEffects: true, execute: () => "ok" })],
    });
    const config = assistant.getPublicConfig({ anonymousSessions: true });
    expect(config).toMatchObject({
      name: "Shop helper",
      streaming: true,
      ui: { title: "Help", welcomeMessage: "Hi!", colors: { primary: "#000" }, suggestedQuestions: ["Where is my order?"] },
      features: { conversations: true, anonymousSessions: true, approvals: true },
    });
    expect(JSON.stringify(config)).not.toContain("secret internal instructions");
    expect(JSON.stringify(config)).not.toContain("refund");
  });

  it("applies runtime updates and rejects immutable or invalid changes", async () => {
    const { assistant, provider } = setup();
    await assistant.chat({ message: "hi" });
    await assistant.updateConfig({ instructions: "Speak like a pirate." });
    await assistant.chat({ message: "hi" });
    expect(systemPrompt(provider, 1)).toContain("Speak like a pirate.");
    await expect(assistant.updateConfig({ plugins: [] })).rejects.toBeInstanceOf(AssistantConfigurationError);
    await expect(assistant.updateConfig({ limits: { maxSteps: -1 } })).rejects.toBeInstanceOf(AssistantConfigurationError);
  });

  it("redacts secrets in logs and JSON", () => {
    const { assistant } = setup({ services: { payments: { apiKey: "pk_live_abc", token: "t0k" } } });
    const serialized = JSON.stringify(assistant);
    expect(serialized).not.toContain("pk_live_abc");
    expect(serialized).not.toContain("t0k");
  });
});

describe("plugins", () => {
  it("installs tools, instructions and services, and tears down in reverse order", async () => {
    const order: string[] = [];
    const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "greet" }] }, { content: "done" }] });
    const { assistant } = setup({
      plugins: [
        {
          name: "greeter",
          instructions: "Greet warmly.",
          services: { greeting: "hello" },
          tools: [createTool({ name: "greet", description: "Greet", parameters: z.object({}), execute: (_args, ctx) => String(ctx.services["greeting"]) })],
          teardown: () => {
            order.push("greeter");
          },
        },
      ],
    }, provider);
    assistant.use({
      name: "second",
      setup: (api) => {
        api.addInstructions("Second plugin rules.");
      },
      teardown: () => {
        order.push("second");
      },
    });
    const result = await assistant.chat({ message: "hi" });
    expect(result.toolCalls[0]).toMatchObject({ toolName: "greet", status: "success", result: "hello" });
    expect(systemPrompt(provider)).toContain("Greet warmly.");
    expect(systemPrompt(provider)).toContain("Second plugin rules.");
    expect(() => assistant.use({ name: "late" })).toThrow(AssistantConfigurationError);
    await assistant.shutdown();
    expect(order).toEqual(["second", "greeter"]);
  });

  it("rejects service name collisions", async () => {
    const { assistant } = setup({ services: { db: 1 }, plugins: [{ name: "p", services: { db: 2 } }] });
    await expect(assistant.initialize()).rejects.toThrow(/collides/);
  });
});

describe("shutdown", () => {
  it("waits for in-flight runs, then refuses new ones", async () => {
    const { assistant } = setup({}, createMockProvider({ chunkDelayMs: 10, chunkSize: 2 }));
    const run = assistant.chat({ message: "finish me" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await assistant.shutdown({ timeoutMs: 5_000 });
    expect((await run).content).toBe("Echo: finish me");
    expect(assistant.state).toBe("closed");
    await expect(assistant.chat({ message: "hi" })).rejects.toBeInstanceOf(ShuttingDownError);
  });

  it("aborts runs that outlive the timeout", async () => {
    const hang = createTool({ name: "hang", description: "Hang", parameters: z.object({}), execute: (_args, ctx) => new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason as Error))) });
    const { assistant } = setup({ tools: [hang] }, createMockProvider({ responses: [{ toolCalls: [{ name: "hang" }] }] }));
    const run = assistant.chat({ message: "go" });
    run.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await assistant.shutdown({ timeoutMs: 20 });
    await expect(run).rejects.toBeInstanceOf(ShuttingDownError);
  });
});
