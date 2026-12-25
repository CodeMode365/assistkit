/**
 * Entry of the parser process, started by DocumentParser; not a public module.
 *
 * The same file has two roles. The process that DocumentParser starts only watches: it reads the file in a
 * thread of its own, so it can still measure memory and stop while the parser is busy. A thread alone is not
 * enough, because V8 ends the whole process when a hostile file makes it exceed certain internal limits.
 */
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { parseDocument, ParseError } from "./parse/index.js";
import type { HostInput, HostOutput, WorkerInput, WorkerOutput } from "./parse/runner.js";

const MEMORY_CHECK_MS = 50;

if (isMainThread) {
  // The server is gone, so nobody waits for the result.
  process.once("disconnect", () => process.exit());
  process.once("message", (input) => watch(input as HostInput));
} else {
  const input = workerData as WorkerInput;
  parseDocument(input.name, input.bytes, input.limits).then(
    (document) => parentPort?.postMessage({ ok: true, document } satisfies WorkerOutput),
    // Only ParseError messages are written for users.
    (error: unknown) => parentPort?.postMessage({ ok: false, ...(error instanceof ParseError ? { message: error.message, reason: error.reason } : {}) } satisfies WorkerOutput),
  );
}

/** Reads the file in a thread and reports one result. DocumentParser then ends this process. */
function watch({ input, maxMemoryMb, threadUrl }: HostInput): void {
  const limit = maxMemoryMb * 1_048_576;
  // The heap and the buffers may each use the limit; what Node.js itself needs comes on top.
  const maxResident = process.memoryUsage.rss() + 2 * limit + 128 * 1_048_576;
  let done = false;
  const report = (output: HostOutput): void => {
    if (done) return;
    done = true;
    clearInterval(memory);
    process.send?.(output);
    // Not awaited: this process is about to be ended.
    void worker.terminate();
  };
  const worker = new Worker(new URL(threadUrl ?? import.meta.url), { workerData: input, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb } });
  // `resourceLimits` covers only the JavaScript heap. Unpacked PDF streams live in buffers outside it.
  const memory = setInterval(() => {
    if (process.memoryUsage.rss() > maxResident) report({ failed: "memory" });
    worker.getHeapStatistics().then(
      (usage) => {
        if (usage.external_memory > limit) report({ failed: "memory" });
      },
      // The thread ended while it was asked; its own events report the result.
      () => undefined,
    );
  }, MEMORY_CHECK_MS);
  worker.once("message", (output: WorkerOutput) => report(output));
  worker.once("error", (error: Error & { code?: string }) => report(error.code === "ERR_WORKER_OUT_OF_MEMORY" ? { failed: "memory" } : { failed: "crash", detail: error.message }));
  worker.once("exit", (code) => report({ failed: "crash", detail: `The parser thread stopped unexpectedly (exit code ${code}).` }));
}
