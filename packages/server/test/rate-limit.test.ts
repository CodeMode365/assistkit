import { describe, expect, it } from "vitest";
import { WindowLimiter } from "../src/rate-limit.js";

describe("WindowLimiter", () => {
  it("counts per key and starts again after the window", () => {
    let now = 0;
    const limiter = new WindowLimiter(2, 100, () => now);
    limiter.take("a");
    limiter.take("a");
    limiter.take("b");
    now = 40;
    expect(() => limiter.take("a")).toThrow(expect.objectContaining({ status: 429, retryAfterMs: 60 }));
    now = 100;
    limiter.take("a");
  });
});
