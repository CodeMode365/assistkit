import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { loadBundledDocs, type ApiEntry, type DocsBundle } from "./bundle.js";
import { findPage, findSection, lookupApi, searchSections, splitSections, type DocsSection } from "./search.js";

/** Longest text a tool returns. Larger pages are cut, with a list of their sections to read one by one. */
export const MAX_RESULT_CHARS = 40_000;

/** How many sections a cut page lists. */
const MAX_LISTED_SECTIONS = 60;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

function packageVersion(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : "0.0.0";
  } catch {
    // The version is informational; a missing manifest must not stop the server.
    return "0.0.0";
  }
}

function text(value: string, isError = false): { content: { type: "text"; text: string }[]; isError?: boolean } {
  return isError ? { content: [{ type: "text", text: value }], isError: true } : { content: [{ type: "text", text: value }] };
}

function sectionUrl(section: DocsSection): string {
  return section.anchor === undefined ? section.page.url : `${section.page.url}#${section.anchor}`;
}

function describeApi(entry: ApiEntry): string {
  const kind = entry.kind === "other" ? "export" : entry.kind;
  const lines = [`### ${entry.name}`, `${kind} from \`${entry.entry}\`${entry.doc === "" ? "" : `: ${entry.doc}`}`];
  if (entry.signature !== undefined) lines.push(`\`\`\`ts\n${entry.signature}\n\`\`\``);
  else if (entry.detail.trim() !== "") lines.push(entry.detail.trim());
  if (entry.guide) lines.push(`Guide: ${entry.guide.title}, read_doc path "${entry.guide.path}" (${entry.guide.url})`);
  lines.push(`Reference: ${entry.url}`);
  return lines.join("\n\n");
}

function limitLength(markdown: string, sections: readonly DocsSection[]): string {
  if (markdown.length <= MAX_RESULT_CHARS) return markdown;
  const anchored = sections.filter((section) => section.anchor !== undefined);
  const shown = anchored.slice(0, MAX_LISTED_SECTIONS).map((section) => `- ${section.anchor ?? ""}: ${section.heading}`);
  if (anchored.length > shown.length) shown.push(`- …and ${String(anchored.length - shown.length)} more. For an export, use lookup_api instead.`);
  return `${markdown.slice(0, MAX_RESULT_CHARS)}\n\n[Cut at ${String(MAX_RESULT_CHARS)} characters. Read the rest one section at a time with read_doc and one of these sections:]\n${shown.join("\n")}`;
}

function instructions(bundle: DocsBundle): string {
  const versions = Object.entries(bundle.packages)
    .map(([name, version]) => `${name} ${version}`)
    .join(", ");
  return [
    `${bundle.name} documentation and API reference (${versions}). ${bundle.summary}`,
    "Look things up here before writing AssistKit code instead of guessing names or options:",
    "search_docs finds the guide sections for a task, read_doc returns a page or one section as Markdown,",
    "lookup_api returns the exact signature of an export, and list_docs lists every page.",
  ].join(" ");
}

/**
 * Creates an MCP server with the AssistKit docs. It only reads the bundle it is given: it makes
 * no network requests and touches no other files.
 */
export function createDocsServer(bundle: DocsBundle = loadBundledDocs()): McpServer {
  const sections = bundle.pages.flatMap((page) => splitSections(page));
  const sectionsOf = (path: string): DocsSection[] => sections.filter((section) => section.page.path === path);
  const entryPoints = [...new Set(bundle.api.map((entry) => entry.entry))];

  const server = new McpServer({ name: "assistkit-docs", title: `${bundle.name} docs`, version: packageVersion() }, { instructions: instructions(bundle) });

  server.registerTool(
    "search_docs",
    {
      title: "Search the AssistKit docs",
      description:
        "Search the AssistKit guides and reference for a task or concept, for example \"tool that needs approval\", \"stream events in React\" or \"PostgreSQL store\". Returns the best matching sections with a short excerpt; read one with read_doc.",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(200).describe("What you want to do or know, in a few words"),
        limit: z.number().int().min(1).max(20).optional().describe("How many sections to return. Default 8."),
      }),
      annotations: READ_ONLY,
    },
    ({ query, limit }) => {
      const hits = searchSections(sections, query, limit ?? 8);
      if (hits.length === 0) {
        return text(`Nothing in the AssistKit docs matches "${query}". Try other words, or call list_docs to see every page.`);
      }
      const lines = hits.map((hit, index) => {
        const where = hit.section.anchor === undefined ? hit.section.page.title : `${hit.section.page.title} > ${hit.section.heading}`;
        const read = `read_doc path "${hit.section.page.path}"${hit.section.anchor === undefined ? "" : ` section "${hit.section.anchor}"`}`;
        return `${String(index + 1)}. ${where}\n   ${read}\n   ${sectionUrl(hit.section)}\n   ${hit.excerpt}`;
      });
      return text(`Results for "${query}":\n\n${lines.join("\n\n")}`);
    },
  );

  server.registerTool(
    "read_doc",
    {
      title: "Read an AssistKit docs page",
      description:
        "Return an AssistKit docs page as Markdown, or only one of its sections. Pass the page path from search_docs or list_docs, such as \"/guides/tools/\" (a page URL or title also works), and optionally a section anchor such as \"permissions\".",
      inputSchema: z.object({
        path: z.string().trim().min(1).max(300).describe('Page path, for example "/guides/tools/"'),
        section: z.string().trim().min(1).max(200).optional().describe('A section anchor or heading, for example "permissions"'),
      }),
      annotations: READ_ONLY,
    },
    ({ path, section }) => {
      const page = findPage(bundle, path);
      if (!page) {
        const known = bundle.pages.map((item) => `- ${item.path} (${item.title})`).join("\n");
        return text(`There is no AssistKit docs page "${path}". These pages exist:\n${known}`, true);
      }
      const pageSections = sectionsOf(page.path);
      if (section === undefined) return text(limitLength(`${page.markdown.trim()}\n\nSource: ${page.url}`, pageSections));
      const found = findSection(pageSections, section);
      if (!found) {
        const known = pageSections
          .filter((item) => item.anchor !== undefined)
          .map((item) => `- ${item.anchor ?? ""}: ${item.heading}`)
          .join("\n");
        return text(`The page "${page.title}" has no section "${section}". Its sections are:\n${known}`, true);
      }
      return text(limitLength(`# ${page.title}\n\n${found.markdown}\n\nSource: ${sectionUrl(found)}`, pageSections));
    },
  );

  server.registerTool(
    "lookup_api",
    {
      title: "Look up an AssistKit export",
      description:
        "Find a function, component, class, type or constant exported by an AssistKit package, by name (for example createAssistant, useChat, ToolUserError). Returns its package, signature or fields, description and the guide that explains it. Partial names list the closest matches.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The export's name, or part of it"),
        package: z
          .string()
          .trim()
          .max(60)
          .optional()
          .describe(`Only search this import path. One of: ${entryPoints.join(", ")}`),
      }),
      annotations: READ_ONLY,
    },
    ({ name, package: entryPoint }) => {
      const found = lookupApi(bundle.api, name, entryPoint, 10);
      if (found.length === 0) {
        const scope = entryPoint === undefined ? "any AssistKit package" : entryPoint;
        return text(`No export named like "${name}" in ${scope}. Try search_docs to find it by what it does.`, true);
      }
      return text(found.map(describeApi).join("\n\n---\n\n"));
    },
  );

  server.registerTool(
    "list_docs",
    {
      title: "List the AssistKit docs pages",
      description: "List every AssistKit docs page with its path and a one-line summary, grouped by topic.",
      annotations: READ_ONLY,
    },
    () => {
      const groups = [...new Set(bundle.pages.map((page) => page.section))];
      const body = groups
        .map((group) => {
          const pages = bundle.pages.filter((page) => page.section === group).map((page) => `- ${page.path} ${page.title}: ${page.description}`);
          return `## ${group}\n\n${pages.join("\n")}`;
        })
        .join("\n\n");
      return text(`# ${bundle.name} docs\n\n${bundle.summary}\n\n${body}`);
    },
  );

  for (const page of bundle.pages) {
    const slug = page.path === "/" ? "index" : page.path.replace(/^\/|\/$/g, "");
    server.registerResource(
      page.title,
      `assistkit-docs://pages/${slug}`,
      { title: page.title, description: page.description, mimeType: "text/markdown" },
      (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/markdown", text: page.markdown }] }),
    );
  }

  return server;
}
