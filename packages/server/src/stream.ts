import { AssistantError, isAssistantError, OperationAbortedError } from "@assistkit/core";
import type { AssistantEvent } from "./events.js";
import type { RunResult } from "./engine/types.js";

type Outcome<T> = { readonly ok: true; readonly value: RunResult<T> } | { readonly ok: false; readonly error: AssistantError };

function toAssistantError(error: unknown): AssistantError {
  if (isAssistantError(error)) return error;
  return new AssistantError("The run failed unexpectedly.", { code: "INTERNAL_ERROR", cause: error });
}

/**
 * A running (or not yet started) assistant run. Iterate it once for events, or call
 * `result()` for the final result; both can be combined. On failure, iteration yields an
 * `error` event and ends, and `result()` rejects. Breaking out of iteration early aborts the run.
 */
export class AssistantStream<T = unknown> implements AsyncIterable<AssistantEvent> {
  readonly runId: string;
  readonly #factory: () => AsyncGenerator<AssistantEvent, RunResult<T>>;
  readonly #controller: AbortController;
  #iterating = false;
  #outcome: Outcome<T> | undefined;
  readonly #waiters: ((outcome: Outcome<T>) => void)[] = [];

  constructor(runId: string, controller: AbortController, factory: () => AsyncGenerator<AssistantEvent, RunResult<T>>) {
    this.runId = runId;
    this.#controller = controller;
    this.#factory = factory;
  }

  /** Cancels the run. In-flight provider requests and tools receive the abort signal. */
  abort(reason?: unknown): void {
    if (!this.#controller.signal.aborted) this.#controller.abort(reason ?? new OperationAbortedError());
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<AssistantEvent> {
    if (this.#iterating) throw new Error("An AssistantStream can only be iterated once.");
    this.#iterating = true;
    const generator = this.#factory();
    let finished = false;
    try {
      for (;;) {
        let step: IteratorResult<AssistantEvent, RunResult<T>>;
        try {
          step = await generator.next();
        } catch (error) {
          const normalized = toAssistantError(error);
          finished = true;
          this.#settle({ ok: false, error: normalized });
          yield { type: "error", runId: this.runId, error: normalized };
          return;
        }
        if (step.done === true) {
          finished = true;
          this.#settle({ ok: true, value: step.value });
          return;
        }
        yield step.value;
      }
    } finally {
      if (!finished) {
        // The consumer stopped early (break, thrown error, client disconnect): cancel the run.
        this.abort(new OperationAbortedError("The stream consumer stopped reading."));
        try {
          await generator.return(undefined as unknown as RunResult<T>);
        } catch (error) {
          this.#settle({ ok: false, error: toAssistantError(error) });
        }
        this.#settle({ ok: false, error: new OperationAbortedError("The stream consumer stopped reading.") });
      }
    }
  }

  /**
   * Resolves with the final result. If nobody is iterating, this drives the run itself.
   * Only rejects when called: an unobserved failure never becomes an unhandled rejection.
   */
  result(): Promise<RunResult<T>> {
    if (!this.#iterating) {
      void (async () => {
        for await (const _event of this) {
          // Drain: result() alone consumes the run.
        }
      })();
    }
    return new Promise<RunResult<T>>((resolve, reject) => {
      const deliver = (outcome: Outcome<T>): void => {
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.error);
      };
      if (this.#outcome) deliver(this.#outcome);
      else this.#waiters.push(deliver);
    });
  }

  /** Only the text deltas. */
  async *text(): AsyncGenerator<string> {
    for await (const event of this) {
      if (event.type === "text.delta") yield event.delta;
    }
  }

  #settle(outcome: Outcome<T>): void {
    if (this.#outcome) return;
    this.#outcome = outcome;
    for (const waiter of this.#waiters.splice(0)) waiter(outcome);
  }
}
