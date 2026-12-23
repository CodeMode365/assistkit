/**
 * Build-time rendering: every page is rendered to HTML once, so GitHub Pages serves real pages
 * (readable without JavaScript, linkable, indexable), and the search index is built from them.
 */
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { App, pageTitle } from "./App";
import { PAGES, findPage } from "./routes";
import type { SearchEntry } from "./lib/search";
import { Article } from "./search-article";

export interface RenderedPage {
  readonly html: string;
  readonly title: string;
  readonly description: string;
}

export const ROUTES: readonly string[] = PAGES.map((page) => page.path);

/** The mount path the site was built for, for example "/assistkit/". */
export const SITE_BASE: string = import.meta.env.BASE_URL;

export function render(path: string): RenderedPage {
  const page = findPage(path);
  return {
    html: renderToString(<App initial={{ path, hash: "" }} />),
    title: pageTitle(page),
    description: page?.description ?? "This page does not exist.",
  };
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&nbsp;": " " };

function plainText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    // Demo placeholders say "Starting the demo…", which is not worth finding.
    .replace(/<p class="demo-loading">[\s\S]*?<\/p>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[#a-z0-9]+;/gi, (entity) => ENTITIES[entity] ?? " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits each page at its h2/h3 headings; one entry per section. */
export function buildSearchIndex(): SearchEntry[] {
  const entries: SearchEntry[] = [];
  for (const page of PAGES) {
    const html = renderToStaticMarkup(<Article page={page} />);
    const parts = html.split(/(?=<h[23] id=")/);
    parts.forEach((part, index) => {
      const heading = /^<h[23] id="([^"]+)"[^>]*>([\s\S]*?)<\/h[23]>/.exec(part);
      const text = plainText(heading ? part.slice(heading[0].length) : part).slice(0, 1200);
      if (index === 0) {
        entries.push({ path: page.path, anchor: "", page: page.title, heading: page.title, text: `${page.description} ${text}`.slice(0, 1200) });
      } else if (heading?.[1] !== undefined && heading[2] !== undefined) {
        entries.push({ path: page.path, anchor: heading[1], page: page.title, heading: plainText(heading[2]).replace(/#$/, "").trim(), text });
      }
    });
  }
  return entries;
}

export { buildAgentFiles } from "./agent-docs";
