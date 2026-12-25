import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AssistantConfigurationError } from "@assistkit/server";
import { EXTENSIONS, isTextName } from "./parse/index.js";

/** One predefined document. `read` is called only while synchronising. */
export interface SourceDocument {
  /** Stable identity across runs and machines, unique among all sources. */
  readonly key: string;
  /** File name with extension, shown in citations. */
  readonly name: string;
  readonly url?: string | undefined;
  /** Only this tenant sees the document. Default: every tenant. */
  readonly tenantId?: string | undefined;
  read(): Promise<Uint8Array>;
}

/** Where predefined documents come from. Implement it to load them from elsewhere, for example S3. */
export interface DocumentSource {
  /** Must throw, not return an empty list, when the source is unavailable: documents that are not listed are removed. */
  list(): Promise<readonly SourceDocument[]>;
}

interface CommonOptions {
  /**
   * Identifies the source in the index. Default: its path, relative to the working directory when it lies
   * inside. Set it when that path can change between machines or deployments: documents with a new identity
   * are indexed, and paid for, again.
   */
  readonly id?: string | undefined;
  /** Only this tenant sees the documents. Default: every tenant. */
  readonly tenantId?: string | undefined;
  /** Largest file. Default 50 MB. */
  readonly maxFileBytes?: number | undefined;
}

export interface FileSourceOptions extends CommonOptions {
  /** Shown in citations instead of the file name. Keep the extension. */
  readonly name?: string | undefined;
  /** Link to the document, shown with citations: http(s) or root-relative. */
  readonly url?: string | undefined;
}

export interface DirectorySourceOptions extends CommonOptions {
  /** Extensions to include, for example `[".md"]`. Default: every supported type. */
  readonly extensions?: readonly string[] | undefined;
  /** Include subdirectories. Default true. */
  readonly recursive?: boolean | undefined;
  /** Link for a file, given its path relative to the directory with `/` separators. */
  readonly url?: ((path: string) => string | undefined) | undefined;
}

export interface TextSourceOptions {
  /** Shown in citations. An extension such as ".md" selects the format; without a known one, ".txt" is added. */
  readonly name: string;
  readonly content: string;
  readonly url?: string | undefined;
  readonly tenantId?: string | undefined;
}

const DEFAULT_MAX_BYTES = 50_000_000;

function checkUrl(url: string | undefined): string | undefined {
  if (url !== undefined && !/^(https?:\/\/|\/(?![/\\]))/i.test(url)) throw new AssistantConfigurationError(`Document url "${url}" must be an http(s) URL or a root-relative path.`);
  return url;
}

async function readLimited(path: string, maxBytes: number): Promise<Uint8Array> {
  const handle = await open(path, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a regular file.");
    if (info.size > maxBytes) throw new Error(`The file is larger than ${maxBytes} bytes.`);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** "./docs", "docs" and "/app/docs" (started in /app) are the same source. */
function sourceId(path: string, id: string | undefined): string {
  if (id !== undefined) {
    if (id === "") throw new AssistantConfigurationError("A document source `id` must not be empty.");
    return id;
  }
  const full = resolve(path);
  const local = relative(process.cwd(), full);
  const inside = local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
  return (inside ? local : full).split(sep).join("/");
}

/** Accepts "md" and ".md". Anything unsupported would match no file, and unlisted documents are removed. */
function extensionSet(extensions: readonly string[]): ReadonlySet<string> {
  const set = new Set(extensions.map((extension) => `.${extension.trim().toLowerCase().replace(/^\./, "")}`));
  for (const extension of set) {
    if (!EXTENSIONS.includes(extension)) throw new AssistantConfigurationError(`directory(): the extension "${extension}" is not supported. Supported: ${EXTENSIONS.join(", ")}.`);
  }
  if (set.size === 0) throw new AssistantConfigurationError("directory(): `extensions` must not be empty.");
  return set;
}

/** One file. */
export function file(path: string, options: FileSourceOptions = {}): DocumentSource {
  const url = checkUrl(options.url);
  const key = `file:${sourceId(path, options.id)}`;
  return {
    list: async () => {
      await stat(path);
      return [{ key, name: options.name ?? basename(path), url, tenantId: options.tenantId, read: () => readLimited(path, options.maxFileBytes ?? DEFAULT_MAX_BYTES) }];
    },
  };
}

/**
 * Every supported file in a directory. Hidden files are skipped, and so are symbolic links that lead
 * outside the directory.
 */
export function directory(path: string, options: DirectorySourceOptions = {}): DocumentSource {
  const extensions = extensionSet(options.extensions ?? EXTENSIONS);
  const id = sourceId(path, options.id);
  return {
    list: async () => {
      const root = await realpath(path);
      const entries = await readdir(root, { recursive: options.recursive !== false, withFileTypes: true });
      const documents: SourceDocument[] = [];
      for (const entry of entries) {
        const full = join(entry.parentPath, entry.name);
        const local = relative(root, full).split(sep).join("/");
        if (local.split("/").some((part) => part.startsWith(".")) || !extensions.has(extname(entry.name).toLowerCase())) continue;
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        /** Resolved again for each read, because a link can change after listing. */
        const inside = async (): Promise<string | undefined> => {
          const real = await realpath(full);
          return real.startsWith(root.endsWith(sep) ? root : root + sep) ? real : undefined;
        };
        if (entry.isSymbolicLink() && (await inside().catch(() => undefined)) === undefined) continue;
        documents.push({
          key: `directory:${id}:${local}`,
          name: entry.name,
          url: checkUrl(options.url?.(local)),
          tenantId: options.tenantId,
          read: async () => {
            const real = await inside();
            if (real === undefined) throw new Error("The file is outside the directory.");
            return readLimited(real, options.maxFileBytes ?? DEFAULT_MAX_BYTES);
          },
        });
      }
      return documents.sort((a, b) => a.key.localeCompare(b.key));
    },
  };
}

/** Text from your own code, for example rows of a database. */
export function text(options: TextSourceOptions): DocumentSource {
  const url = checkUrl(options.url);
  // "Release 2.0" has no extension, whatever follows its last dot.
  const name = isTextName(options.name) ? options.name : `${options.name}.txt`;
  return {
    list: () => Promise.resolve([{ key: `text:${options.name}`, name, url, tenantId: options.tenantId, read: () => Promise.resolve(new TextEncoder().encode(options.content)) }]),
  };
}
