import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { abortReason, anySignal, AssistantConfigurationError, KnowledgeRetrievalError, OverloadedError, throwIfAborted, ValidationError } from "@assistkit/server";
import { finishDocument, parseDocument, ParseError, type ParsedDocument, type ParseLimits } from "./index.js";

export interface OcrInput {
  readonly name: string;
  /** The PDF file. */
  readonly data: Uint8Array;
  /** Aborted when the upload is cancelled or `ocrTimeoutMs` has passed. */
  readonly signal: AbortSignal;
}

/** Text of each page, in order; an empty string for a page without text. */
export type OcrFunction = (input: OcrInput) => Promise<readonly string[]>;

export interface ParserOptions {
  readonly isolation: "worker" | "inline";
  readonly limits: ParseLimits;
  readonly timeoutMs: number;
  readonly maxMemoryMb: number;
  readonly maxConcurrent: number;
  readonly ocr?: OcrFunction | undefined;
  readonly ocrTimeoutMs?: number | undefined;
  /** How long `parse` may wait for a free slot before it is refused. Default 0. */
  readonly maxWaitMs?: number | undefined;
  /** Replaces the packaged worker file (tests). */
  readonly workerUrl?: URL | undefined;
  /** Replaces the file the worker process runs in its thread (tests). */
  readonly threadUrl?: URL | undefined;
}

export interface WorkerInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly limits: ParseLimits;
}

export type WorkerOutput = { readonly ok: true; readonly document: ParsedDocument } | { readonly ok: false; readonly message?: string | undefined; readonly reason?: ParseError["reason"] };

/** What the server sends to the parser process. */
export interface HostInput {
  readonly input: WorkerInput;
  readonly maxMemoryMb: number;
  readonly threadUrl?: string | undefined;
}

export type HostOutput = WorkerOutput | { readonly failed: "memory" } | { readonly failed: "crash"; readonly detail: string };

/** The parser or the OCR service failed, not the store or the embedding service: only this document is affected. */
export class DocumentParserError extends KnowledgeRetrievalError {}

function fileError(message: string, cause?: unknown): ValidationError {
  return new ValidationError(message, { issues: [{ path: "file", message }], ...(cause !== undefined ? { cause } : {}) });
}

const UNREADABLE = "The file could not be read.";
const TOO_COMPLEX = "The file is too complex to read. Try a smaller or simpler file.";

/** The outcome of reading a file, before errors are written for the caller. */
function problem(error: ParseError): ValidationError {
  return fileError(error.message, error);
}

/**
 * Parses documents in a worker thread that is terminated on timeout, so a hostile file cannot block the
 * event loop or keep running. The thread gets a memory limit and an empty environment.
 */
export class DocumentParser {
  readonly #options: ParserOptions;
  readonly #workerUrl: URL;
  readonly #waiting: (() => void)[] = [];
  #active = 0;

  constructor(options: ParserOptions) {
    this.#options = options;
    this.#workerUrl = options.workerUrl ?? new URL("./worker.js", import.meta.url);
  }

  /** Fails early when files cannot be read safely here: an old Node.js version, or a bundler that dropped the worker file. */
  check(): void {
    if (this.#options.isolation !== "worker") return;
    // Without it, memory outside the heap cannot be watched, and a small PDF can unpack to gigabytes.
    if (typeof Worker.prototype.getHeapStatistics !== "function") {
      throw new AssistantConfigurationError(
        `@assistkit/knowledge needs Node.js 22.16 or newer to limit the memory of its document parser (this is ${process.version}). Update Node.js, or set \`parsing.isolation\` to "inline" if you only index files you trust.`,
      );
    }
    if (!existsSync(this.#workerUrl)) {
      throw new AssistantConfigurationError(
        "The document parser's worker file is missing, probably because @assistkit/knowledge was bundled. Mark the package as external " +
          "(in Next.js: serverExternalPackages), or set `parsing.isolation` to \"inline\" if you only index files you trust.",
      );
    }
  }

  /** Refused with OVERLOADED when no slot is free within `maxWaitMs`; with `wait`, it waits as long as it takes. */
  async parse(name: string, bytes: Uint8Array, signal?: AbortSignal, options: { readonly wait?: boolean | undefined } = {}): Promise<ParsedDocument> {
    await this.#acquire(options.wait === true, signal);
    try {
      return await (this.#options.isolation === "worker" ? this.#inProcess(name, bytes, signal) : this.#inline(name, bytes));
    } catch (error) {
      const { ocr } = this.#options;
      if (!ocr || !(error instanceof ValidationError) || !(error.cause instanceof ParseError) || error.cause.reason !== "scan") throw error;
      return await this.#recognise(ocr, name, bytes, signal);
    } finally {
      this.#release();
    }
  }

  /** Hands the slot to whoever waits longest, so a stream of new uploads cannot keep a waiting caller out. */
  #release(): void {
    const next = this.#waiting.shift();
    if (next) next();
    else this.#active -= 1;
  }

  async #acquire(wait: boolean, signal: AbortSignal | undefined): Promise<void> {
    if (this.#active < this.#options.maxConcurrent) {
      this.#active += 1;
      return;
    }
    const maxWaitMs = this.#options.maxWaitMs ?? 0;
    const busy = (): OverloadedError => new OverloadedError("Too many documents are being processed. Try again shortly.");
    if (!wait && maxWaitMs === 0) throw busy();
    throwIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
      const next = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        resolve();
      };
      const leave = (reason: Error): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.#waiting.splice(this.#waiting.indexOf(next), 1);
        reject(reason);
      };
      const cancel = (): void => leave(signal ? abortReason(signal) : new Error("Aborted"));
      const timer = wait ? undefined : setTimeout(() => leave(busy()), maxWaitMs);
      this.#waiting.push(next);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }

  async #recognise(ocr: OcrFunction, name: string, bytes: Uint8Array, signal: AbortSignal | undefined): Promise<ParsedDocument> {
    // The file may contain private text: a cancelled upload must not reach the service, or hold the slot.
    throwIfAborted(signal);
    const deadline = AbortSignal.timeout(this.#options.ocrTimeoutMs ?? 120_000);
    const combined = anySignal(signal, deadline) ?? deadline;
    let pages: unknown;
    try {
      // Raced, so a function that ignores the signal cannot hold the slot.
      pages = await Promise.race([
        ocr({ name, data: bytes, signal: combined }),
        new Promise<never>((_resolve, reject) => combined.addEventListener("abort", () => reject(abortReason(combined)), { once: true })),
      ]);
    } catch (error) {
      throwIfAborted(signal);
      throw new DocumentParserError("Text recognition of a scanned document failed.", { cause: error });
    }
    if (!Array.isArray(pages) || !pages.every((page) => typeof page === "string")) throw new DocumentParserError("The `ocr` function must return the text of each page as an array of strings.");
    try {
      return finishDocument({ format: "pdf", sections: pages.map((text, index) => ({ kind: "text", location: `Page ${index + 1}`, text })) }, this.#options.limits);
    } catch (error) {
      if (error instanceof ParseError) throw problem(error);
      throw error;
    }
  }

  async #inline(name: string, bytes: Uint8Array): Promise<ParsedDocument> {
    try {
      return await parseDocument(name, bytes, this.#options.limits);
    } catch (error) {
      throw error instanceof ParseError ? problem(error) : fileError(UNREADABLE, error);
    }
  }

  #inProcess(name: string, bytes: Uint8Array, signal: AbortSignal | undefined): Promise<ParsedDocument> {
    this.check();
    if (signal?.aborted === true) return Promise.reject(abortReason(signal));
    const { limits, timeoutMs, maxMemoryMb, threadUrl } = this.#options;
    const input: HostInput = { input: { name, bytes, limits }, maxMemoryMb, ...(threadUrl ? { threadUrl: threadUrl.href } : {}) };
    return new Promise((resolve, reject) => {
      const child = fork(this.#workerUrl, {
        // Windows programs need SystemRoot. Nothing else is passed on, least of all API keys.
        env: process.platform === "win32" && process.env["SystemRoot"] !== undefined ? { SystemRoot: process.env["SystemRoot"] } : {},
        execArgv: [],
        serialization: "advanced",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const settle = (finish: () => void): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        child.removeAllListeners();
        // Errors after this point belong to a process that is being stopped.
        child.on("error", () => undefined);
        // Settle only once the process is gone, so `maxConcurrent` counts real processes.
        if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) finish();
        else {
          child.once("exit", finish);
          child.kill("SIGKILL");
        }
      };
      const onAbort = (): void => settle(() => reject(signal ? abortReason(signal) : new Error("Aborted")));
      const timer = setTimeout(() => settle(() => reject(fileError("The file took too long to read. Try a smaller or simpler file."))), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      child.once("message", (message) => {
        const output = message as HostOutput;
        settle(() => {
          if ("failed" in output) reject(output.failed === "memory" ? fileError(TOO_COMPLEX) : new DocumentParserError("The document parser failed.", { cause: new Error(output.detail) }));
          else if (output.ok) resolve(output.document);
          else reject(output.message === undefined ? fileError(UNREADABLE) : problem(new ParseError(output.message, output.reason)));
        });
      });
      child.once("error", (error) => settle(() => reject(new DocumentParserError("The document parser could not be started.", { cause: error }))));
      child.once("exit", (code, killedBy) =>
        settle(() => {
          // V8 aborts when a file exceeds its internal limits; the system kills a process when memory runs out.
          const outOfMemory = killedBy === "SIGABRT" || killedBy === "SIGKILL" || killedBy === "SIGTRAP" || killedBy === "SIGILL" || code === 134;
          reject(outOfMemory ? fileError(TOO_COMPLEX) : new DocumentParserError(`The document parser stopped unexpectedly (${killedBy ?? `exit code ${code}`}).`));
        }),
      );
      // A failed send means the process has ended, which its own events report.
      child.send(input, () => undefined);
    });
  }
}
