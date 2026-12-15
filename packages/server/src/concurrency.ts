import { OverloadedError, raceAbort } from "@assistkit/core";

/** Counting semaphore without a wait queue: callers either get a slot or fail fast. */
export class Semaphore {
  #active = 0;
  constructor(readonly limit: number) {}

  get active(): number {
    return this.#active;
  }

  /** Returns a release function, or throws OverloadedError when no slot is free. */
  acquire(): () => void {
    if (this.#active >= this.limit) throw new OverloadedError();
    this.#active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active -= 1;
    };
  }
}

/**
 * Serialises work per key within one process. Entries are deleted when idle, so the map
 * never holds more keys than there are in-flight operations.
 */
export class KeyedMutex {
  readonly #tails = new Map<string, Promise<void>>();

  /**
   * Waits for the key and returns a release function. If `signal` aborts while waiting, the
   * promise rejects and the slot is released as soon as it is granted, so the key never deadlocks.
   */
  acquire(key: string, signal?: AbortSignal): Promise<() => void> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let resolveCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      resolveCurrent = resolve;
    });
    const tail = previous.then(() => current);
    this.#tails.set(key, tail);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      resolveCurrent();
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    };
    const ready = previous.then(() => release);
    if (!signal) return ready;
    return raceAbort(ready, signal).catch((error: unknown) => {
      void ready.then((releaseLater) => releaseLater());
      throw error;
    });
  }

  async run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire(key);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  get size(): number {
    return this.#tails.size;
  }
}

/** Runs async tasks with at most `limit` in flight, yielding results as they complete. */
export async function* mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
  onStart?: (item: T, index: number) => void,
): AsyncGenerator<{ index: number; value: R }> {
  const pending = new Map<number, Promise<{ index: number; value: R }>>();
  let next = 0;
  const max = Math.max(1, limit);
  while (next < items.length || pending.size > 0) {
    while (pending.size < max && next < items.length) {
      const index = next;
      next += 1;
      const item = items[index] as T;
      onStart?.(item, index);
      pending.set(
        index,
        task(item, index).then((value) => ({ index, value })),
      );
    }
    const done = await Promise.race(pending.values());
    pending.delete(done.index);
    yield done;
  }
}
