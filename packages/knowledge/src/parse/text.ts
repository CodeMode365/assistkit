import { ParseError, TextBudget, type ParsedDocument, type ParseLimits, type Section, type TextSection } from "./types.js";

/** Decodes by byte order mark, then as UTF-8, then as Windows-1252, which older exports use. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function parsePlainText(bytes: Uint8Array): ParsedDocument {
  return { format: "text", sections: [{ kind: "text", text: decodeText(bytes) }] };
}

const HEADING = /^ {0,3}#{1,6}\s+(\S.*)$/;

/** The text of a heading line. Closing marks are cut in a loop, because a pattern for them backtracks on long runs of spaces. */
function headingOf(line: string): string | undefined {
  const text = HEADING.exec(line)?.[1]?.trimEnd();
  if (text === undefined) return undefined;
  let end = text.length;
  while (end > 0 && text.charAt(end - 1) === "#") end -= 1;
  // Marks attached to a word belong to it, as in "C#".
  if (end > 0 && !/\s/.test(text.charAt(end - 1))) return text;
  return text.slice(0, end).trimEnd() || undefined;
}

/** Opening or closing fence, matched without backtracking over a long run of marks. A backtick fence cannot have another backtick on its line: that is inline code. */
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,}(?!~))([\s\S]*)$/;

/** Splits at headings, ignoring lines inside fenced code. */
export function parseMarkdown(bytes: Uint8Array): ParsedDocument {
  const sections: TextSection[] = [];
  let heading: string | undefined;
  let lines: string[] = [];
  let fence: string | undefined;
  const flush = (): void => {
    const text = lines.join("\n").trim();
    if (text !== "") sections.push({ kind: "text", ...(heading !== undefined ? { location: heading } : {}), text });
    lines = [];
  };
  for (const line of decodeText(bytes).split(/\r?\n/)) {
    const [, marker, info = ""] = FENCE.exec(line) ?? [];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      // Text after the marks is only allowed when opening.
      else if (marker.startsWith(fence) && info.trim() === "") fence = undefined;
    }
    const title = fence === undefined && marker === undefined ? headingOf(line) : undefined;
    if (title !== undefined) {
      flush();
      heading = title;
    }
    lines.push(line);
  }
  flush();
  return { format: "markdown", sections };
}

/** RFC 4180 fields: quotes may contain delimiters, line breaks and doubled quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quoted) {
      if (char !== '"') field += char;
      else if (text.charAt(index + 1) === '"') {
        field += '"';
        index += 1;
      } else quoted = false;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text.charAt(index + 1) === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function delimiterOf(text: string): string {
  const line = (text.split(/\r?\n/, 1)[0] ?? "").replace(/"[^"]*"/g, "");
  let best = ",";
  let most = 0;
  for (const candidate of [",", ";", "\t"]) {
    const count = line.split(candidate).length - 1;
    if (count > most) {
      best = candidate;
      most = count;
    }
  }
  return best;
}

export interface TableRow {
  readonly number: number;
  readonly cells: readonly string[];
}

const tidy = (value: string): string => value.replace(/\s+/g, " ").trim();

/**
 * Writes each row as "Column: value | Column: value". The first row with at least two filled cells is the
 * header; rows above it (titles, notes) stay plain text.
 */
export function describeRows(rows: readonly TableRow[], budget: TextBudget): { number: number; text: string }[] {
  const filled = rows.map((row) => ({ number: row.number, cells: row.cells.map(tidy) })).filter((row) => row.cells.some((cell) => cell !== ""));
  const headerAt = filled.findIndex((row) => row.cells.filter((cell) => cell !== "").length >= 2);
  const header = headerAt >= 0 && headerAt < filled.length - 1 ? filled[headerAt] : undefined;
  return filled.flatMap((row, index) => {
    if (row === header) return [];
    const named = header !== undefined && index > headerAt;
    const text = row.cells
      .map((cell, column) => {
        const name = named ? (header.cells[column] ?? "") : "";
        return cell === "" ? "" : name === "" ? cell : `${name}: ${cell}`;
      })
      .filter((cell) => cell !== "")
      .join(" | ");
    budget.add(text);
    return [{ number: row.number, text }];
  });
}

export function parseCsv(bytes: Uint8Array, limits: ParseLimits): ParsedDocument {
  const text = decodeText(bytes);
  const rows = parseDelimited(text, delimiterOf(text)).map((cells, index) => ({ number: index + 1, cells }));
  return { format: "csv", sections: [{ kind: "table", rows: describeRows(rows, new TextBudget(limits.maxTextChars)) }] };
}

/** ES2025 parts of `JSON` that TypeScript's library does not declare yet. Present in every supported Node.js version. */
const exactJson = JSON as unknown as {
  parse(text: string, reviver: (key: string, value: unknown, context: { readonly source?: string }) => unknown): unknown;
  rawJSON(text: string): unknown;
  isRawJSON(value: unknown): boolean;
};

/** Keeps numbers as written: as doubles, long ids would change digits and "1.50" would lose its zero. */
function parseExactly(text: string): unknown {
  return exactJson.parse(text, (_key, value, { source }) => (typeof value === "number" && source !== undefined && String(value) !== source ? exactJson.rawJSON(source) : value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !exactJson.isRawJSON(value);
}

const MAX_JSON_DEPTH = 200;

/** Deepest nesting, and roughly how much longer the text gets when each item is on its own indented line. */
function measureJson(text: string): { depth: number; indentation: number } {
  let depth = 0;
  let deepest = 0;
  let indentation = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "[" || char === "{") {
      depth += 1;
      if (depth > deepest) deepest = depth;
      indentation += 2 * depth;
    } else if (char === "]" || char === "}") {
      depth -= 1;
      indentation += 2 * depth;
    } else if (char === ",") indentation += 2 * depth;
  }
  return { depth: deepest, indentation };
}

export function parseJsonDocument(bytes: Uint8Array, limits: ParseLimits): ParsedDocument {
  const source = decodeText(bytes);
  // A small file of deeply nested lists would otherwise turn into gigabytes of indentation.
  const { depth, indentation } = measureJson(source);
  if (depth > MAX_JSON_DEPTH) throw new ParseError("The JSON file is nested too deeply.");
  let value: unknown;
  try {
    value = parseExactly(source);
  } catch {
    throw new ParseError("The file is not valid JSON.");
  }
  // A list of records is searched record by record; anything else as formatted text.
  const section: Section =
    Array.isArray(value) && value.length > 0 && value.every(isRecord)
      ? {
          kind: "table",
          rows: value.map((record, index) => ({
            number: index + 1,
            text: Object.entries(record)
              .map(([key, item]) => `${key}: ${typeof item === "string" ? tidy(item) : JSON.stringify(item)}`)
              .join(" | "),
          })),
        }
      : { kind: "text", text: source.length + indentation > limits.maxTextChars ? JSON.stringify(value) : JSON.stringify(value, null, 2) };
  return { format: "json", sections: [section] };
}
