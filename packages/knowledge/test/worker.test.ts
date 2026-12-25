import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { strToU8, zipSync, zlibSync } from "fflate";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DocumentParser, type ParserOptions } from "../src/parse/runner.js";
import { bytes, pdf } from "./fixtures.js";

const LIMITS = { maxPages: 10, maxTextChars: 10_000, maxUnzippedBytes: 1_000_000 };

describe("DocumentParser in a separate process", () => {
  let folder: string;
  const url = (name: string) => pathToFileURL(`${folder}/${name}`);
  /** `thread` replaces what the parser process runs in its thread. */
  const parser = (thread: string, options: Partial<ParserOptions> = {}) =>
    new DocumentParser({ isolation: "worker", limits: LIMITS, timeoutMs: 10_000, maxMemoryMb: 128, maxConcurrent: 1, workerUrl: url("worker.mjs"), threadUrl: url(thread), ...options });

  beforeAll(async () => {
    // Inside the package, so the bundle can resolve pdfjs-dist.
    folder = await mkdtemp(fileURLToPath(new URL("../node_modules/.worker-test-", import.meta.url)));
    await build({ entryPoints: [fileURLToPath(new URL("../src/worker.ts", import.meta.url))], outfile: `${folder}/worker.mjs`, bundle: true, format: "esm", platform: "node", external: ["pdfjs-dist"] });
    await writeFile(`${folder}/hang.mjs`, "for (;;) {}");
    await writeFile(`${folder}/memory.mjs`, "const all = []; for (;;) all.push(new Array(100000).fill(Math.random()));");
    await writeFile(`${folder}/buffers.mjs`, "const all = []; for (;;) { if (all.length < 200) all.push(new Uint8Array(1e6).fill(1)); }");
    await writeFile(`${folder}/env.mjs`, 'import { parentPort } from "node:worker_threads"; parentPort.postMessage({ ok: false, message: `env:${Object.keys(process.env).length}` });');
    await writeFile(`${folder}/exit.mjs`, "process.exit(3);");
    await writeFile(`${folder}/abort.mjs`, 'import v8 from "node:v8"; import vm from "node:vm"; v8.setFlagsFromString("--allow-natives-syntax"); vm.runInThisContext("%SystemBreak()");');
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it("parses files and reports file problems as validation errors", async () => {
    expect((await parser("worker.mjs").parse("a.pdf", pdf(["Hello"]))).sections).toHaveLength(1);
    await expect(parser("worker.mjs").parse("a.exe", bytes("MZ"))).rejects.toMatchObject({ code: "VALIDATION_ERROR", expose: true });
  });

  it("stops a thread that never finishes, and frees its slot", async () => {
    const hanging = parser("hang.mjs", { timeoutMs: 200 });
    const running = hanging.parse("a.txt", bytes("x"));
    await expect(hanging.parse("b.txt", bytes("x"))).rejects.toMatchObject({ code: "OVERLOADED" });
    await expect(running).rejects.toThrow("too long");
    await expect(hanging.parse("c.txt", bytes("x"))).rejects.toThrow("too long");
  });

  it("stops when the caller aborts", async () => {
    const controller = new AbortController();
    const running = parser("hang.mjs").parse("a.txt", bytes("x"), controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(running).rejects.toThrow();
  });

  it("survives a thread that runs out of memory or exits", async () => {
    await expect(parser("memory.mjs", { maxMemoryMb: 16 }).parse("a.txt", bytes("x"))).rejects.toThrow("too complex");
    await expect(parser("exit.mjs").parse("a.txt", bytes("x"))).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR" });
  });

  it("survives a crash of the whole parser process, and says when it cannot be started", async () => {
    await expect(parser("abort.mjs").parse("a.txt", bytes("x"))).rejects.toThrow("too complex");
    await expect(parser("worker.mjs", { workerUrl: url("exit.mjs") }).parse("a.txt", bytes("x"))).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR" });
  });

  it("refuses files made to exceed the limits of the JavaScript engine", async () => {
    const roomy = parser("worker.mjs", { maxMemoryMb: 512, limits: { maxPages: 10, maxTextChars: 1_000_000, maxUnzippedBytes: 100_000_000 } });
    const nested = `${"[".repeat(2_000)}"\u4e2d",${"1,".repeat(110_000)}1${"]".repeat(2_000)}`;
    await expect(roomy.parse("a.json", bytes(nested))).rejects.toThrow("nested too deeply");
    const attributes = Array.from({ length: 1_500_000 }, (_unused, index) => `a${index.toString(36)}=""`).join(" ");
    await expect(roomy.parse("a.docx", zipSync({ "word/document.xml": strToU8(`<document ${attributes}/>`) }))).rejects.toThrow("too complex");
    await expect(roomy.parse("a.html", bytes(`<p ${attributes}>x`))).rejects.toThrow("too complex");
  });

  it("lets an upload wait a limited time for a slot", async () => {
    const short = parser("hang.mjs", { timeoutMs: 400, maxWaitMs: 50 });
    const running = expect(short.parse("a.txt", bytes("x"))).rejects.toThrow("too long");
    await expect(short.parse("b.txt", bytes("x"))).rejects.toMatchObject({ code: "OVERLOADED" });
    await running;
    const patient = parser("worker.mjs", { maxWaitMs: 5_000 });
    expect(await Promise.all([patient.parse("a.txt", bytes("a")), patient.parse("b.txt", bytes("b"))])).toHaveLength(2);
  });

  it("does not send a cancelled upload to text recognition", async () => {
    let called = false;
    const inline = parser("worker.mjs", { isolation: "inline", ocr: () => ((called = true), new Promise(() => undefined)) });
    const controller = new AbortController();
    controller.abort();
    await expect(inline.parse("s.pdf", pdf([""]), controller.signal)).rejects.toThrow();
    expect(called).toBe(false);
  });

  it("stops a thread that uses too much memory outside its heap", async () => {
    await expect(parser("buffers.mjs", { maxMemoryMb: 32 }).parse("a.txt", bytes("x"))).rejects.toThrow("too complex");
  });

  it("stops a PDF whose streams unpack to far more than the limit", async () => {
    const content = zlibSync(new Uint8Array(150_000_000).fill(32), { level: 9 });
    const head = `%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Count 1/Kids[3 0 R]>>\nendobj\n3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R>>\nendobj\n4 0 obj\n<</Length ${content.length}/Filter/FlateDecode>>stream\n`;
    const file = Buffer.concat([Buffer.from(head), content, Buffer.from("\nendstream\nendobj\ntrailer<</Size 5/Root 1 0 R>>\n%%EOF")]);
    expect(file.byteLength).toBeLessThan(1_000_000);
    await expect(parser("worker.mjs", { maxMemoryMb: 64 }).parse("a.pdf", file)).rejects.toThrow("too complex");
  });

  it("does not pass environment variables to the thread", async () => {
    await expect(parser("env.mjs").parse("a.txt", bytes("x"))).rejects.toThrow("env:0");
  });

  it("lets a caller wait for a free slot, in order, and stop waiting", async () => {
    const one = parser("worker.mjs");
    const cancelled = new AbortController();
    const results = [one.parse("a.txt", bytes("a")), one.parse("b.txt", bytes("b"), cancelled.signal, { wait: true }), one.parse("c.txt", bytes("c"), undefined, { wait: true })];
    const stopped = expect(results[1]).rejects.toThrow();
    cancelled.abort();
    await stopped;
    expect((await results[0])?.sections).toHaveLength(1);
    expect((await results[2])?.sections[0]).toMatchObject({ text: "c" });
  });

  it("reads scans with the `ocr` function, and only scans", async () => {
    const seen: string[] = [];
    const ocr = parser("worker.mjs", {
      ocr: async ({ name, data }) => {
        seen.push(name);
        expect(Buffer.from(data).subarray(0, 5).toString()).toBe("%PDF-");
        return ["", "Recognised text"];
      },
    });
    expect((await ocr.parse("scan.pdf", pdf(["", ""]))).sections).toEqual([{ kind: "text", location: "Page 2", text: "Recognised text" }]);
    await ocr.parse("text.pdf", pdf(["Hello"]));
    await expect(ocr.parse("bad.pdf", bytes("%PDF-1.7 garbage"))).rejects.toThrow("damaged");
    expect(seen).toEqual(["scan.pdf"]);
  });

  it("contains a text recognition that fails, hangs or returns nonsense", async () => {
    const scan = pdf([""]);
    await expect(parser("worker.mjs", { ocr: () => Promise.reject(new Error("key abc")) }).parse("s.pdf", scan)).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR", message: expect.not.stringContaining("abc") as string });
    await expect(parser("worker.mjs", { ocr: () => new Promise(() => undefined), ocrTimeoutMs: 50 }).parse("s.pdf", scan)).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR" });
    await expect(parser("worker.mjs", { ocr: () => Promise.resolve("text" as never) }).parse("s.pdf", scan)).rejects.toThrow("array of strings");
    await expect(parser("worker.mjs", { ocr: () => Promise.resolve([""]) }).parse("s.pdf", scan)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("refuses a Node.js version that cannot limit the thread's memory", () => {
    const original = Object.getOwnPropertyDescriptor(Worker.prototype, "getHeapStatistics")!;
    Reflect.deleteProperty(Worker.prototype, "getHeapStatistics");
    try {
      expect(() => parser("worker.mjs").check()).toThrow("22.16");
      expect(() => parser("worker.mjs", { isolation: "inline" }).check()).not.toThrow();
    } finally {
      Object.defineProperty(Worker.prototype, "getHeapStatistics", original);
    }
  });

  it("explains a missing worker file", () => {
    expect(() => parser("worker.mjs", { workerUrl: url("nowhere.mjs") }).check()).toThrow("serverExternalPackages");
  });
});
