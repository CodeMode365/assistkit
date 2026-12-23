import type { ApiEntry, DocsBundle, DocsPage } from "./bundle.js";

/** One part of a page: the text before its first heading, or one `##`/`###` heading and what follows it. */
export interface DocsSection {
  readonly page: DocsPage;
  readonly heading: string;
  /** The heading's anchor on the website, or undefined for the top of the page. */
  readonly anchor: string | undefined;
  readonly level: number;
  readonly markdown: string;
}

const HEADING = /^(#{2,3}) (.+?)(?: \{#([\w-]+)\})?\s*$/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** Splits a page's Markdown at its `##` and `###` headings, ignoring lines inside code blocks. */
export function splitSections(page: DocsPage): DocsSection[] {
  const sections: DocsSection[] = [];
  let heading = page.title;
  let anchor: string | undefined;
  let level = 1;
  let lines: string[] = [];
  let fence: string | undefined;
  const flush = (): void => {
    const markdown = lines.join("\n").trim();
    if (markdown !== "" || anchor !== undefined) sections.push({ page, heading, anchor, level, markdown });
  };
  for (const line of page.markdown.split("\n")) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch?.[1] !== undefined) {
      const marker = fenceMatch[1];
      if (fence === undefined) fence = marker;
      else if (marker.startsWith(fence.charAt(0)) && marker.length >= fence.length) fence = undefined;
    }
    const match = fence === undefined ? HEADING.exec(line) : null;
    if (match?.[1] !== undefined && match[2] !== undefined) {
      flush();
      level = match[1].length;
      heading = match[2];
      anchor = match[3];
      lines = [line];
    } else {
      lines.push(line);
    }
  }
  flush();
  return sections;
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "can",
  "do",
  "does",
  "for",
  "from",
  "how",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "the",
  "to",
  "use",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
]);

export function queryTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9.@/_-]+/)
    .map((word) => word.replace(/^[./-]+|[./-]+$/g, ""))
    .filter((word) => word.length > 0);
  const meaningful = words.filter((word) => !STOP_WORDS.has(word));
  return [...new Set(meaningful.length > 0 ? meaningful : words)];
}

function count(haystack: string, needle: string): number {
  let total = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1 && total < 20) {
    total += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return total;
}

export interface SearchHit {
  readonly section: DocsSection;
  readonly score: number;
  readonly excerpt: string;
}

function excerpt(markdown: string, terms: readonly string[]): string {
  const plain = markdown.replace(/^#{1,3} .*$/gm, "").replace(/\s+/g, " ").trim();
  const lower = plain.toLowerCase();
  const positions = terms.map((term) => lower.indexOf(term)).filter((position) => position !== -1);
  const at = positions.length > 0 ? Math.min(...positions) : 0;
  const start = Math.max(0, at - 80);
  const end = Math.min(plain.length, start + 320);
  return `${start > 0 ? "…" : ""}${plain.slice(start, end)}${end < plain.length ? "…" : ""}`;
}

/** Sections of the generated API index weigh less, so guides come first; lookup_api covers exports by name. */
const API_INDEX_WEIGHT = 0.4;

/**
 * Ranks sections by how many query words they contain and where: a word in a heading counts
 * more than one in the page title, which counts more than one in the text.
 */
export function searchSections(sections: readonly DocsSection[], query: string, limit: number): SearchHit[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const phrase = query.trim().toLowerCase();
  const hits: SearchHit[] = [];
  for (const section of sections) {
    const heading = section.heading.toLowerCase();
    const title = section.page.title.toLowerCase();
    const text = section.markdown.toLowerCase();
    let matched = 0;
    let score = 0;
    for (const term of terms) {
      const inHeading = heading.includes(term);
      const inTitle = title.includes(term);
      const occurrences = count(text, term);
      if (!inHeading && !inTitle && occurrences === 0) continue;
      matched += 1;
      score += (inHeading ? 6 : 0) + (inTitle ? 3 : 0) + Math.min(occurrences, 5);
    }
    if (matched === 0) continue;
    if (terms.length > 1 && phrase.length > 3 && text.includes(phrase)) score += 8;
    const coverage = matched / terms.length;
    const weight = section.page.path === "/reference/api/" ? API_INDEX_WEIGHT : 1;
    hits.push({ section, score: score * coverage * coverage * weight, excerpt: excerpt(section.markdown, terms) });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Finds pages by path, Markdown URL, web URL, title or last path segment. */
export function findPage(bundle: DocsBundle, reference: string): DocsPage | undefined {
  const raw = reference.trim();
  let path = raw;
  for (const prefix of [bundle.siteUrl, new URL(bundle.siteUrl).pathname]) {
    if (path.startsWith(prefix)) path = `/${path.slice(prefix.length)}`;
  }
  path = path.replace(/#.*$/, "").replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
  path = `/${path.replace(/^\/+|\/+$/g, "")}/`.replace(/^\/\/$/, "/");
  const byPath = bundle.pages.find((page) => page.path === path);
  if (byPath) return byPath;
  const lower = raw.toLowerCase();
  return (
    bundle.pages.find((page) => page.title.toLowerCase() === lower) ??
    bundle.pages.find((page) => page.path !== "/" && page.path.replace(/\/$/, "").split("/").at(-1) === lower.replace(/^\/+|\/+$/g, ""))
  );
}

/** Finds a section by its anchor, or by a heading that contains the given text. */
export function findSection(sections: readonly DocsSection[], reference: string): DocsSection | undefined {
  const wanted = reference.trim().replace(/^#/, "");
  const lower = wanted.toLowerCase();
  return (
    sections.find((section) => section.anchor === wanted) ??
    sections.find((section) => section.heading.toLowerCase() === lower) ??
    sections.find((section) => section.heading.toLowerCase().includes(lower))
  );
}

/** Exact name first, then the same name in any case, then names that contain the query. */
export function lookupApi(entries: readonly ApiEntry[], name: string, entryPoint: string | undefined, limit: number): ApiEntry[] {
  const query = name.trim().replace(/\(\)$/, "").replace(/^<|\s*\/?>$/g, "");
  const lower = query.toLowerCase();
  const pool = entryPoint === undefined ? entries : entries.filter((entry) => entry.entry === entryPoint || entry.entry.startsWith(`${entryPoint}/`));
  const exact = pool.filter((entry) => entry.name === query);
  if (exact.length > 0) return exact.slice(0, limit);
  const sameName = pool.filter((entry) => entry.name.toLowerCase() === lower);
  if (sameName.length > 0) return sameName.slice(0, limit);
  return pool
    .filter((entry) => entry.name.toLowerCase().includes(lower))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit);
}
