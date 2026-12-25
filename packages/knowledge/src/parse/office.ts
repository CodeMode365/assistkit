import { unzipSync } from "fflate";
import { Parser } from "htmlparser2";
import { decodeText, describeRows, type TableRow } from "./text.js";
import { MarkupGuard, ParseError, TextBudget, type ParsedDocument, type ParseLimits, type Section, type TextSection } from "./types.js";

type Files = Readonly<Record<string, Uint8Array>>;
type Attributes = Readonly<Record<string, string>>;

const MAX_ENTRIES = 10_000;
/** Only the XML parts are read; images, fonts and embedded files stay compressed. */
const WANTED = /^(?:word|xl|ppt)\/.+\.(?:xml|rels)$/;

/**
 * Unpacks the XML parts. fflate inflates a compressed entry into a buffer of its declared size and cannot
 * write past it, and copies a stored entry by its stored size. Capping the larger of both caps memory even
 * when a file lies about them, or points many entries at the same data.
 */
function unzip(bytes: Uint8Array, limits: ParseLimits): Files {
  let entries = 0;
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter: (file) => {
        entries += 1;
        if (entries > MAX_ENTRIES) throw new ParseError("The file contains too many parts.");
        if (!WANTED.test(file.name)) return false;
        total += Math.max(file.size, file.originalSize);
        if (total > limits.maxUnzippedBytes) throw new ParseError("The file is too large once unpacked.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ParseError) throw error;
    throw new ParseError("The file is damaged and could not be opened.");
  }
}

interface XmlHandlers {
  open?(name: string, attributes: Attributes): void;
  text?(value: string): void;
  close?(name: string): void;
}

/** Element and attribute names are reported without their namespace prefix, which producers choose freely. */
const local = (name: string): string => name.slice(name.indexOf(":") + 1);

/** The parser knows only the predefined XML entities, so a DTD cannot define expanding or external ones. */
function readXml(bytes: Uint8Array | undefined, handlers: XmlHandlers): void {
  if (!bytes) return;
  const guard = new MarkupGuard(1_000);
  const parser = new Parser(
    {
      onopentagname: () => guard.open(),
      onattribute: () => guard.attribute(),
      onopentag(name, attributes) {
        const plain: Record<string, string> = {};
        // `r:id` and `id` can appear on one element, so the prefixed form is kept as well.
        for (const [key, value] of Object.entries(attributes)) {
          plain[key] = value;
          if (key.includes(":")) plain[local(key)] ??= value;
        }
        handlers.open?.(local(name), plain);
      },
      ontext: (value) => handlers.text?.(value),
      onclosetag(name) {
        guard.close();
        handlers.close?.(local(name));
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  parser.end(decodeText(bytes));
}

/** Relationship id to the part it points at, resolved against `folder`. */
function relationships(files: Files, part: string): Map<string, string> {
  const slash = part.lastIndexOf("/");
  const folder = part.slice(0, slash);
  const targets = new Map<string, string>();
  readXml(files[`${folder}/_rels/${part.slice(slash + 1)}.rels`], {
    open(name, attributes) {
      const { Id: id, Target: target, TargetMode: mode } = attributes;
      if (name !== "Relationship" || id === undefined || target === undefined || mode === "External") return;
      const segments = target.startsWith("/") ? [] : folder.split("/");
      for (const segment of target.split("/")) {
        if (segment === "..") segments.pop();
        else if (segment !== "" && segment !== ".") segments.push(segment);
      }
      targets.set(id, segments.join("/"));
    },
  });
  return targets;
}

/** The `r:id` attribute under whatever prefix the file uses. */
function relationshipId(attributes: Attributes): string | undefined {
  return Object.entries(attributes).find(([key]) => key.includes(":") && local(key) === "id")?.[1];
}

const isOff = (value: string | undefined): boolean => value === "0" || value === "false" || value === "off";

/* ------------------------------------------------------------------ Word */

/** Paragraph styles that are headings: by outline level, or by the built-in style name. */
function headingStyles(files: Files): Set<string> {
  const styles = new Set<string>();
  let current: string | undefined;
  readXml(files["word/styles.xml"], {
    open(name, attributes) {
      if (name === "style") current = attributes["styleId"];
      if (current === undefined) return;
      if (name === "outlineLvl" && Number(attributes["val"]) < 9) styles.add(current);
      if (name === "name" && /^(?:heading \d|title)$/i.test(attributes["val"] ?? "")) styles.add(current);
    },
    close(name) {
      if (name === "style") current = undefined;
    },
  });
  return styles;
}

function readWordPart(bytes: Uint8Array | undefined, headings: ReadonlySet<string>, budget: TextBudget): TextSection[] {
  const sections: TextSection[] = [];
  let heading: string | undefined;
  let body = "";
  let paragraph = "";
  let isHeading = false;
  let inText = false;
  let inRun = false;
  let hidden = false;
  let cells = 0;
  let fallback = 0;
  const flush = (): void => {
    if (body.trim() !== "") sections.push({ kind: "text", ...(heading !== undefined ? { location: heading } : {}), text: body.trim() });
    body = "";
  };
  readXml(bytes, {
    open(name, attributes) {
      // mc:Fallback repeats the content of mc:Choice for older versions of Word.
      if (name === "Fallback") fallback += 1;
      if (fallback > 0) return;
      if (name === "p") isHeading = false;
      else if (name === "pStyle") isHeading = headings.has(attributes["val"] ?? "");
      else if (name === "r") {
        inRun = true;
        hidden = false;
      } else if (name === "vanish" && inRun) hidden = !isOff(attributes["val"]);
      else if (name === "t") inText = true;
      else if (name === "tab" && inRun) paragraph += " ";
      else if (name === "br" || name === "cr") paragraph += "\n";
      else if (name === "noBreakHyphen" && !hidden) paragraph += "-";
      else if (name === "tc") cells += 1;
    },
    text(value) {
      if (!inText || hidden || fallback > 0) return;
      budget.add(value);
      paragraph += value;
    },
    close(name) {
      if (name === "Fallback") {
        fallback -= 1;
        return;
      }
      if (fallback > 0) return;
      if (name === "t") inText = false;
      else if (name === "r") inRun = false;
      else if (name === "p") {
        const text = paragraph.trim();
        paragraph = "";
        if (text === "") return;
        if (isHeading && cells === 0) {
          flush();
          heading = text.replace(/\s+/g, " ");
        }
        body += cells > 0 ? `${text} ` : `${text}\n\n`;
      } else if (name === "tc") {
        cells -= 1;
        body += "| ";
      } else if (name === "tr") body += "\n";
      else if (name === "tbl") body += "\n";
    },
  });
  flush();
  return sections;
}

function parseWord(files: Files, limits: ParseLimits): ParsedDocument {
  const budget = new TextBudget(limits.maxTextChars);
  const sections = readWordPart(files["word/document.xml"], headingStyles(files), budget);
  for (const [part, location] of [["word/footnotes.xml", "Footnotes"], ["word/endnotes.xml", "Endnotes"]] as const) {
    for (const section of readWordPart(files[part], new Set(), budget)) sections.push({ ...section, location });
  }
  return { format: "docx", sections };
}

/* ------------------------------------------------------------------ Excel */

type CellStyle = "date" | "time" | "datetime" | "percent" | "plain";

function styleOf(id: number, code: string | undefined): CellStyle {
  if (code === undefined) {
    if (id === 9 || id === 10) return "percent";
    if (id === 22) return "datetime";
    if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return "time";
    if ((id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)) return "date";
    return "plain";
  }
  // Drop quoted text, escaped characters and [conditions]; keep elapsed-time codes such as [h].
  const format = (code.split(";")[0] ?? "").replace(/"[^"]*"|\\.|_.|\*./g, "").replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, "");
  if (format.includes("%")) return "percent";
  const date = /[yd]/i.test(format);
  const time = /[hs]/i.test(format);
  if (/general/i.test(format)) return "plain";
  if (date && time) return "datetime";
  if (date || (/m/i.test(format) && !time)) return "date";
  return time ? "time" : "plain";
}

function cellStyles(files: Files): CellStyle[] {
  const codes = new Map<number, string>();
  const styles: CellStyle[] = [];
  let inCellFormats = false;
  readXml(files["xl/styles.xml"], {
    open(name, attributes) {
      if (name === "numFmt") codes.set(Number(attributes["numFmtId"]), (attributes["formatCode"] ?? "").slice(0, 255));
      else if (name === "cellXfs") inCellFormats = true;
      else if (name === "xf" && inCellFormats) {
        const id = Number(attributes["numFmtId"] ?? 0);
        styles.push(styleOf(id, codes.get(id)));
      }
    },
    close(name) {
      if (name === "cellXfs") inCellFormats = false;
    },
  });
  return styles;
}

function sharedStrings(files: Files): string[] {
  const strings: string[] = [];
  let current = "";
  let inText = false;
  let phonetic = false;
  readXml(files["xl/sharedStrings.xml"], {
    open(name) {
      if (name === "si") current = "";
      else if (name === "t") inText = true;
      else if (name === "rPh") phonetic = true;
    },
    text(value) {
      if (inText && !phonetic) current += value;
    },
    close(name) {
      if (name === "si") strings.push(current);
      else if (name === "t") inText = false;
      else if (name === "rPh") phonetic = false;
    },
  });
  return strings;
}

function formatNumber(raw: string, style: CellStyle, date1904: boolean): string {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(value)) return raw;
  if (style === "percent") return `${Number((value * 100).toPrecision(12))}%`;
  // Stored values carry binary noise such as 0.30000000000000004.
  if (style === "plain") return String(Number(value.toPrecision(15)));
  // Excel counts a 29 February 1900 that never existed, so serials below 60 are one day off.
  const days = date1904 ? value + 1462 : value < 60 ? value + 1 : value;
  const date = new Date(Math.round((days - 25_569) * 86_400) * 1_000);
  if (Number.isNaN(date.getTime())) return raw;
  const iso = date.toISOString();
  const time = iso.slice(11, 19).replace(/:00$/, "");
  if (style === "time") {
    if (value < 1) return time;
    // Rounded before it is split, or 25 hours stored as 24.999… would read "24:00".
    const seconds = Math.round(value * 86_400);
    const pad = (part: number): string => String(part).padStart(2, "0");
    return `${Math.floor(seconds / 3_600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`.replace(/:00$/, "");
  }
  return style === "date" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/** Zero-based column of a cell reference such as "AB12". Excel ends at column XFD (16,384). */
function columnOf(reference: string | undefined): number | undefined {
  const letters = /^[A-Z]{1,3}/.exec(reference ?? "")?.[0];
  if (letters === undefined) return undefined;
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  return column <= 16_384 ? column - 1 : undefined;
}

function readSheet(bytes: Uint8Array | undefined, strings: readonly string[], styles: readonly CellStyle[], date1904: boolean, budget: TextBudget): TableRow[] {
  const rows: TableRow[] = [];
  let number = 0;
  let cells = new Map<number, string>();
  let column = -1;
  let type = "n";
  let style: CellStyle = "plain";
  let value = "";
  let reading = false;
  const cellText = (): string => {
    // An empty value is an empty cell, not shared string 0 or FALSE.
    if (value.trim() === "") return "";
    if (type === "s") return strings[Number(value)] ?? "";
    if (type === "b") return value === "1" ? "TRUE" : "FALSE";
    return type === "n" ? formatNumber(value, style, date1904) : value;
  };
  readXml(bytes, {
    open(name, attributes) {
      if (name === "row") {
        const given = Number(attributes["r"]);
        number = Number.isInteger(given) && given > 0 ? given : number + 1;
        cells = new Map();
        column = -1;
      } else if (name === "c") {
        column = columnOf(attributes["r"]) ?? column + 1;
        type = attributes["t"] ?? "n";
        style = styles[Number(attributes["s"] ?? 0)] ?? "plain";
        value = "";
      } else if (name === "v" || name === "t") reading = true;
    },
    text(text) {
      if (reading) value += text;
    },
    close(name) {
      if (name === "v" || name === "t") reading = false;
      else if (name === "c") {
        const text = cellText();
        // One shared string can fill a million cells, so the text is counted where it is used.
        budget.add(text);
        if (text !== "") cells.set(column, text);
      } else if (name === "row" && cells.size > 0) {
        const width = Math.max(...cells.keys()) + 1;
        rows.push({ number, cells: Array.from({ length: width }, (_unused, index) => cells.get(index) ?? "") });
      }
    },
  });
  return rows;
}

function parseExcel(files: Files, limits: ParseLimits): ParsedDocument {
  const targets = relationships(files, "xl/workbook.xml");
  const sheets: { name: string; part: string }[] = [];
  let date1904 = false;
  readXml(files["xl/workbook.xml"], {
    open(name, attributes) {
      if (name === "workbookPr") date1904 = attributes["date1904"] !== undefined && !isOff(attributes["date1904"]);
      if (name !== "sheet") return;
      const part = targets.get(relationshipId(attributes) ?? "");
      // Hidden sheets often hold data the author did not mean to share.
      if (part !== undefined && (attributes["state"] ?? "visible") === "visible") sheets.push({ name: attributes["name"] ?? "Sheet", part });
    },
  });
  const strings = sharedStrings(files);
  const styles = cellStyles(files);
  const cellBudget = new TextBudget(limits.maxTextChars);
  const rowBudget = new TextBudget(limits.maxTextChars);
  const sections = sheets.map(({ name, part }): Section => ({
    kind: "table",
    sheet: name,
    rows: describeRows(readSheet(files[part], strings, styles, date1904, cellBudget), rowBudget),
  }));
  return { format: "xlsx", sections };
}

/* ------------------------------------------------------------------ PowerPoint */

function parsePowerPoint(files: Files, limits: ParseLimits): ParsedDocument {
  const budget = new TextBudget(limits.maxTextChars);
  const targets = relationships(files, "ppt/presentation.xml");
  const parts: (string | undefined)[] = [];
  readXml(files["ppt/presentation.xml"], {
    open(name, attributes) {
      if (name === "sldId") parts.push(targets.get(relationshipId(attributes) ?? ""));
    },
  });
  const sections: TextSection[] = [];
  parts.forEach((part, index) => {
    let text = "";
    let inText = false;
    const slide = { hidden: false };
    let fallback = 0;
    readXml(part === undefined ? undefined : files[part], {
      open(name, attributes) {
        if (name === "sld") slide.hidden = isOff(attributes["show"]);
        else if (name === "Fallback") fallback += 1;
        else if (name === "t") inText = true;
        else if (name === "br") text += "\n";
      },
      text(value) {
        if (!inText || fallback > 0) return;
        budget.add(value);
        text += value;
      },
      close(name) {
        if (name === "t") inText = false;
        else if (name === "Fallback") fallback -= 1;
        else if (name === "p") text += "\n";
      },
    });
    const body = text.replace(/\n{2,}/g, "\n").trim();
    if (!slide.hidden && body !== "") sections.push({ kind: "text", location: `Slide ${index + 1}`, text: body });
  });
  return { format: "pptx", sections };
}

/** Word, Excel and PowerPoint files are zip archives; the part inside tells which one it is. */
export function parseOffice(bytes: Uint8Array, limits: ParseLimits): ParsedDocument {
  const files = unzip(bytes, limits);
  if (files["word/document.xml"]) return parseWord(files, limits);
  if (files["xl/workbook.xml"]) return parseExcel(files, limits);
  if (files["ppt/presentation.xml"]) return parsePowerPoint(files, limits);
  throw new ParseError("This file type is not supported. Use a Word (.docx), Excel (.xlsx) or PowerPoint (.pptx) file.");
}
