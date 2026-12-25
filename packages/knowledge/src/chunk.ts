import type { Section } from "./parse/index.js";

export interface Chunk {
  readonly text: string;
  readonly location?: string | undefined;
}

/** Part of the content hash of predefined documents: raise it when parsing or chunking changes, so they are indexed again. */
export const INDEX_VERSION = 1;

/** Cuts text that has no better boundary, without splitting a surrogate pair. */
function hardSplit(text: string, max: number): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + max, text.length);
    if (end < text.length) {
      // Searched only within this part: over the whole text it takes quadratic time when there are no spaces.
      const space = text.slice(start, end + 1).lastIndexOf(" ");
      if (space > max / 2) end = start + space;
      else if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1)) && end - 1 > start) end -= 1;
    }
    parts.push(text.slice(start, end).trim());
    start = end;
  }
  return parts;
}

/** Splits at the coarsest boundary that fits: paragraphs, then lines, then sentences, then words. */
function pieces(text: string, max: number, separators: readonly RegExp[] = [/\n\s*\n/, /\n/, /(?<=[.!?。！？])\s+/]): string[] {
  if (text.length <= max) return [text];
  const [separator, ...rest] = separators;
  if (!separator) return hardSplit(text, max);
  return text.split(separator).flatMap((part) => pieces(part, max, rest));
}

function pack(parts: readonly string[], max: number, joiner: string): string[] {
  const packed: string[] = [];
  let current = "";
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    if (current !== "" && current.length + joiner.length + trimmed.length > max) {
      packed.push(current);
      current = "";
    }
    current = current === "" ? trimmed : `${current}${joiner}${trimmed}`;
  }
  if (current !== "") packed.push(current);
  return packed;
}

function rowsLocation(sheet: string | undefined, first: number, last: number): string {
  const rows = first === last ? `row ${first}` : `rows ${first}–${last}`;
  return sheet !== undefined ? `Sheet "${sheet}", ${rows}` : `R${rows.slice(1)}`;
}

/** Splits a document into passages of at most `max` characters that never cross a page, heading or sheet. */
export function chunkSections(sections: readonly Section[], max: number): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of sections) {
    if (section.kind === "text") {
      for (const text of pack(pieces(section.text, max), max, "\n\n")) chunks.push({ text, ...(section.location !== undefined ? { location: section.location } : {}) });
      continue;
    }
    let lines: string[] = [];
    let size = 0;
    let first = 0;
    let last = 0;
    const flush = (): void => {
      if (lines.length > 0) chunks.push({ text: lines.join("\n"), location: rowsLocation(section.sheet, first, last) });
      lines = [];
      size = 0;
    };
    for (const row of section.rows) {
      for (const part of pieces(row.text, max)) {
        if (lines.length > 0 && size + part.length + 1 > max) flush();
        if (lines.length === 0) first = row.number;
        lines.push(part);
        size += part.length + 1;
        last = row.number;
      }
    }
    flush();
  }
  return chunks;
}
