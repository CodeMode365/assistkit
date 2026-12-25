import { mkdir, mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createMockProvider } from "@assistkit/core/testing";
import { createInMemoryKnowledgeStore, createKnowledge, directory, diskFileStore, file, text, type FileStore, type Knowledge, type KnowledgeOptions, type KnowledgeStore } from "@assistkit/knowledge";
import { knowledgeStoreContract } from "@assistkit/knowledge/testing";
import type { ConversationNamespace } from "@assistkit/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chunkSections } from "../src/chunk.js";
import { exactTerms } from "../src/terms.js";
import { bytes, pdf } from "./fixtures.js";

const SPACE: ConversationNamespace = { kind: "conversation", tenantId: "t1", userId: "u1", conversationId: "c1" };
const provider = () => createMockProvider({ embeddingDimensions: 256 });
const create = (options: Partial<KnowledgeOptions> = {}) =>
  createKnowledge({ embedder: { provider: provider() }, parsing: { isolation: "inline" }, uploads: { enabled: true }, ...options });

knowledgeStoreContract("in-memory", { describe, it }, () => createInMemoryKnowledgeStore());

describe("chunkSections", () => {
  it("keeps every word, within the limit, without crossing sections", () => {
    const words = Array.from({ length: 900 }, (_unused, index) => `w${index}`);
    const long = [words.slice(0, 300).join(" "), words.slice(300, 600).join(". "), words.slice(600).join("\n")].join("\n\n");
    const chunks = chunkSections([{ kind: "text", location: "A", text: long }, { kind: "text", location: "B", text: "tail" }], 300);
    expect(chunks.every((chunk) => chunk.text.length <= 300)).toBe(true);
    expect(chunks.at(-1)).toEqual({ text: "tail", location: "B" });
    expect(chunks.slice(0, -1).flatMap((chunk) => chunk.text.match(/w\d+/g) ?? [])).toEqual(words);
  });

  it("splits a long text without spaces in linear time", () => {
    const started = performance.now();
    expect(chunkSections([{ kind: "text", text: "x".repeat(8_000_000) }], 200)).toHaveLength(40_000);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("does not split emoji", () => {
    const chunks = chunkSections([{ kind: "text", text: "😀".repeat(301) }], 201);
    expect(chunks.map((chunk) => chunk.text).join("")).toBe("😀".repeat(301));
    expect(chunks.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk.text))).toBe(true);
  });

  it("locates table rows", () => {
    const rows = [2, 3, 7].map((number) => ({ number, text: "x".repeat(100) }));
    expect(chunkSections([{ kind: "table", sheet: "Prices", rows }], 210).map((chunk) => chunk.location)).toEqual(['Sheet "Prices", rows 2–3', 'Sheet "Prices", row 7']);
    expect(chunkSections([{ kind: "table", rows }], 1_000)[0]?.location).toBe("Rows 2–7");
  });
});

describe("search and read", () => {
  it("finds the relevant passage and says where it is", async () => {
    const knowledge = create({ sources: [text({ name: "faq.md", url: "/faq", content: "# Refunds\nRefunds are paid within thirty days.\n# Shipping\nParcels leave our warehouse on Monday." })] });
    await knowledge.initialize();
    const [best] = await knowledge.search({ tenantId: "t1" }, "refunds paid within how many days");
    expect(best).toMatchObject({ documentName: "faq.md", location: "Refunds", url: "/faq" });
  });

  it("shows uploads only in their own conversation", async () => {
    const knowledge = create();
    const document = await knowledge.addDocument(SPACE, { name: "a.txt", data: bytes("private salary data") });
    expect(await knowledge.search({ tenantId: "t1", conversation: SPACE }, "salary")).toHaveLength(1);
    for (const conversation of [undefined, { ...SPACE, conversationId: "c2" }, { ...SPACE, userId: "u2" }, { ...SPACE, tenantId: "t2" }]) {
      expect(await knowledge.search({ tenantId: "t1", conversation }, "salary")).toEqual([]);
      expect(await knowledge.read({ tenantId: "t1", conversation }, document.id, { from: 0, maxChars: 1_000 })).toBeNull();
    }
  });

  it("limits tenant documents to their tenant", async () => {
    const knowledge = create({ sources: [text({ name: "a", content: "for one tenant", tenantId: "t1" }), text({ name: "b", content: "for everyone" })] });
    await knowledge.initialize();
    expect((await knowledge.search({ tenantId: "t1" }, "tenant")).map((hit) => hit.documentName).sort()).toEqual(["a.txt", "b.txt"]);
    expect((await knowledge.search({ tenantId: "t2" }, "tenant")).map((hit) => hit.documentName)).toEqual(["b.txt"]);
  });

  it("keeps room for uploads when shared documents match better", async () => {
    const knowledge = create({ sources: Array.from({ length: 8 }, (_unused, index) => text({ name: `s${index}`, content: `annual report summary ${index}` })) });
    await knowledge.initialize();
    await knowledge.addDocument(SPACE, { name: "mine.txt", data: bytes("zebra quartz") });
    const hits = await knowledge.search({ tenantId: "t1", conversation: SPACE }, "annual report summary");
    expect(hits).toHaveLength(6);
    expect(hits.some((hit) => hit.documentName === "mine.txt")).toBe(true);
  });

  it.each([1, 2, 3])("leaves room for shared documents with topK %i", async (topK) => {
    const knowledge = create({ search: { topK }, sources: [text({ name: "shared", content: "annual report summary" })] });
    await knowledge.initialize();
    for (const name of ["a", "b", "c"]) await knowledge.addDocument(SPACE, { name: `${name}.txt`, data: bytes("zebra quartz") });
    const hits = await knowledge.search({ tenantId: "t1", conversation: SPACE }, "annual report summary");
    expect(hits).toHaveLength(topK);
    expect(hits[0]?.documentName).toBe("shared.txt");
  });

  it("does not spend places on uploads below minScore", async () => {
    const sources = Array.from({ length: 6 }, (_unused, index) => text({ name: `s${index}`, content: "annual report summary" }));
    const knowledge = create({ search: { topK: 6, minScore: 0.3 }, sources });
    await knowledge.initialize();
    await knowledge.addDocument(SPACE, { name: "mine.txt", data: bytes("zebra quartz") });
    const hits = await knowledge.search({ tenantId: "t1", conversation: SPACE }, "annual report summary");
    expect(hits.map((hit) => hit.documentName).sort()).toEqual(sources.map((_source, index) => `s${index}.txt`));
  });

  it("finds a code that similarity misses, even below minScore", async () => {
    const noise = Array.from({ length: 12 }, (_unused, index) => text({ name: `n${index}`, content: `which warehouse holds the part number ${index}` }));
    const sources = [...noise, text({ name: "stock", content: "Zebra quartz violin KX-4471 marble lantern copper" })];
    const query = "which warehouse holds the part number kx-4471?";
    const plain = createInMemoryKnowledgeStore();
    const semantic: KnowledgeStore = new Proxy(plain, {
      get: (target, key) => {
        if (key === "searchTerms") return undefined;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? (value.bind(target) as unknown) : value;
      },
    });
    const without = create({ sources, store: semantic });
    await without.initialize();
    expect((await without.search({ tenantId: "t1" }, query)).some((hit) => hit.documentName === "stock.txt")).toBe(false);
    const knowledge = create({ sources, search: { minScore: 0.4 } });
    await knowledge.initialize();
    const hits = await knowledge.search({ tenantId: "t1" }, query);
    expect(hits.slice(0, 2).map((hit) => hit.documentName)).toContain("stock.txt");
  });

  it("recognises codes, not words or short numbers", () => {
    expect(exactTerms("Is KX-4471 (or v2.10, INV/2024/17) in stock for 5 days? kx-4471.")).toEqual(["KX-4471", "v2.10", "INV/2024/17"]);
    expect(exactTerms("no codes here")).toEqual([]);
    expect(exactTerms(Array.from({ length: 50 }, (_unused, index) => `A${index}00`).join(" "))).toHaveLength(8);
  });

  it("reads a whole document in parts", async () => {
    const knowledge = create({ passageChars: 200 });
    const lines = Array.from({ length: 400 }, (_unused, index) => `line ${index} ${"x".repeat(100)}`);
    const { id } = await knowledge.addDocument(SPACE, { name: "long.txt", data: bytes(lines.join("\n\n")) });
    const seen: string[] = [];
    for (let from: number | undefined = 0; from !== undefined; ) {
      const part = await knowledge.read({ tenantId: "t1", conversation: SPACE }, id, { from, maxChars: 3_000 });
      expect(part?.passages.reduce((sum, passage) => sum + passage.text.length, 0)).toBeLessThanOrEqual(3_000);
      seen.push(...(part?.passages.map((passage) => passage.text) ?? []));
      from = part?.next;
    }
    expect(seen).toEqual(lines);
  });
});

describe("predefined documents", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "assistkit-knowledge-"));
    await mkdir(join(root, "docs/sub"), { recursive: true });
    await writeFile(join(root, "docs/a.md"), "alpha");
    await writeFile(join(root, "docs/sub/b.txt"), "beta");
    await writeFile(join(root, "secret.txt"), "outside");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("indexes only what changed", async () => {
    const embedder = provider();
    const knowledge = create({ embedder: { provider: embedder }, sources: [directory(join(root, "docs"))] });
    expect(await knowledge.sync()).toMatchObject({ added: 2, updated: 0, unchanged: 0, removed: 0 });
    const calls = embedder.embedRequests.length;
    expect(await knowledge.sync()).toMatchObject({ added: 0, unchanged: 2 });
    expect(embedder.embedRequests).toHaveLength(calls);
    await writeFile(join(root, "docs/a.md"), "alpha two");
    await rm(join(root, "docs/sub"), { recursive: true });
    expect(await knowledge.sync()).toMatchObject({ added: 0, updated: 1, unchanged: 0, removed: 1 });
  });

  it("knows a source by its place, however its path is written", async () => {
    const store = createInMemoryKnowledgeStore();
    const local = await mkdtemp(join(process.cwd(), "node_modules/.sources-test-"));
    try {
      await writeFile(join(local, "a.md"), "alpha");
      const short = relative(process.cwd(), local);
      const at = (path: string) => create({ store, sources: [directory(path), file(join(path, "a.md"))] }).sync();
      expect(await at(short)).toMatchObject({ added: 2 });
      expect(await at(`./${short}/`)).toMatchObject({ unchanged: 2, removed: 0 });
      expect(await at(local)).toMatchObject({ unchanged: 2, removed: 0 });
    } finally {
      await rm(local, { recursive: true });
    }
    const named = createInMemoryKnowledgeStore();
    await create({ store: named, sources: [directory(join(root, "docs"), { id: "docs" })] }).sync();
    await rename(join(root, "docs"), join(root, "moved"));
    expect(await create({ store: named, sources: [directory(join(root, "moved"), { id: "docs" })] }).sync()).toMatchObject({ unchanged: 2, removed: 0 });
  });

  it("accepts extensions without a dot and refuses unknown ones", async () => {
    expect((await directory(join(root, "docs"), { extensions: ["MD"] }).list()).map((document) => document.name)).toEqual(["a.md"]);
    expect(() => directory("x", { extensions: ["exe"] })).toThrow("not supported");
    expect(() => directory("x", { extensions: [] })).toThrow("must not be empty");
  });

  it("treats text as plain unless its name says otherwise", async () => {
    const names = await Promise.all(["Release 2.0", "report.pdf", "notes.MD", "plain"].map(async (name) => (await text({ name, content: "x" }).list())[0]?.name));
    expect(names).toEqual(["Release 2.0.txt", "report.pdf.txt", "notes.MD", "plain.txt"]);
  });

  it("goes on after a file crashes the parser, and waits while uploads use it", async () => {
    const knowledge = create({
      sources: [text({ name: "one", content: "alpha" }), { list: () => Promise.resolve([{ key: "scan", name: "scan.pdf", read: () => Promise.resolve(pdf([""])) }]) }, text({ name: "two", content: "beta" })],
      parsing: { isolation: "inline", maxConcurrent: 1, ocr: () => Promise.reject(new Error("offline")) },
    });
    const done = new AbortController();
    const uploads = (async () => {
      for (let index = 0; !done.signal.aborted; index += 1) {
        await knowledge.addDocument({ ...SPACE, conversationId: `c${index}` }, { name: "u.txt", data: bytes("upload") }).catch((error: unknown) => expect(error).toMatchObject({ code: "OVERLOADED" }));
        // Lets the PDF parser run.
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    const report = await knowledge.sync().finally(() => done.abort());
    await uploads;
    expect(report).toMatchObject({ added: 2, failed: [{ name: "scan.pdf" }] });
  });

  it("waits for a parser that an upload is using", async () => {
    let finish = (): void => undefined;
    let knowledge!: Knowledge;
    let upload!: Promise<unknown>;
    const reading = new Promise<void>((started) => {
      const ocr = async () => {
        started();
        await new Promise<void>((resolve) => (finish = resolve));
        return ["scanned"];
      };
      knowledge = create({ sources: [text({ name: "one", content: "alpha" })], parsing: { isolation: "inline", maxConcurrent: 1, maxWaitMs: 0, ocr } });
      upload = knowledge.addDocument(SPACE, { name: "scan.pdf", data: pdf([""]) });
    });
    await reading;
    await expect(knowledge.addDocument(SPACE, { name: "b.txt", data: bytes("x") })).rejects.toMatchObject({ code: "OVERLOADED" });
    const sync = knowledge.sync();
    // Long enough for the sync to reach the parser.
    await new Promise((resolve) => setTimeout(resolve, 20));
    finish();
    expect(await sync).toMatchObject({ added: 1, failed: [] });
    await upload;
  });

  it("stops when the signal is aborted", async () => {
    const controller = new AbortController();
    const slow = { list: () => Promise.resolve(["a", "b"].map((name) => ({ key: name, name: `${name}.txt`, read: () => (controller.abort(), Promise.resolve(bytes("x"))) }))) };
    const store = createInMemoryKnowledgeStore();
    await expect(create({ store, sources: [slow] }).sync({ signal: controller.signal })).rejects.toThrow();
    expect(await store.listShared()).toEqual([]);
  });

  it("indexes again when the passage size or model changes", async () => {
    const store = createInMemoryKnowledgeStore();
    const sources = [text({ name: "a", content: "alpha" })];
    await create({ store, sources }).sync();
    expect(await create({ store, sources, passageChars: 500 }).sync()).toMatchObject({ updated: 1 });
    expect(await create({ store, sources, passageChars: 500, embedder: { provider: provider(), model: "other" } }).sync()).toMatchObject({ updated: 1 });
  });

  it("changes nothing when a source is unavailable", async () => {
    const store = createInMemoryKnowledgeStore();
    await create({ store, sources: [directory(join(root, "docs"))] }).sync();
    await rm(join(root, "docs"), { recursive: true });
    await expect(create({ store, sources: [directory(join(root, "docs"))] }).sync()).rejects.toMatchObject({ code: "CONFIGURATION_ERROR" });
    expect(await store.listShared()).toHaveLength(2);
  });

  it("does not remove documents when an instance has no sources", async () => {
    const store = createInMemoryKnowledgeStore();
    await create({ store, sources: [text({ name: "a", content: "alpha" })] }).sync();
    await create({ store }).initialize();
    expect(await store.listShared()).toHaveLength(1);
  });

  it("reports a broken file, keeps its old version and indexes the rest", async () => {
    const knowledge = create({ sources: [directory(join(root, "docs"))] });
    await knowledge.sync();
    await writeFile(join(root, "docs/a.md"), new Uint8Array([1, 0, 2]));
    await writeFile(join(root, "docs/c.txt"), "gamma");
    const report = await knowledge.sync();
    expect(report).toMatchObject({ added: 1, removed: 0, failed: [{ name: "a.md" }] });
    expect((await knowledge.search({ tenantId: "t" }, "alpha")).some((hit) => hit.text === "alpha")).toBe(true);
  });

  it("stays inside the directory and skips hidden files", async () => {
    await symlink(join(root, "secret.txt"), join(root, "docs/link.txt"));
    await symlink(join(root, "docs/a.md"), join(root, "docs/inside.md"));
    await writeFile(join(root, "docs/.env.txt"), "TOKEN");
    const names = (await directory(join(root, "docs")).list()).map((document) => document.name);
    expect(names.sort()).toEqual(["a.md", "b.txt", "inside.md"]);
  });

  it("checks again when it reads, so a swapped link cannot escape", async () => {
    const [document] = await directory(join(root, "docs")).list();
    await rm(join(root, "docs/a.md"));
    await symlink(join(root, "secret.txt"), join(root, "docs/a.md"));
    await expect(document!.read()).rejects.toThrow("outside");
  });

  it("refuses script links and duplicate documents", async () => {
    expect(() => file("a.pdf", { url: "javascript:alert(1)" })).toThrow("http(s)");
    expect(() => file("a.pdf", { url: "//evil.example" })).toThrow("http(s)");
    await expect(create({ sources: [text({ name: "a", content: "1" }), text({ name: "a", content: "2" })] }).sync()).rejects.toThrow("more than one source");
  });
});

describe("configuration", () => {
  it("needs a provider with embeddings", () => {
    expect(() => createKnowledge({ embedder: { provider: { name: "anthropic" } } })).toThrow("cannot create embeddings");
  });

  it("has uploads off by default and rejects bad numbers", async () => {
    expect(create({ uploads: undefined }).uploads).toBeUndefined();
    expect(await create({ uploads: {} }).uploads?.enabled?.()).toBe(false);
    expect(() => create({ uploads: undefined }).setUploadsEnabled(true)).toThrow("uploads");
    expect(() => create({ uploads: { rateLimit: { max: 0, windowMs: 1 } } })).toThrow("uploads.rateLimit.max");
    expect(() => create({ uploads: { enabled: true, maxDocuments: 0 } })).toThrow("uploads.maxDocuments");
  });

  it("rejects malformed embeddings", async () => {
    const broken = { name: "broken", embed: () => Promise.resolve({ embeddings: [[Number.NaN]], model: "m" }) };
    await expect(create({ embedder: { provider: broken } }).initialize()).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR" });
  });
});

describe("where uploads are kept", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "assistkit-files-"));
  });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("keeps uploads in their own store, and searches both", async () => {
    const [main, uploads] = [createInMemoryKnowledgeStore(), createInMemoryKnowledgeStore()];
    const knowledge = create({ store: main, uploads: { enabled: true, store: uploads }, sources: [text({ name: "shared", content: "shared zebra" })] });
    await knowledge.initialize();
    const { id } = await knowledge.addDocument(SPACE, { name: "mine.txt", data: bytes("uploaded zebra") });
    expect(await main.listDocuments(SPACE)).toEqual([]);
    expect(await uploads.listDocuments(SPACE)).toHaveLength(1);
    expect(await uploads.listShared()).toEqual([]);
    const scope = { tenantId: "t1", conversation: SPACE };
    expect((await knowledge.search(scope, "zebra")).map((hit) => hit.documentName).sort()).toEqual(["mine.txt", "shared.txt"]);
    expect((await knowledge.read(scope, id, { from: 0, maxChars: 100 }))?.passages).toHaveLength(1);
    await knowledge.deleteConversation(SPACE);
    expect(await uploads.listDocuments(SPACE)).toEqual([]);
  });

  it("keeps the original file on disk until the document or conversation is deleted", async () => {
    const root = join(folder, "files");
    const knowledge = create({ uploads: { enabled: true, fileStore: diskFileStore({ folder: root }) } });
    const [first, second] = [await knowledge.addDocument(SPACE, { name: "../../a.txt", data: bytes("original") }), await knowledge.addDocument(SPACE, { name: "b.txt", data: bytes("other") })];
    const [space] = await readdir(root);
    expect((await readdir(join(root, space!))).sort()).toEqual([first.id, second.id].sort());
    expect((await stat(join(root, space!, first.id))).mode & 0o777).toBe(0o600);
    expect(Buffer.from((await knowledge.getFile(SPACE, first.id))!.data).toString()).toBe("original");
    for (const other of [{ ...SPACE, userId: "u2" }, { ...SPACE, tenantId: "t2" }, { ...SPACE, conversationId: "c2" }]) {
      expect(await knowledge.getFile(other, first.id)).toBeNull();
      expect(await knowledge.deleteDocument(other, first.id)).toBe(false);
    }
    expect(await knowledge.getFile(SPACE, `../${space!}/${first.id}`)).toBeNull();
    expect(await knowledge.deleteDocument(SPACE, first.id)).toBe(true);
    expect(await readdir(join(root, space!))).toEqual([second.id]);
    await knowledge.deleteConversation(SPACE);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses files beyond the folder's limit, and counts files that were already there", async () => {
    const root = join(folder, "files");
    const open = () => create({ uploads: { enabled: true, fileStore: diskFileStore({ folder: root, maxBytes: 10 }) } });
    const first = open();
    const { id } = await first.addDocument(SPACE, { name: "a.txt", data: bytes("six by") });
    await expect(first.addDocument(SPACE, { name: "b.txt", data: bytes("other") })).rejects.toMatchObject({ code: "OVERLOADED" });
    expect(await first.listDocuments(SPACE)).toHaveLength(1);
    await expect(open().addDocument(SPACE, { name: "b.txt", data: bytes("other") })).rejects.toMatchObject({ code: "OVERLOADED" });
    await first.deleteDocument(SPACE, id);
    const both = await Promise.allSettled([first.addDocument(SPACE, { name: "b.txt", data: bytes("sixsix") }), first.addDocument(SPACE, { name: "c.txt", data: bytes("sixsix") })]);
    expect(both.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    await first.deleteConversation(SPACE);
    await first.addDocument(SPACE, { name: "d.txt", data: bytes("ten bytes!") });
    expect(() => diskFileStore({ folder: root, maxBytes: 0 })).toThrow("maxBytes");
  });

  it("counts files that are already there when the folder is a link", async () => {
    const target = join(folder, "target");
    await mkdir(join(target, "space"), { recursive: true });
    await writeFile(join(target, "space", "old"), "12345678");
    await symlink(target, join(folder, "link"));
    const store = diskFileStore({ folder: join(folder, "link"), maxBytes: 10 });
    await expect(store.put(SPACE, { id: "a", name: "a", format: "text", data: bytes("12345") })).rejects.toMatchObject({ code: "OVERLOADED" });
    await store.put(SPACE, { id: "b", name: "b", format: "text", data: bytes("12") });
  });

  it("counts a file once when it is deleted several times at once", async () => {
    const store = diskFileStore({ folder: join(folder, "files"), maxBytes: 10 });
    const put = (id: string) => store.put(SPACE, { id, name: "a", format: "text", data: bytes("12345") });
    await put("a");
    await put("b");
    await Promise.all([store.delete(SPACE, "a"), store.delete(SPACE, "a"), store.delete(SPACE, "a")]);
    await put("c");
    await expect(put("d")).rejects.toMatchObject({ code: "OVERLOADED" });
    await Promise.all([store.deleteNamespace(SPACE), store.deleteNamespace(SPACE)]);
    await Promise.allSettled(["e", "f", "g"].map(put));
    expect(await readdir(join(folder, "files"), { recursive: true })).toHaveLength(3);
  });

  it("deletes the files of documents that the in-memory store drops", async () => {
    const root = join(folder, "files");
    const knowledge = create({ uploads: { enabled: true, store: createInMemoryKnowledgeStore({ maxUploadedPassages: 1 }), fileStore: diskFileStore({ folder: root }) } });
    await knowledge.addDocument(SPACE, { name: "a.txt", data: bytes("first") });
    const { id } = await knowledge.addDocument({ ...SPACE, conversationId: "c2" }, { name: "b.txt", data: bytes("second") });
    await expect.poll(async () => (await readdir(root, { recursive: true })).filter((path) => path.includes("doc_"))).toEqual([expect.stringContaining(id)]);
  });

  it("does not keep a file whose document was dropped while it was written", async () => {
    const store = createInMemoryKnowledgeStore();
    const deleted: string[] = [];
    const files: FileStore = {
      put: async (space, { id }) => {
        await store.deleteDocument(space, id);
      },
      get: () => Promise.resolve(null),
      delete: (_space, id) => {
        deleted.push(id);
        return Promise.resolve();
      },
      deleteNamespace: () => Promise.resolve(),
    };
    const knowledge = create({ uploads: { enabled: true, store, fileStore: files } });
    await expect(knowledge.addDocument(SPACE, { name: "a.txt", data: bytes("x") })).rejects.toMatchObject({ code: "OVERLOADED" });
    expect(deleted).toHaveLength(1);
  });

  it("keeps the document and its file together when the file store fails", async () => {
    let broken = true;
    const files: FileStore = {
      put: () => (broken ? Promise.reject(new Error("bucket secret-name")) : Promise.resolve()),
      get: () => Promise.resolve(null),
      delete: () => (broken ? Promise.reject(new Error("bucket secret-name")) : Promise.resolve()),
      deleteNamespace: () => Promise.resolve(),
    };
    const knowledge = create({ uploads: { enabled: true, fileStore: files } });
    await expect(knowledge.addDocument(SPACE, { name: "a.txt", data: bytes("x") })).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR", message: expect.not.stringContaining("secret") as string });
    expect(await knowledge.listDocuments(SPACE)).toEqual([]);
    broken = false;
    const { id } = await knowledge.addDocument(SPACE, { name: "a.txt", data: bytes("x") });
    broken = true;
    await expect(knowledge.deleteDocument(SPACE, id)).rejects.toMatchObject({ code: "KNOWLEDGE_RETRIEVAL_ERROR" });
    expect(await knowledge.listDocuments(SPACE)).toHaveLength(1);
  });
});

describe("in-memory limits", () => {
  it("refuses a document with too many passages before paying for embeddings", async () => {
    const provider = createMockProvider({ embeddingDimensions: 8 });
    let embedded = 0;
    const knowledge = createKnowledge({
      embedder: {
        provider: {
          name: "counting",
          embed: (request) => {
            embedded += request.input.length;
            return provider.embed!(request);
          },
        },
      },
      parsing: { isolation: "inline", maxPassages: 10 },
    });
    const upload = { name: "a.md", data: new TextEncoder().encode("# a\n".repeat(11)) };
    await expect(knowledge.addDocument({ kind: "conversation", tenantId: "t", userId: "u", conversationId: "c" }, upload)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    // Only the request that learns the vector size.
    expect(embedded).toBe(1);
  });

  it("limits passages of uploads more than those of predefined documents", async () => {
    const content = Array.from({ length: 4 }, (_unused, index) => `# H${index}\nx`).join("\n");
    const knowledge = create({ uploads: { enabled: true, maxPassages: 3 }, sources: [text({ name: "s.md", content })] });
    expect((await knowledge.sync()).added).toBe(1);
    await expect(knowledge.addDocument(SPACE, { name: "a.md", data: bytes(content) })).rejects.toThrow("the limit is 3");
  });

  it("makes room for a large document quickly, however many small ones are dropped", async () => {
    const store = createInMemoryKnowledgeStore({ maxUploadedPassages: 12_000, maxPassagesPerUser: 6_000 });
    const passage = (ordinal: number) => ({ ordinal, text: "x", embedding: [1] });
    const document = { id: "d", name: "d", format: "text", bytes: 1, model: "m", createdAt: "2026-01-01T00:00:00.000Z" };
    const space = (user: number): ConversationNamespace => ({ ...SPACE, userId: `u${user}` });
    for (let user = 0; user < 12_000; user += 1) await store.putDocument(space(user), document, [passage(0)]);
    const started = performance.now();
    await store.putDocument(SPACE, document, Array.from({ length: 6_000 }, (_unused, index) => passage(index)));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(await store.listDocuments(space(5_999))).toEqual([]);
    expect(await store.listDocuments(space(6_000))).toHaveLength(1);
    expect(await store.listDocuments(SPACE)).toHaveLength(1);
  });

  it("drops the least recently used conversation, never shared documents", async () => {
    const store = createInMemoryKnowledgeStore({ maxUploadedPassages: 2, maxPassagesPerUser: 2 });
    const put = (space: ConversationNamespace | { kind: "shared" }) =>
      store.putDocument(space, { id: "d", name: "d", format: "text", bytes: 1, createdAt: "2026-01-01T00:00:00.000Z", model: "m" }, [{ ordinal: 0, text: "x", embedding: [1] }]);
    const spaces = ["c1", "c2", "c3"].map((conversationId) => ({ ...SPACE, conversationId }));
    await put({ kind: "shared" });
    await put(spaces[0]!);
    await put(spaces[1]!);
    await store.listDocuments(spaces[0]!);
    await put(spaces[2]!);
    expect(await Promise.all(spaces.map(async (space) => (await store.listDocuments(space)).length))).toEqual([1, 0, 1]);
    expect(await store.listShared()).toHaveLength(1);
  });

  it("does not let one user push out another's documents", async () => {
    const store = createInMemoryKnowledgeStore({ maxUploadedPassages: 8 });
    const put = (userId: string, conversationId: string, count = 1, id = "d") =>
      store.putDocument(
        { ...SPACE, userId, conversationId },
        { id, name: "d", format: "text", bytes: 1, createdAt: "2026-01-01T00:00:00.000Z", model: "m" },
        Array.from({ length: count }, (_unused, ordinal) => ({ ordinal, text: "x", embedding: [1] })),
      );
    const held = async (userId: string) =>
      (await Promise.all(Array.from({ length: 20 }, (_unused, index) => store.listDocuments({ ...SPACE, userId, conversationId: `c${index}` })))).flat().length;
    await put("victim", "c0");
    for (let index = 0; index < 20; index += 1) await put("attacker", `c${index}`);
    expect([await held("victim"), await held("attacker")]).toEqual([1, 2]);
    // One conversation cannot exceed the share either; replacing a document does not count twice.
    await expect(put("attacker", "c1", 3)).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    await put("other", "c0", 2);
    await put("other", "c0", 2);
    await expect(put("other", "c0", 1, "second")).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    // The whole store is full: those who hold most give way first.
    for (const user of ["u1", "u2", "u3", "u4"]) await put(user, "c0");
    expect(await held("victim")).toBe(1);
  });
});
