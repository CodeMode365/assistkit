import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AssistantConfigurationError, isSafeId, OverloadedError } from "@assistkit/server";
import type { ConversationNamespace } from "@assistkit/server";

/** An uploaded file, as the user sent it. */
export interface StoredFile {
  /** The document's id. Unique, and safe to use in a path or object key. */
  readonly id: string;
  /** The user's file name. Do not use it in a path. */
  readonly name: string;
  readonly format: string;
  readonly data: Uint8Array;
}

/**
 * Keeps the original files of uploads, for example in S3. Every method is confined to the conversation it is
 * given: a file of another one must behave like one that does not exist.
 */
export interface FileStore {
  initialize?(): Promise<void>;
  close?(): Promise<void>;
  put(namespace: ConversationNamespace, file: StoredFile): Promise<void>;
  /** Null when there is no such file. */
  get(namespace: ConversationNamespace, id: string): Promise<Uint8Array | null>;
  /** Does nothing when there is no such file. */
  delete(namespace: ConversationNamespace, id: string): Promise<void>;
  /** Deletes every file of the conversation. */
  deleteNamespace(namespace: ConversationNamespace): Promise<void>;
}

export interface DiskFileStoreOptions {
  /** Folder for the files. Created when missing. Keep it outside anything your web server serves. */
  readonly folder: string;
  /**
   * Total size of the files, counted by this process. Above it, uploads are refused until files are deleted.
   * Default 10 GB.
   */
  readonly maxBytes?: number | undefined;
}

/** How often a full folder is measured again, in case another process deleted files. */
const RECOUNT_MS = 60_000;

const isMissing = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "ENOENT";

/** Size of a file, or of the files directly in a folder; 0 when it does not exist. Links are not followed. */
async function sizeOf(path: string): Promise<number> {
  try {
    const stats = await lstat(path);
    if (!stats.isDirectory()) return stats.size;
    let size = 0;
    for (const name of await readdir(path)) size += await sizeOf(join(path, name));
    return size;
  } catch (error) {
    if (isMissing(error)) return 0;
    throw error;
  }
}

/**
 * Keeps files in a folder on this server, readable only by its own user. Names on disk come from ids, never
 * from the user's file name. Files are not encrypted.
 */
export class DiskFileStore implements FileStore {
  readonly #root: string;
  readonly #maxBytes: number;
  #used = 0;
  #counted: { readonly at: number; readonly done: Promise<void> } | undefined;

  constructor(options: DiskFileStoreOptions) {
    if (options.folder.trim() === "") throw new AssistantConfigurationError("diskFileStore: `folder` is required.");
    this.#root = resolve(options.folder);
    this.#maxBytes = options.maxBytes ?? 10_000_000_000;
    if (!Number.isInteger(this.#maxBytes) || this.#maxBytes < 1) throw new AssistantConfigurationError("diskFileStore: `maxBytes` must be a positive integer.");
  }

  async initialize(): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
  }

  /** Measures the folder. Files being written are counted by `put` itself, so they may count twice until the next time. */
  #count(): Promise<void> {
    const count = async (): Promise<void> => {
      const reserved = this.#used;
      let size = 0;
      for (const folder of await readdir(this.#root)) size += await sizeOf(join(this.#root, folder));
      this.#used += size - reserved;
    };
    const done = count().catch((error: unknown) => {
      this.#counted = undefined;
      throw error;
    });
    this.#counted = { at: Date.now(), done };
    return done;
  }

  /** Counts the file before it is written, so that simultaneous uploads cannot exceed the limit together. */
  async #reserve(bytes: number): Promise<void> {
    await (this.#counted?.done ?? this.#count());
    if (this.#used + bytes > this.#maxBytes && Date.now() - (this.#counted?.at ?? 0) >= RECOUNT_MS) await this.#count();
    if (this.#used + bytes > this.#maxBytes) throw new OverloadedError("There is no room to keep more files. Try again later.");
    this.#used += bytes;
  }

  #release(bytes: number): void {
    // Before the first count, nothing has been added that could be taken away.
    if (this.#counted) this.#used = Math.max(0, this.#used - bytes);
  }

  /** Hashed, because user and tenant ids are free text. */
  #folder({ tenantId, userId, conversationId }: ConversationNamespace): string {
    return join(this.#root, createHash("sha256").update(JSON.stringify([tenantId, userId, conversationId])).digest("hex"));
  }

  #path(namespace: ConversationNamespace, id: string): string | undefined {
    return isSafeId(id) ? join(this.#folder(namespace), id) : undefined;
  }

  async put(namespace: ConversationNamespace, file: StoredFile): Promise<void> {
    const path = this.#path(namespace, file.id);
    if (path === undefined) throw new Error("Invalid file id.");
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    await this.#reserve(file.data.byteLength);
    // Renamed into place, so a crash leaves no half-written file under the final name.
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(this.#folder(namespace), { recursive: true, mode: 0o700 });
      await writeFile(temporary, file.data, { mode: 0o600, flag: "wx" });
      await rename(temporary, path);
    } catch (error) {
      this.#release(file.data.byteLength);
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async get(namespace: ConversationNamespace, id: string): Promise<Uint8Array | null> {
    const path = this.#path(namespace, id);
    if (path === undefined) return null;
    try {
      return await readFile(path);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async delete(namespace: ConversationNamespace, id: string): Promise<void> {
    const path = this.#path(namespace, id);
    if (path === undefined) return;
    const size = await sizeOf(path);
    await rm(path, { force: true });
    this.#release(size);
  }

  async deleteNamespace(namespace: ConversationNamespace): Promise<void> {
    const folder = this.#folder(namespace);
    const size = await sizeOf(folder);
    await rm(folder, { recursive: true, force: true });
    this.#release(size);
  }
}

/** Keeps uploaded files in a folder on this server. */
export function diskFileStore(options: DiskFileStoreOptions): DiskFileStore {
  return new DiskFileStore(options);
}
