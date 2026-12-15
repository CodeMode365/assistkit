import { isAssistantError, OperationAbortedError } from "./errors.js";

export interface RetryPolicy {
  /** Total attempts including the first one. 1 disables retries. */
  readonly maxAttempts: number;
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly backoffMultiplier: number;
  /** Full jitter: the delay is a random value between 0 and the computed backoff. */
  readonly jitter: boolean;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = Object.freeze({
  maxAttempts: 3,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  backoffMultiplier: 2,
  jitter: true,
});

export const NO_RETRY: RetryPolicy = Object.freeze({ ...DEFAULT_RETRY_POLICY, maxAttempts: 1 });

export interface RetryAttemptInfo {
  readonly attempt: number;
  readonly delayMs: number;
  readonly error: unknown;
}

export interface RetryOptions {
  readonly policy?: Partial<RetryPolicy> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Defaults to retrying AssistantErrors marked `retryable`. */
  readonly shouldRetry?: ((error: unknown, attempt: number) => boolean) | undefined;
  readonly onRetry?: ((info: RetryAttemptInfo) => void) | undefined;
  /** Injected for deterministic tests. */
  readonly random?: (() => number) | undefined;
}

export function computeBackoff(attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const exponential = policy.initialDelayMs * policy.backoffMultiplier ** Math.max(0, attempt - 1);
  const capped = Math.min(policy.maxDelayMs, exponential);
  return policy.jitter ? Math.floor(random() * capped) : capped;
}

function retryAfterOf(error: unknown): number | undefined {
  if (!isAssistantError(error)) return undefined;
  const value = error.details["retryAfterMs"];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Runs `operation` with exponential backoff. A server-provided Retry-After (carried by
 * RateLimitError) replaces the computed delay, capped at `maxDelayMs`.
 */
export async function withRetry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const policy: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...options.policy };
  const shouldRetry = options.shouldRetry ?? ((error: unknown) => isAssistantError(error) && error.retryable);
  const maxAttempts = Math.max(1, Math.floor(policy.maxAttempts));
  for (let attempt = 1; ; attempt += 1) {
    throwIfAborted(options.signal);
    try {
      return await operation(attempt);
    } catch (error) {
      if (attempt >= maxAttempts || options.signal?.aborted === true || !shouldRetry(error, attempt)) throw error;
      const retryAfter = retryAfterOf(error);
      const delayMs = retryAfter === undefined ? computeBackoff(attempt, policy, options.random) : Math.min(retryAfter, policy.maxDelayMs);
      options.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs, options.signal);
    }
  }
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw abortReason(signal);
}

/** Normalises an AbortSignal's reason into an AssistantError. */
export function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (isAssistantError(reason)) return reason;
  return new OperationAbortedError(undefined, { cause: reason });
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortReason(signal as AbortSignal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Combines signals; `undefined` entries are ignored. */
export function anySignal(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
  const present = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (present.length === 0) return undefined;
  if (present.length === 1) return present[0];
  return AbortSignal.any(present);
}

/**
 * A signal that aborts after `ms` with the given error. Returns a `clear` function that must be
 * called when the guarded work finishes, so no timer outlives the operation.
 */
export function deadlineSignal(ms: number, makeError: () => Error): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(makeError()), ms);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

/** Resolves `promise` or rejects as soon as `signal` aborts. Does not cancel the promise's work. */
export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
