import { AssistantError } from "@assistkit/core";

export class TooManyRequestsError extends AssistantError {
  readonly retryAfterMs: number | undefined;
  constructor(retryAfterMs: number | undefined) {
    super("Too many requests.", { code: "RATE_LIMITED", status: 429, retryable: true });
    this.retryAfterMs = retryAfterMs;
  }
}

const MAX_KEYS = 10_000;

/** Counts events per key in fixed windows, in memory. */
export class WindowLimiter {
  readonly #windows = new Map<string, { count: number; readonly endsAt: number }>();

  constructor(
    readonly max: number,
    readonly windowMs: number,
    readonly now: () => number = Date.now,
  ) {}

  /** Counts one event. Throws once the window is used up. */
  take(key: string): void {
    const now = this.now();
    const current = this.#windows.get(key);
    if (current && current.endsAt > now) {
      if (current.count >= this.max) throw new TooManyRequestsError(current.endsAt - now);
      current.count += 1;
      return;
    }
    // Windows are equally long, so insertion order is the order in which they end.
    this.#windows.delete(key);
    for (const [other, { endsAt }] of this.#windows) {
      if (endsAt > now && this.#windows.size < MAX_KEYS) break;
      this.#windows.delete(other);
    }
    this.#windows.set(key, { count: 1, endsAt: now + this.windowMs });
  }
}
