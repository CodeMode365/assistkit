import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssistantConfigurationError, configFromEnv, createAssistant, interpolateEnv, loadConfig, mergeConfig, redactSecrets, REDACTED } from "@assistkit/server";
import { createMockProvider } from "@assistkit/core/testing";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "assistkit-config-"));
  await writeFile(join(dir, "base.json"), JSON.stringify({ name: "Base", behavior: { tone: "formal", rules: ["a"] }, limits: { maxSteps: 4 } }));
  await writeFile(
    join(dir, "app.json"),
    JSON.stringify({ extends: "./base.json", behavior: { rules: ["b"] }, provider: { type: "openai", model: "gpt-4.1", apiKey: "${TEST_OPENAI_KEY}" } }),
  );
  await writeFile(join(dir, "app.mjs"), "export default () => ({ name: 'From JS', description: process.env.TEST_DESC ?? 'none' });\n");
  await writeFile(join(dir, "loop-a.json"), JSON.stringify({ extends: "./loop-b.json" }));
  await writeFile(join(dir, "loop-b.json"), JSON.stringify({ extends: "./loop-a.json" }));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("loadConfig", () => {
  it("merges defaults, extends chains, files, environment and overrides in order", async () => {
    const provider = createMockProvider();
    const config = await loadConfig({
      cwd: dir,
      files: ["app.json"],
      defaults: { behavior: { language: "English" } },
      env: { TEST_OPENAI_KEY: "sk-from-env", ASSISTKIT_LIMITS__MAX_STEPS: "6", ASSISTKIT_BEHAVIOR__EXPLAIN_ACTIONS: "true", UNRELATED: "x" },
      overrides: { provider },
    });
    expect(config).toMatchObject({
      name: "Base",
      behavior: { tone: "formal", rules: ["b"], language: "English", explainActions: true },
      limits: { maxSteps: 6 },
    });
    expect(config.provider).toBe(provider);
    expect(() => createAssistant(config)).not.toThrow();
  });

  it("interpolates secrets from the environment and fails loudly when one is missing", async () => {
    const config = await loadConfig({ cwd: dir, files: ["app.json"], env: { TEST_OPENAI_KEY: "sk-abc" }, envPrefix: false });
    expect(config.provider).toMatchObject({ apiKey: "sk-abc" });
    const error = await loadConfig({ cwd: dir, files: ["app.json"], env: {} }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AssistantConfigurationError);
    expect((error as AssistantConfigurationError).issues).toEqual([{ path: "provider.apiKey", message: "Environment variable TEST_OPENAI_KEY is not set" }]);
  });

  it("loads JavaScript config modules", async () => {
    const config = await loadConfig({ cwd: dir, files: ["app.mjs"], env: {} });
    expect(config).toMatchObject({ name: "From JS" });
  });

  it("detects circular extends and unsupported files", async () => {
    await expect(loadConfig({ cwd: dir, files: ["loop-a.json"], env: {} })).rejects.toThrow(/Circular/);
    await expect(loadConfig({ cwd: dir, files: ["config.yaml"], env: {} })).rejects.toThrow(/Unsupported config file type/);
    await expect(loadConfig({ cwd: dir, files: ["missing.json"], env: {} })).rejects.toThrow(/Could not read config file/);
  });
});

describe("config helpers", () => {
  it("mergeConfig replaces objects with function members instead of merging into them", () => {
    const provider = { name: "p", model: "m", generate: () => undefined };
    const merged = mergeConfig({ provider: { type: "openai", model: "x", apiKey: "k" }, hooks: { beforeRun: () => undefined } }, { provider, hooks: { afterRun: () => undefined } });
    expect(merged.provider).toBe(provider);
    expect(Object.keys(merged.hooks as object)).toEqual(["afterRun"]);
  });

  it("mergeConfig deep-merges plain objects, replaces arrays and ignores prototype keys", () => {
    const merged = mergeConfig({ a: { b: 1, c: [1, 2] }, keep: true }, JSON.parse('{"a":{"c":[3]},"__proto__":{"polluted":true}}') as Record<string, unknown>, { keep: undefined });
    expect(merged).toEqual({ a: { b: 1, c: [3] }, keep: true });
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("configFromEnv nests on double underscores and coerces values", () => {
    expect(
      configFromEnv({
        ASSISTKIT_NAME: "Helper",
        ASSISTKIT_PROVIDER__TYPE: "ollama",
        ASSISTKIT_PROVIDER__TIMEOUT_MS: "5000",
        ASSISTKIT_UI__SUGGESTED_QUESTIONS: '["a","b"]',
        OTHER: "no",
      }),
    ).toEqual({ name: "Helper", provider: { type: "ollama", timeoutMs: 5000 }, ui: { suggestedQuestions: ["a", "b"] } });
  });

  it("interpolateEnv supports defaults", () => {
    expect(interpolateEnv({ url: "${HOST:-localhost}:${PORT}" }, { PORT: "8080" })).toEqual({ url: "localhost:8080" });
  });

  it("redactSecrets hides secret-looking keys at any depth and handles cycles", () => {
    const value: Record<string, unknown> = { provider: { apiKey: "k", model: "m" }, nested: [{ password: "p", clientSecret: "s", authorization: "Bearer x" }], fn: () => 1 };
    value["self"] = value;
    const redacted = redactSecrets(value) as Record<string, unknown>;
    expect(redacted["provider"]).toEqual({ apiKey: REDACTED, model: "m" });
    expect(JSON.stringify(redacted)).not.toMatch(/"k"|"p"|"s"|Bearer/);
  });
});
