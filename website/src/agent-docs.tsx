/**
 * Files for AI agents, written next to the HTML pages at build time:
 *   - llms.txt: an index of the docs in the llms.txt format (https://llmstxt.org),
 *   - one Markdown copy of every page (guides/tools.md for /guides/tools/),
 *   - llms-full.txt: every page in one file,
 *   - docs.json: the same content as data, bundled into the @assistkit/docs-mcp server.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { API_ENTRIES, apiSlug, guideFor, type ApiEntry } from "./lib/api";
import { htmlToMarkdown } from "./lib/html-to-markdown";
import { markdownPath } from "./lib/markdown-path";
import { PAGES, SECTIONS, type PageDef } from "./routes";
import { Article } from "./search-article";

export interface AgentFilesOptions {
  /** The site's public address including its base path, for example "https://codemode365.github.io/assistkit/". */
  readonly siteUrl: string;
  /** The base path pages are rendered with, for example "/assistkit/". */
  readonly base: string;
  /** Published package names and versions the docs describe. */
  readonly packages: Readonly<Record<string, string>>;
}

/** The docs bundle format read by @assistkit/docs-mcp. Bump `format` on a breaking change. */
export interface DocsBundle {
  readonly format: 1;
  readonly name: string;
  readonly summary: string;
  readonly siteUrl: string;
  readonly packages: Readonly<Record<string, string>>;
  readonly pages: readonly DocsBundlePage[];
  readonly api: readonly DocsBundleApiEntry[];
}

export interface DocsBundlePage {
  readonly path: string;
  readonly title: string;
  readonly section: string;
  readonly description: string;
  readonly url: string;
  readonly markdownUrl: string;
  readonly markdown: string;
}

export interface DocsBundleApiEntry extends ApiEntry {
  /** A TypeScript declaration for the export, when its detail is a signature or type. */
  readonly signature?: string | undefined;
  readonly url: string;
  readonly guide?: { readonly title: string; readonly path: string; readonly url: string } | undefined;
}

const NAME = "AssistKit";
const SUMMARY =
  "An embeddable AI assistant SDK for Node.js and TypeScript. Configure a model provider, describe the assistant, register tools, and mount a ready-made HTTP API and React chat widget.";
const API_PATH = "/reference/api/";

function pageUrl(siteUrl: string, path: string): string {
  return `${siteUrl}${path.replace(/^\/+/, "")}`;
}

function mdUrl(siteUrl: string, path: string): string {
  return `${siteUrl}${markdownPath(path)}`;
}

/** Links in the Markdown point at other pages' Markdown copies, so an agent can keep reading Markdown. */
function linkResolver(options: AgentFilesOptions): (href: string) => string {
  const routes = new Set(PAGES.map((page) => page.path));
  const origin = new URL(options.siteUrl).origin;
  return (href) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) return href;
    if (!href.startsWith(options.base)) return new URL(href, options.siteUrl).href;
    const [path = "", hash] = href.split("#");
    const route = `/${path.slice(options.base.length)}`.replace(/\/?$/, "/");
    if (routes.has(route)) return `${mdUrl(options.siteUrl, route)}${hash === undefined ? "" : `#${hash}`}`;
    return `${origin}${href}`;
  };
}

/** A code signature for the export, or undefined when its detail is prose (a list of fields). */
function signature(entry: ApiEntry): string | undefined {
  const detail = entry.detail.trim();
  if (detail === "") return undefined;
  switch (entry.kind) {
    case "function":
    case "component":
      return /^[<(]/.test(detail) ? `function ${entry.name}${detail}` : undefined;
    case "type":
      return detail.startsWith("=") ? `type ${entry.name} ${detail}` : undefined;
    case "constant":
      return detail.startsWith(":") ? `const ${entry.name}${detail}` : undefined;
    default:
      return /^[<(=:{]/.test(detail) ? `${entry.name}${detail}` : undefined;
  }
}

function apiEntries(options: AgentFilesOptions): DocsBundleApiEntry[] {
  return API_ENTRIES.map((entry) => {
    const guide = guideFor(entry);
    const [guidePath = "", guideHash] = guide ? guide.to.split("#") : [];
    return {
      ...entry,
      signature: signature(entry),
      url: `${pageUrl(options.siteUrl, API_PATH)}#${apiSlug(entry)}`,
      guide: guide
        ? { title: guide.title, path: guide.to, url: `${mdUrl(options.siteUrl, guidePath)}${guideHash === undefined ? "" : `#${guideHash}`}` }
        : undefined,
    };
  });
}

/** The API reference as Markdown, generated from the export list rather than the interactive page. */
export function apiMarkdown(entries: readonly DocsBundleApiEntry[], packages: Readonly<Record<string, string>>): string {
  const versions = Object.entries(packages)
    .map(([name, version]) => `${name} ${version}`)
    .join(", ");
  const parts = [
    "# API index",
    `Every public export of the AssistKit packages, with its signature or fields, generated from the TypeScript sources (${versions}).`,
  ];
  const groups = [...new Set(entries.map((entry) => entry.entry))];
  for (const group of groups) {
    parts.push(`## ${group}`, `Import from \`${group}\`.`);
    for (const entry of entries.filter((item) => item.entry === group)) {
      const code = entry.signature;
      const lines = [`### ${entry.name} {#${apiSlug(entry)}}`];
      const kind = entry.kind === "other" ? "Export" : `${entry.kind.charAt(0).toUpperCase()}${entry.kind.slice(1)}`;
      lines.push(entry.doc === "" ? `${kind}.` : `${kind}. ${entry.doc}`);
      if (code !== undefined) lines.push(`\`\`\`ts\n${code}\n\`\`\``);
      else if (entry.detail.trim() !== "") lines.push(entry.detail.trim());
      if (entry.guide) lines.push(`Guide: [${entry.guide.title}](${entry.guide.url})`);
      parts.push(lines.join("\n\n"));
    }
  }
  return `${parts.join("\n\n")}\n`;
}

function pageMarkdown(page: PageDef, options: AgentFilesOptions, api: readonly DocsBundleApiEntry[]): string {
  if (page.path === API_PATH) return apiMarkdown(api, options.packages);
  const html = renderToStaticMarkup(<Article page={page} />);
  const body = htmlToMarkdown(html, { resolveLink: linkResolver(options), pageUrl: pageUrl(options.siteUrl, page.path) });
  return `# ${page.title}\n\n${page.description}\n\n${body}`;
}

function llmsTxt(bundle: DocsBundle): string {
  const versions = Object.entries(bundle.packages)
    .map(([name, version]) => `${name} ${version}`)
    .join(", ");
  const lines = [
    `# ${bundle.name}`,
    "",
    `> ${bundle.summary}`,
    "",
    `These docs describe ${versions}.`,
    "",
    "Install the server with `npm install @assistkit/server @assistkit/providers zod` and the browser UI with `npm install @assistkit/react`. The server requires Node.js 22 or later and Zod 4.",
    "",
    `Each link below is a Markdown copy of a page. [llms-full.txt](${bundle.siteUrl}llms-full.txt) has every page in one file. The [API index](${mdUrl(bundle.siteUrl, API_PATH)}) lists every export with its signature. For search and API lookup from an AI coding agent, run the MCP server with \`npx -y @assistkit/docs-mcp\`.`,
  ];
  const optional = new Set(["/playground/"]);
  for (const section of SECTIONS) {
    const pages = bundle.pages.filter((page) => page.section === section && !optional.has(page.path));
    if (pages.length === 0) continue;
    lines.push("", `## ${section}`, "");
    for (const page of pages) lines.push(`- [${page.title}](${page.markdownUrl}): ${page.description}`);
  }
  const extras = bundle.pages.filter((page) => optional.has(page.path));
  if (extras.length > 0) {
    lines.push("", "## Optional", "");
    for (const page of extras) lines.push(`- [${page.title}](${page.markdownUrl}): ${page.description}`);
  }
  return `${lines.join("\n")}\n`;
}

function llmsFullTxt(bundle: DocsBundle): string {
  const header = `# ${bundle.name} documentation\n\n> ${bundle.summary}\n\nEvery page of ${bundle.siteUrl}, in reading order. Each page starts with its address.\n`;
  const pages = bundle.pages.map((page) => `<!-- Source: ${page.url} -->\n\n${page.markdown.trim()}\n`);
  return [header, ...pages].join("\n---\n\n");
}

/** Every agent-facing file, keyed by its path relative to the site's output directory. */
export function buildAgentFiles(options: AgentFilesOptions): Record<string, string> {
  const api = apiEntries(options);
  const pages: DocsBundlePage[] = PAGES.map((page) => ({
    path: page.path,
    title: page.title,
    section: page.section,
    description: page.description,
    url: pageUrl(options.siteUrl, page.path),
    markdownUrl: mdUrl(options.siteUrl, page.path),
    markdown: pageMarkdown(page, options, api),
  }));
  const bundle: DocsBundle = { format: 1, name: NAME, summary: SUMMARY, siteUrl: options.siteUrl, packages: options.packages, pages, api };
  const files: Record<string, string> = {
    "llms.txt": llmsTxt(bundle),
    "llms-full.txt": llmsFullTxt(bundle),
    "docs.json": JSON.stringify(bundle),
  };
  for (const page of pages) files[markdownPath(page.path)] = page.markdown;
  return files;
}
