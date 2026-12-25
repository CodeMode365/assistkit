import { parseHtml } from "./html.js";
import { parseOffice } from "./office.js";
import { parsePdf } from "./pdf.js";
import { parseCsv, parseJsonDocument, parseMarkdown, parsePlainText } from "./text.js";
import { cut, ParseError, TextBudget, type ParsedDocument, type ParseLimits, type Section } from "./types.js";

export { ParseError } from "./types.js";
export type { DocumentFormat, ParsedDocument, ParseLimits, Section, TableSection, TextSection } from "./types.js";

type TextFormat = "text" | "markdown" | "html" | "csv" | "json";

const TEXT_EXTENSIONS: Readonly<Record<string, TextFormat>> = {
  ".txt": "text",
  ".text": "text",
  ".log": "text",
  ".md": "markdown",
  ".markdown": "markdown",
  ".html": "html",
  ".htm": "html",
  ".csv": "csv",
  ".tsv": "csv",
  ".json": "json",
};

export const EXTENSIONS: readonly string[] = [".pdf", ".docx", ".xlsx", ".pptx", ...Object.keys(TEXT_EXTENSIONS)];

/** The name selects a text format, for example "notes.md". */
export function isTextName(name: string): boolean {
  return TEXT_EXTENSIONS[extensionOf(name)] !== undefined;
}

function extensionOf(name: string): string {
  return /\.[^./\\]+$/.exec(name.toLowerCase())?.[0] ?? "";
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte);
}

function isPdf(bytes: Uint8Array): boolean {
  // The specification allows other bytes before the header.
  return Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1_024)).includes("%PDF-");
}

/** Binary formats are recognised by content, never by name; text formats differ only by name. */
async function parseByType(name: string, bytes: Uint8Array, limits: ParseLimits): Promise<ParsedDocument> {
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return parseOffice(bytes, limits);
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new ParseError("This Office file is protected with a password or uses the old .doc, .xls or .ppt format. Save it as .docx, .xlsx or .pptx without a password.");
  }
  const format = TEXT_EXTENSIONS[extensionOf(name)];
  // A text file may mention "%PDF-", so a text extension wins unless the file starts with it.
  if (isPdf(bytes) && (format === undefined || startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]))) return parsePdf(bytes, limits);
  if (format === undefined) throw new ParseError(`This file type is not supported. Supported types: ${EXTENSIONS.join(", ")}.`);
  const utf16 = startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff]);
  if (!utf16 && bytes.subarray(0, 8_192).includes(0)) throw new ParseError("The file is not a text file.");
  // Markup may outweigh the text, but not by this much; stops huge files before they are parsed.
  if (bytes.byteLength > limits.maxTextChars * 20) throw new ParseError("The file is too large.");
  switch (format) {
    case "text":
      return parsePlainText(bytes);
    case "markdown":
      return parseMarkdown(bytes);
    case "html":
      return parseHtml(bytes);
    case "csv":
      return parseCsv(bytes, limits);
    case "json":
      return parseJsonDocument(bytes, limits);
  }
}

/** Removes NUL characters and broken surrogate pairs, which databases and JSON APIs reject. */
function clean(text: string): string {
  return Buffer.from(text.replaceAll("\u0000", ""), "utf8").toString("utf8");
}

/** Extracts the text of a document. Throws ParseError when the file cannot be used. */
export async function parseDocument(name: string, bytes: Uint8Array, limits: ParseLimits): Promise<ParsedDocument> {
  if (bytes.byteLength === 0) throw new ParseError("The file is empty.");
  return finishDocument(await parseByType(name, bytes, limits), limits);
}

/** Cleans the extracted text, drops empty sections and applies the text limit. */
export function finishDocument(parsed: ParsedDocument, limits: ParseLimits): ParsedDocument {
  const budget = new TextBudget(limits.maxTextChars);
  const sections: Section[] = [];
  // Sheet names and headings are repeated in every passage, so their length is capped.
  for (const section of parsed.sections) {
    if (section.kind === "table") {
      // Counted first, because cleaning copies the text.
      for (const row of section.rows) budget.add(row.text);
      const rows = section.rows.map((row) => ({ number: row.number, text: clean(row.text) })).filter((row) => row.text.trim() !== "");
      if (rows.length > 0) sections.push({ kind: "table", ...(section.sheet !== undefined ? { sheet: cut(clean(section.sheet), 100) } : {}), rows });
    } else {
      budget.add(section.text);
      const text = clean(section.text);
      if (text.trim() !== "") sections.push({ kind: "text", ...(section.location !== undefined ? { location: cut(clean(section.location), 200) } : {}), text });
    }
  }
  if (sections.length === 0) throw new ParseError("The document contains no text.");
  return { format: parsed.format, sections };
}
