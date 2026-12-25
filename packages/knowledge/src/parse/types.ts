/** Text with one location, e.g. a page, a slide or the part under a heading. */
export interface TextSection {
  readonly kind: "text";
  readonly location?: string | undefined;
  readonly text: string;
}

/** Rows of a sheet or CSV file. Each row's text already names its columns, so it makes sense on its own. */
export interface TableSection {
  readonly kind: "table";
  /** Sheet name; undefined for CSV and JSON. */
  readonly sheet?: string | undefined;
  readonly rows: readonly { readonly number: number; readonly text: string }[];
}

export type Section = TextSection | TableSection;

export type DocumentFormat = "text" | "markdown" | "html" | "csv" | "json" | "pdf" | "docx" | "xlsx" | "pptx";

export interface ParsedDocument {
  readonly format: DocumentFormat;
  readonly sections: readonly Section[];
}

export interface ParseLimits {
  /** Pages of a PDF. */
  readonly maxPages: number;
  /** Characters of extracted text. */
  readonly maxTextChars: number;
  /** Uncompressed size of an Office file. */
  readonly maxUnzippedBytes: number;
}

/** A problem with the file itself. The message is written for the person who supplied the file. */
export class ParseError extends Error {
  override readonly name = "ParseError";
  /** `scan`: the file has pages but no text, so text recognition could read it. */
  constructor(
    message: string,
    readonly reason?: "scan",
  ) {
    super(message);
  }
}

/** Cuts text without leaving half of a surrogate pair, which databases refuse. */
export function cut(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

const MAX_ATTRIBUTES = 1_000;

/** Limits what markup can make the parser hold: V8 ends the process when one object gets millions of keys. */
export class MarkupGuard {
  #attributes = 0;
  #depth = 0;
  constructor(readonly maxDepth: number) {}
  open(): void {
    this.#attributes = 0;
    this.#depth += 1;
    if (this.#depth > this.maxDepth) throw new ParseError("The file is nested too deeply.");
  }
  attribute(): void {
    this.#attributes += 1;
    if (this.#attributes > MAX_ATTRIBUTES) throw new ParseError("The file is damaged or too complex to read.");
  }
  close(): void {
    this.#depth -= 1;
  }
}

/** Counts extracted text, so a small file that expands to a huge one is stopped early. */
export class TextBudget {
  #used = 0;
  constructor(readonly max: number) {}
  add(text: string): void {
    this.#used += text.length;
    if (this.#used > this.max) throw new ParseError(`The document contains too much text (the limit is ${this.max.toLocaleString("en-US")} characters).`);
  }
}
