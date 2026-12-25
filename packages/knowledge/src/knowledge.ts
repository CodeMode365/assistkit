import { createHash } from "node:crypto";
import {
  AssistantConfigurationError,
  createId,
  isAssistantError,
  KnowledgeRetrievalError,
  OverloadedError,
  silentLogger,
  throwIfAborted,
  ValidationError,
} from "@assistkit/server";
import type {
  ConversationNamespace,
  DocumentFile,
  DocumentPassage,
  DocumentReadResult,
  DocumentRecord,
  DocumentUpload,
  KnowledgeBase,
  KnowledgeScope,
  Logger,
  Principal,
  UploadPolicy,
} from "@assistkit/server";
import { chunkSections, INDEX_VERSION } from "./chunk.js";
import { Embedder, type EmbedderOptions } from "./embed.js";
import type { FileStore } from "./files.js";
import { EXTENSIONS } from "./parse/index.js";
import { pdfjsFolder } from "./parse/pdf.js";
import { DocumentParser, DocumentParserError, type OcrFunction } from "./parse/runner.js";
import type { DocumentSource, SourceDocument } from "./sources.js";
import { createInMemoryKnowledgeStore } from "./stores/in-memory.js";
import type { KnowledgeNamespace, KnowledgeStore, SearchHit, SharedNamespace, StoredDocument } from "./stores/types.js";
import { countTerms, exactTerms } from "./terms.js";

export interface UploadOptions {
  /**
   * Let users attach documents to their conversations. Default false. A function is asked for every upload and
   * every time a browser loads the configuration, so it can read a setting shared by all your servers. While
   * uploads are off, the attach button is hidden and new files are refused; documents already attached stay
   * usable. See also `knowledge.setUploadsEnabled()`.
   */
  readonly enabled?: boolean | (() => boolean | Promise<boolean>) | undefined;
  /** Where the text and vectors of uploads are kept. Default: the main `store`. */
  readonly store?: KnowledgeStore | undefined;
  /** Where the uploaded files themselves are kept, for example `diskFileStore()`. Default: they are not kept. */
  readonly fileStore?: FileStore | undefined;
  /**
   * Uploads per user, counted by this process. Default 30 per hour; false for no limit. Anonymous visitors can
   * start new sessions, so limit those by address with the handler's `rateLimit`.
   */
  readonly rateLimit?: { readonly max: number; readonly windowMs: number } | false | undefined;
  /** Default 10 MB. */
  readonly maxFileBytes?: number | undefined;
  /** Documents per conversation. Default 10. */
  readonly maxDocuments?: number | undefined;
  /** Uploads held in memory at the same time, over all users; more are refused with OVERLOADED. Default 16. */
  readonly maxConcurrent?: number | undefined;
  /** Passages per uploaded document. Each one costs an embedding. Default 2000, and never more than `parsing.maxPassages`. */
  readonly maxPassages?: number | undefined;
  /** Longest time a file may take to arrive, so that stalled uploads do not keep others out. Default 60000. */
  readonly readTimeoutMs?: number | undefined;
  /** Return false to refuse a user, for example anonymous visitors. Runs before the file is read. */
  readonly authorize?: ((principal: Principal) => boolean | Promise<boolean>) | undefined;
}

export interface ParsingOptions {
  /**
   * "worker" (default) reads each file in a separate process that can be stopped, and whose crash does not
   * affect the server. "inline" reads it in the server's main thread, without a time or memory limit: use it
   * only for files you trust.
   */
  readonly isolation?: "worker" | "inline" | undefined;
  /** Default 15000. */
  readonly timeoutMs?: number | undefined;
  /** Memory of a parser process: its JavaScript heap, and as much again in buffers. Default 512. */
  readonly maxMemoryMb?: number | undefined;
  /** Files read at the same time. More wait their turn. Default 4. */
  readonly maxConcurrent?: number | undefined;
  /** How long an upload waits for its turn before it is refused with OVERLOADED. Default 10000; 0 refuses at once. */
  readonly maxWaitMs?: number | undefined;
  /** Default 500. */
  readonly maxPages?: number | undefined;
  /** Characters of text per document. Default 1,000,000. */
  readonly maxTextChars?: number | undefined;
  /** Passages per document. Each one costs an embedding. Default 5000. */
  readonly maxPassages?: number | undefined;
  /** Unpacked size of a Word, Excel or PowerPoint file. Default 100 MB. */
  readonly maxUnzippedBytes?: number | undefined;
  /**
   * Reads scanned PDFs, which contain pictures of text: called with a PDF that has no text at all. The file goes
   * to whatever service you call here. Runs outside the parser process and its limits.
   */
  readonly ocr?: OcrFunction | undefined;
  /** Default 120000. */
  readonly ocrTimeoutMs?: number | undefined;
}

export interface KnowledgeOptions {
  /** Turns text into vectors. Separate from the chat provider, because not every provider has embeddings. */
  readonly embedder: EmbedderOptions;
  /** Default: a bounded in-memory store. */
  readonly store?: KnowledgeStore | undefined;
  /** Predefined documents every user can ask about. */
  readonly sources?: readonly DocumentSource[] | undefined;
  /** Index `sources` when the assistant starts. Set false to call `sync()` yourself, for example on deploy. Default true. */
  readonly syncOnInitialize?: boolean | undefined;
  readonly uploads?: UploadOptions | undefined;
  /** Tell the model to answer only from documents and tool results. A strong hint, not a guarantee. Default false. */
  readonly onlyFromDocuments?: boolean | undefined;
  readonly search?:
    | {
        /** Passages per search. Default 6. */
        readonly topK?: number | undefined;
        /** Drop passages below this similarity. Depends on the embedding model. Default: none. */
        readonly minScore?: number | undefined;
      }
    | undefined;
  /** Largest passage, in characters. Default 1200. */
  readonly passageChars?: number | undefined;
  readonly parsing?: ParsingOptions | undefined;
}

export interface SyncReport {
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly removed: number;
  /** Files that could not be read. A version indexed earlier stays available. */
  readonly failed: readonly { readonly name: string; readonly reason: string }[];
}

function positive(value: number | undefined, fallback: number, path: string): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < 1) throw new AssistantConfigurationError("Invalid knowledge options", { issues: [{ path, message: "Expected a positive integer" }] });
  return result;
}

function toRecord(document: StoredDocument): DocumentRecord {
  const { id, name, format, bytes, createdAt, url } = document;
  return { id, name, format, bytes, createdAt, ...(url !== undefined ? { url } : {}) };
}

function toPassage(document: StoredDocument, passage: Pick<SearchHit, "ordinal" | "text" | "location">): DocumentPassage {
  return {
    documentId: document.id,
    documentName: document.name,
    ordinal: passage.ordinal,
    text: passage.text,
    ...(passage.location !== undefined ? { location: passage.location } : {}),
    ...(document.url !== undefined ? { url: document.url } : {}),
  };
}

interface Candidate {
  readonly hit: SearchHit;
  readonly own: boolean;
  readonly key: string;
}

interface Found {
  readonly similar: readonly Candidate[];
  readonly exact: readonly Candidate[];
}

/** Usual constant of reciprocal rank fusion: it keeps one top rank from outweighing two good ones. */
const FUSION = 60;

/** Merges both ways of searching by rank, because a similarity and a number of matches cannot be compared. */
function fuse(similar: readonly Candidate[], exact: readonly Candidate[], terms: readonly string[]): Candidate[] {
  const byScore = (a: Candidate, b: Candidate): number => b.hit.score - a.hit.score;
  const matches = new Map(exact.map((candidate) => [candidate, countTerms(candidate.hit.text, terms)]));
  const lists = [[...similar].sort(byScore), [...exact].sort((a, b) => (matches.get(b) ?? 0) - (matches.get(a) ?? 0) || byScore(a, b))];
  const merged = new Map<string, { candidate: Candidate; rank: number }>();
  for (const list of lists) {
    list.forEach((candidate, index) => {
      const entry = merged.get(candidate.key) ?? { candidate, rank: 0 };
      entry.rank += 1 / (FUSION + index);
      merged.set(candidate.key, entry);
    });
  }
  return [...merged.values()].sort((a, b) => b.rank - a.rank || byScore(a.candidate, b.candidate)).map((entry) => entry.candidate);
}

/** Passages of an attached file that a search returns even when shared documents score higher. */
const RESERVED_FOR_UPLOADS = 3;
const READ_PAGE = 50;

export class Knowledge implements KnowledgeBase {
  readonly onlyFromDocuments: boolean;
  readonly uploads: UploadPolicy | undefined;
  readonly #options: KnowledgeOptions;
  /** Predefined documents. */
  readonly #store: KnowledgeStore;
  /** Uploads; often the same store. */
  readonly #uploadStore: KnowledgeStore;
  readonly #files: FileStore | undefined;
  readonly #embedder: Embedder;
  readonly #parser: DocumentParser;
  readonly #passageChars: number;
  readonly #maxPassages: number;
  readonly #maxUploadPassages: number;
  readonly #topK: number;
  #prepared: Promise<void> | undefined;
  #uploadsOverride: boolean | undefined;
  #logger: Logger = silentLogger;

  constructor(options: KnowledgeOptions) {
    this.#options = options;
    this.#store = options.store ?? createInMemoryKnowledgeStore();
    this.#uploadStore = options.uploads?.store ?? this.#store;
    this.#files = options.uploads?.fileStore;
    this.#uploadStore.onEvict?.((namespace, ids) => void this.#deleteFiles(namespace, ids));
    this.#embedder = new Embedder(options.embedder);
    this.onlyFromDocuments = options.onlyFromDocuments === true;
    this.#passageChars = positive(options.passageChars, 1_200, "passageChars");
    if (this.#passageChars < 200 || this.#passageChars > 8_000) {
      throw new AssistantConfigurationError("Invalid knowledge options", { issues: [{ path: "passageChars", message: "Expected 200 to 8000" }] });
    }
    this.#topK = positive(options.search?.topK, 6, "search.topK");
    const parsing = options.parsing ?? {};
    this.#maxPassages = positive(parsing.maxPassages, 5_000, "parsing.maxPassages");
    this.#parser = new DocumentParser({
      isolation: parsing.isolation ?? "worker",
      timeoutMs: positive(parsing.timeoutMs, 15_000, "parsing.timeoutMs"),
      maxMemoryMb: positive(parsing.maxMemoryMb, 512, "parsing.maxMemoryMb"),
      maxConcurrent: positive(parsing.maxConcurrent, 4, "parsing.maxConcurrent"),
      maxWaitMs: parsing.maxWaitMs === 0 ? 0 : positive(parsing.maxWaitMs, 10_000, "parsing.maxWaitMs"),
      ocr: parsing.ocr,
      ocrTimeoutMs: positive(parsing.ocrTimeoutMs, 120_000, "parsing.ocrTimeoutMs"),
      limits: {
        maxPages: positive(parsing.maxPages, 500, "parsing.maxPages"),
        maxTextChars: positive(parsing.maxTextChars, 1_000_000, "parsing.maxTextChars"),
        maxUnzippedBytes: positive(parsing.maxUnzippedBytes, 100_000_000, "parsing.maxUnzippedBytes"),
      },
    });
    const uploads = options.uploads;
    this.#maxUploadPassages = Math.min(positive(uploads?.maxPassages, 2_000, "uploads.maxPassages"), this.#maxPassages);
    if (uploads) {
      const { authorize, enabled, rateLimit } = uploads;
      this.uploads = {
        enabled: () => this.#uploadsOverride ?? (typeof enabled === "function" ? enabled() : enabled === true),
        ...(rateLimit !== false
          ? { rateLimit: { max: positive(rateLimit?.max, 30, "uploads.rateLimit.max"), windowMs: positive(rateLimit?.windowMs, 3_600_000, "uploads.rateLimit.windowMs") } }
          : {}),
        maxFileBytes: positive(uploads.maxFileBytes, 10_000_000, "uploads.maxFileBytes"),
        maxDocuments: positive(uploads.maxDocuments, 10, "uploads.maxDocuments"),
        maxConcurrent: positive(uploads.maxConcurrent, 16, "uploads.maxConcurrent"),
        readTimeoutMs: positive(uploads.readTimeoutMs, 60_000, "uploads.readTimeoutMs"),
        accept: pdfjsFolder() === undefined ? EXTENSIONS.filter((extension) => extension !== ".pdf") : EXTENSIONS,
        ...(authorize ? { authorize } : {}),
      };
    }
  }

  /**
   * Turns uploads on or off while the server runs, overriding `uploads.enabled` in this process. With several
   * servers, make `uploads.enabled` a function that reads a shared setting instead.
   */
  setUploadsEnabled(enabled: boolean): void {
    if (!this.uploads) throw new AssistantConfigurationError("Set the `uploads` option of createKnowledge() to use document uploads.");
    this.#uploadsOverride = enabled;
  }

  async initialize(options: { readonly logger?: Logger | undefined; readonly signal?: AbortSignal | undefined } = {}): Promise<void> {
    const logger = options.logger ?? silentLogger;
    this.#logger = logger;
    await this.#prepare();
    const sources = this.#options.sources ?? [];
    // Without sources there is nothing to compare with: another process may own the predefined documents.
    if (sources.length === 0 || this.#options.syncOnInitialize === false) return;
    const { failed, ...counts } = await this.sync({ signal: options.signal });
    logger.info({ ...counts, failed: failed.length }, "predefined documents indexed");
    for (const failure of failed) logger.warn({ document: failure.name, reason: failure.reason }, "a predefined document could not be indexed");
  }

  async close(): Promise<void> {
    await this.#store.close?.();
    if (this.#uploadStore !== this.#store) await this.#uploadStore.close?.();
    await this.#files?.close?.();
  }

  #storeFor(namespace: KnowledgeNamespace): KnowledgeStore {
    return namespace.kind === "shared" ? this.#store : this.#uploadStore;
  }

  /** Checks the embedding model and prepares the store, once. */
  #prepare(): Promise<void> {
    this.#prepared ??= (async () => {
      this.#parser.check();
      const { dimensions } = await this.#embedder.info();
      await this.#store.initialize?.({ dimensions });
      if (this.#uploadStore !== this.#store) await this.#uploadStore.initialize?.({ dimensions });
      await this.#files?.initialize?.();
    })().catch((error: unknown) => {
      this.#prepared = undefined;
      throw error;
    });
    return this.#prepared;
  }

  /**
   * Brings the index in line with `sources`: indexes new and changed documents, skips unchanged ones and
   * removes those no longer listed. Nothing is removed when a source cannot be listed.
   */
  async sync(options: { readonly signal?: AbortSignal | undefined } = {}): Promise<SyncReport> {
    const { signal } = options;
    await this.#prepare();
    const lists = await Promise.all(
      (this.#options.sources ?? []).map(async (source) => {
        try {
          return await source.list();
        } catch (error) {
          throw new AssistantConfigurationError("A document source could not be read, so no documents were changed.", { cause: error });
        }
      }),
    );
    const documents = lists.flat();
    const keys = new Set<string>();
    for (const { key } of documents) {
      if (keys.has(key)) throw new AssistantConfigurationError(`The document "${key}" is listed by more than one source.`);
      keys.add(key);
    }
    const slot = (namespace: SharedNamespace, id: string): string => JSON.stringify([namespace.tenantId ?? null, id]);
    const existing = new Map((await this.#store.listShared()).map((entry) => [slot(entry.namespace, entry.document.id), entry]));
    const { model } = await this.#embedder.info();
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    const failed: { name: string; reason: string }[] = [];
    for (const source of documents) {
      throwIfAborted(signal);
      const namespace: SharedNamespace = { kind: "shared", ...(source.tenantId !== undefined ? { tenantId: source.tenantId } : {}) };
      const id = `doc_${createHash("sha256").update(source.key).digest("hex").slice(0, 32)}`;
      const previous = existing.get(slot(namespace, id));
      existing.delete(slot(namespace, id));
      try {
        const bytes = await source.read();
        const hash = this.#hash(source, bytes, model);
        if (previous?.document.hash === hash) {
          unchanged += 1;
          continue;
        }
        await this.#index(namespace, { id, name: source.name, bytes, hash, url: source.url, signal, wait: true });
        if (previous) updated += 1;
        else added += 1;
      } catch (error) {
        throwIfAborted(signal);
        // A failing store or embedding service affects every document, so it stops the run. Problems with
        // one file (unreadable, unsupported, crashes the parser) do not.
        if (isAssistantError(error) && !(error instanceof DocumentParserError) && error.code !== "VALIDATION_ERROR") throw error;
        failed.push({ name: source.name, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const { namespace, document } of existing.values()) await this.#store.deleteDocument(namespace, document.id);
    return { added, updated, unchanged, removed: existing.size, failed };
  }

  #hash(source: SourceDocument, bytes: Uint8Array, model: string): string {
    return createHash("sha256")
      .update(JSON.stringify([INDEX_VERSION, this.#passageChars, model, source.name, source.url ?? null]))
      .update(bytes)
      .digest("hex");
  }

  async #index(
    namespace: KnowledgeNamespace,
    input: { id: string; name: string; bytes: Uint8Array; hash?: string | undefined; url?: string | undefined; signal?: AbortSignal | undefined; wait?: boolean | undefined },
  ): Promise<StoredDocument> {
    const parsed = await this.#parser.parse(input.name, input.bytes, input.signal, { wait: input.wait });
    const chunks = chunkSections(parsed.sections, this.#passageChars);
    if (chunks.length === 0) throw new ValidationError("The document contains no text.");
    // Checked before embedding: thousands of tiny sections fit in a small file.
    const maxPassages = namespace.kind === "shared" ? this.#maxPassages : this.#maxUploadPassages;
    if (chunks.length > maxPassages) {
      const message = `The document has too many separate parts (${chunks.length}; the limit is ${maxPassages}).`;
      throw new ValidationError(message, { issues: [{ path: "file", message }] });
    }
    // The name and location give short passages the context they need to be found.
    const embeddings = await this.#embedder.embed(chunks.map((chunk) => [input.name, chunk.location, chunk.text].filter((part) => part !== undefined).join("\n")), input.signal);
    throwIfAborted(input.signal);
    const document: StoredDocument = {
      id: input.id,
      name: input.name,
      format: parsed.format,
      bytes: input.bytes.byteLength,
      createdAt: new Date().toISOString(),
      model: (await this.#embedder.info()).model,
      ...(input.hash !== undefined ? { hash: input.hash } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
    };
    await this.#storeFor(namespace).putDocument(
      namespace,
      document,
      chunks.map((chunk, ordinal) => ({ ...chunk, ordinal, embedding: embeddings[ordinal] ?? [] })),
    );
    return document;
  }

  #namespaces(scope: KnowledgeScope): { shared: SharedNamespace[]; conversation: ConversationNamespace[] } {
    return { shared: [{ kind: "shared" }, { kind: "shared", tenantId: scope.tenantId }], conversation: scope.conversation ? [scope.conversation] : [] };
  }

  async search(scope: KnowledgeScope, query: string, options: { readonly signal?: AbortSignal | undefined } = {}): Promise<readonly DocumentPassage[]> {
    await this.#prepare();
    const { model } = await this.#embedder.info();
    const embedding = (await this.#embedder.embed([query], options.signal))[0] ?? [];
    const { shared, conversation } = this.#namespaces(scope);
    const terms = exactTerms(query);
    const minScore = this.#options.search?.minScore ?? -Infinity;
    const find = async (store: KnowledgeStore, namespaces: readonly KnowledgeNamespace[], own: boolean): Promise<Found> => {
      if (namespaces.length === 0) return { similar: [], exact: [] };
      const base = { namespaces, embedding, model, limit: this.#topK };
      const [similar, exact] = await Promise.all([store.search(base), terms.length > 0 ? store.searchTerms?.({ ...base, terms }) : undefined]);
      const mark = (hit: SearchHit): Candidate => ({ hit, own, key: JSON.stringify([own, hit.document.id, hit.ordinal]) });
      return { similar: similar.filter((hit) => hit.score >= minScore).map(mark), exact: (exact ?? []).map(mark) };
    };
    const found = await Promise.all([find(this.#uploadStore, conversation, true), find(this.#store, shared, false)]);
    const ranked = fuse(found.flatMap((part) => part.similar), found.flatMap((part) => part.exact), terms);
    // At most half, so an attached file cannot hide the shared documents either.
    const reserved = new Set(ranked.filter((candidate) => candidate.own).slice(0, Math.min(RESERVED_FOR_UPLOADS, Math.floor(this.#topK / 2))));
    let open = this.#topK - reserved.size;
    return ranked.filter((candidate) => reserved.has(candidate) || open-- > 0).map(({ hit }) => ({ ...toPassage(hit.document, hit), score: hit.score }));
  }

  async read(scope: KnowledgeScope, documentId: string, options: { readonly from: number; readonly maxChars: number }): Promise<DocumentReadResult | null> {
    await this.#prepare();
    const { shared, conversation } = this.#namespaces(scope);
    for (const namespace of [...conversation, ...shared]) {
      const store = this.#storeFor(namespace);
      const document = await store.getDocument(namespace, documentId);
      if (!document) continue;
      // One more than a page, to know whether the document goes on.
      const found = await store.getPassages(namespace, documentId, { from: options.from, limit: READ_PAGE + 1 });
      let used = 0;
      const passages = found.slice(0, READ_PAGE).filter((passage, index) => {
        used += passage.text.length;
        return index === 0 || used <= options.maxChars;
      });
      const next = found[passages.length]?.ordinal;
      return { document: toRecord(document), passages: passages.map((passage) => toPassage(document, passage)), ...(next !== undefined ? { next } : {}) };
    }
    return null;
  }

  async addDocument(namespace: ConversationNamespace, upload: DocumentUpload): Promise<DocumentRecord> {
    await this.#prepare();
    const document = await this.#index(namespace, { id: createId("doc"), name: upload.name, bytes: upload.data, signal: upload.signal });
    if (this.#files) {
      try {
        await this.#files.put(namespace, { id: document.id, name: document.name, format: document.format, data: upload.data });
      } catch (error) {
        await this.#uploadStore.deleteDocument(namespace, document.id);
        throw isAssistantError(error) ? error : new KnowledgeRetrievalError("Storing the uploaded file failed.", { cause: error });
      }
      // The store may have dropped the document to make room while the file was being written.
      if (!(await this.#uploadStore.getDocument(namespace, document.id))) {
        await this.#deleteFiles(namespace, [document.id]);
        throw new OverloadedError("The document could not be kept. Try again shortly.");
      }
    }
    return toRecord(document);
  }

  async listDocuments(namespace: ConversationNamespace): Promise<readonly DocumentRecord[]> {
    await this.#prepare();
    return (await this.#uploadStore.listDocuments(namespace)).map(toRecord);
  }

  async deleteDocument(namespace: ConversationNamespace, documentId: string): Promise<boolean> {
    await this.#prepare();
    // The file first: if that fails, the document is still listed and the delete can be repeated.
    await this.#fileOperation(() => this.#files?.delete(namespace, documentId));
    return this.#uploadStore.deleteDocument(namespace, documentId);
  }

  async deleteConversation(namespace: ConversationNamespace): Promise<void> {
    await this.#prepare();
    await this.#fileOperation(() => this.#files?.deleteNamespace(namespace));
    await this.#uploadStore.deleteNamespace(namespace);
  }

  /** The uploaded file itself. Null when the document does not exist, or its file was not kept. */
  async getFile(namespace: ConversationNamespace, documentId: string): Promise<DocumentFile | null> {
    await this.#prepare();
    const document = await this.#uploadStore.getDocument(namespace, documentId);
    const data = document ? await this.#fileOperation(() => this.#files?.get(namespace, documentId)) : undefined;
    return document && data ? { document: toRecord(document), data } : null;
  }

  /** Deletes files of documents the store no longer has. By id, because the conversation may get new ones meanwhile. */
  async #deleteFiles(namespace: ConversationNamespace, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      try {
        await this.#files?.delete(namespace, id);
      } catch (error) {
        this.#logger.error({ documentId: id, reason: error instanceof Error ? error.message : String(error) }, "deleting the file of a dropped document failed");
      }
    }
  }

  async #fileOperation<T>(action: () => Promise<T> | undefined): Promise<T | undefined> {
    try {
      return await action();
    } catch (error) {
      // The cause can name paths or buckets, so it stays out of the message.
      throw isAssistantError(error) ? error : new KnowledgeRetrievalError("The file store failed.", { cause: error });
    }
  }
}

/**
 * Creates the documents an assistant can answer from.
 *
 * ```ts
 * const knowledge = createKnowledge({
 *   embedder: { provider: openai },
 *   sources: [directory("./docs")],
 *   uploads: { enabled: true },
 * });
 * createAssistant({ name: "Helper", provider, knowledge });
 * ```
 */
export function createKnowledge(options: KnowledgeOptions): Knowledge {
  return new Knowledge(options);
}
