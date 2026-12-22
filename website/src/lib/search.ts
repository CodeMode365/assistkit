/** One searchable section of a page. Built at build time from the rendered pages. */
export interface SearchEntry {
  readonly path: string;
  /** Heading id, or "" for the top of the page. */
  readonly anchor: string;
  readonly page: string;
  readonly heading: string;
  readonly text: string;
}

export interface SearchHit {
  readonly entry: SearchEntry;
  readonly score: number;
  /** A short excerpt around the first match. */
  readonly excerpt: string;
}

function words(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9.@_-]+/)
    .filter((word) => word.length > 0);
}

function excerptOf(text: string, word: string): string {
  const index = text.toLowerCase().indexOf(word);
  if (index === -1) return text.slice(0, 140);
  const start = Math.max(0, index - 50);
  return `${start > 0 ? "…" : ""}${text.slice(start, start + 150)}${start + 150 < text.length ? "…" : ""}`;
}

/** Every query word must appear somewhere; headings and page titles weigh more than body text. */
export function searchEntries(entries: readonly SearchEntry[], query: string, limit = 12): SearchHit[] {
  const terms = words(query);
  if (terms.length === 0) return [];
  const hits: SearchHit[] = [];
  for (const entry of entries) {
    const heading = entry.heading.toLowerCase();
    const page = entry.page.toLowerCase();
    const text = entry.text.toLowerCase();
    let score = 0;
    let matchedAll = true;
    for (const term of terms) {
      let termScore = 0;
      if (heading.includes(term)) termScore += heading.startsWith(term) ? 12 : 8;
      if (page.includes(term)) termScore += 5;
      if (text.includes(term)) termScore += 1 + Math.min(3, text.split(term).length - 2);
      if (termScore === 0) {
        matchedAll = false;
        break;
      }
      score += termScore;
    }
    if (!matchedAll) continue;
    if (entry.anchor === "") score += 2;
    hits.push({ entry, score, excerpt: excerptOf(entry.text, terms[0] ?? "") });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
