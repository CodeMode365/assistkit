import { afterEach, describe, expect, it } from "vitest";
import { AssistantConfigurationError } from "@assistkit/core";
import { createMockProvider } from "@assistkit/core/testing";
import { createProvider, registerProviderType, unregisterProviderType } from "@assistkit/providers";
import { json, mockFetch } from "./helpers.js";

afterEach(() => {
  unregisterProviderType("my-llm");
});

describe("createProvider", () => {
  it("builds each built-in adapter on demand", async () => {
    const specs = [
      { type: "openai", model: "gpt-4.1", apiKey: "k" },
      { type: "anthropic", model: "claude-opus-5-5", apiKey: "k" },
      { type: "gemini", model: "gemini-2.5-flash", apiKey: "k" },
      { type: "openrouter", model: "openai/gpt-4.1", apiKey: "k" },
      { type: "ollama", model: "llama3.2" },
      { type: "openai-compatible", model: "m", baseURL: "http://localhost:8000/v1" },
    ];
    for (const spec of specs) {
      const provider = await createProvider(spec);
      expect(provider.model).toBe(spec.model);
      expect(typeof provider.generate).toBe("function");
    }
  });

  it("ignores runtime sampling keys and passes adapter options through", async () => {
    const mock = mockFetch([json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] })]);
    const provider = await createProvider({ type: "openai", model: "gpt-4.1", apiKey: "k", temperature: 0.1, providerOptions: { a: 1 }, organization: "org-1", fetch: mock.fetch });
    await provider.generate({ messages: [{ role: "user", content: "x" }] });
    expect(mock.requests[0]?.headers["openai-organization"]).toBe("org-1");
    // Sampling settings are applied by the runtime per request, not baked into the adapter.
    expect(mock.requests[0]?.body).not.toHaveProperty("temperature");
  });

  it("rejects unknown types, unknown options and wrong option types with paths", async () => {
    await expect(createProvider({ type: "nope", model: "m" })).rejects.toThrow(/Unknown provider type "nope"/);
    const error = await createProvider({ type: "openai", model: "m", apiKey: "k", apikey: "typo", timeoutMs: "fast" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AssistantConfigurationError);
    expect((error as AssistantConfigurationError).issues).toEqual([
      { path: "provider.apikey", message: 'not an option of the "openai" provider' },
      { path: "provider.timeoutMs", message: "expected number, received string" },
    ]);
  });

  it("supports registered custom provider types", async () => {
    registerProviderType("my-llm", (spec) => createMockProvider({ model: spec.model }));
    const provider = await createProvider({ type: "my-llm", model: "custom-1" });
    expect(provider.model).toBe("custom-1");
    expect(() => {
      registerProviderType("openai", () => createMockProvider());
    }).toThrow(/built-in/);
    registerProviderType("my-llm", () => ({ not: "a provider" }) as never);
    await expect(createProvider({ type: "my-llm", model: "x" })).rejects.toThrow(/did not return a ModelProvider/);
  });
});
