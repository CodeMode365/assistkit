import { describe, expect, it, vi } from "vitest";
import {
  AssistantConfigurationError,
  AssistantError,
  computeBackoff,
  DEFAULT_RETRY_POLICY,
  isAssistantError,
  ProviderAuthenticationError,
  RateLimitError,
  sleep,
  toSafeError,
  ValidationError,
  withRetry,
  raceAbort,
  createId,
  isSafeId,
} from "@assistkit/core";

describe("errors", () => {
  it("carries code, status and retryable flags through subclasses", () => {
    const error = new RateLimitError("slow down", { provider: "openai", statusCode: 429, retryAfterMs: 1200 });
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.status).toBe(429);
    expect(error.retryable).toBe(true);
    expect(error.details).toMatchObject({ provider: "openai", retryAfterMs: 1200 });
    expect(error.name).toBe("RateLimitError");
    expect(isAssistantError(error)).toBe(true);
    expect(isAssistantError(new Error("plain"))).toBe(false);
    expect(new ProviderAuthenticationError("bad key", { provider: "openai" }).retryable).toBe(false);
  });

  it("lists every configuration issue in the message", () => {
    const error = new AssistantConfigurationError("Invalid assistant configuration", {
      issues: [
        { path: "provider.temperature", message: "Too big" },
        { path: "name", message: "Required" },
      ],
    });
    expect(error.message).toContain("provider.temperature: Too big");
    expect(error.message).toContain("name: Required");
  });

  it("never exposes internal messages through toSafeError", () => {
    expect(toSafeError(new Error("db password=hunter2 failed"))).toEqual({
      code: "INTERNAL_ERROR",
      message: "Something went wrong. Please try again.",
      status: 500,
      retryable: false,
    });
    expect(toSafeError(new AssistantError("connection string postgres://u:p@h", { code: "MEMORY_STORAGE_ERROR" })).message).not.toContain(
      "postgres",
    );
    expect(toSafeError(new ValidationError("message is required")).message).toBe("message is required");
  });

  it("serialises without cause or stack", () => {
    const json = JSON.stringify(new AssistantError("x", { code: "PROVIDER_ERROR", cause: new Error("secret") }));
    expect(json).not.toContain("secret");
    expect(json).not.toContain("stack");
  });
});

describe("withRetry", () => {
  it("retries retryable errors and then succeeds", async () => {
    let calls = 0;
    const onRetry = vi.fn();
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new AssistantError("flaky", { code: "PROVIDER_ERROR", retryable: true });
        return "ok";
      },
      { policy: { initialDelayMs: 1, maxDelayMs: 2 }, onRetry },
    );
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it("does not retry non-retryable errors", async () => {
    let calls = 0;
    await expect(
      withRetry(async () => {
        calls += 1;
        throw new ProviderAuthenticationError("bad key", { provider: "x" });
      }),
    ).rejects.toMatchObject({ code: "PROVIDER_AUTH_ERROR" });
    expect(calls).toBe(1);
  });

  it("stops after maxAttempts", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw new AssistantError("down", { retryable: true });
        },
        { policy: { maxAttempts: 4, initialDelayMs: 0 } },
      ),
    ).rejects.toThrow("down");
    expect(calls).toBe(4);
  });

  it("honours Retry-After capped by maxDelayMs", async () => {
    const delays: number[] = [];
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new RateLimitError("429", { provider: "x", retryAfterMs: 5 });
        return null;
      },
      { policy: { maxDelayMs: 50 }, onRetry: ({ delayMs }) => delays.push(delayMs) },
    );
    expect(delays).toEqual([5]);
  });

  it("computes capped exponential backoff with full jitter", () => {
    const policy = { ...DEFAULT_RETRY_POLICY, initialDelayMs: 100, maxDelayMs: 1000, jitter: false };
    expect([1, 2, 3, 4, 5].map((attempt) => computeBackoff(attempt, policy))).toEqual([100, 200, 400, 800, 1000]);
    expect(computeBackoff(3, { ...policy, jitter: true }, () => 0.5)).toBe(200);
  });

  it("aborts during the backoff sleep", async () => {
    const controller = new AbortController();
    const promise = withRetry(
      async () => {
        throw new AssistantError("down", { retryable: true });
      },
      { policy: { initialDelayMs: 10_000, jitter: false }, signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 5);
    await expect(promise).rejects.toMatchObject({ code: "ABORTED" });
  });
});

describe("async helpers", () => {
  it("sleep rejects immediately for an aborted signal", async () => {
    await expect(sleep(1000, AbortSignal.abort())).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("raceAbort rejects when the signal fires first", async () => {
    const controller = new AbortController();
    const pending = raceAbort(new Promise(() => undefined), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("creates unguessable, safe ids", () => {
    const ids = new Set(Array.from({ length: 100 }, () => createId("conv")));
    expect(ids.size).toBe(100);
    for (const id of ids) expect(isSafeId(id)).toBe(true);
    expect(isSafeId("../etc/passwd")).toBe(false);
    expect(isSafeId("a".repeat(129))).toBe(false);
  });
});
