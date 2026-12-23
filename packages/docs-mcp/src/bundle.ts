import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * The docs bundle the website build writes to dist/docs.json (see website/src/agent-docs.tsx).
 * It is checked when loaded, so a bundle from an incompatible website build fails loudly.
 */
const pageSchema = z.object({
  path: z.string().startsWith("/"),
  title: z.string().min(1),
  section: z.string(),
  description: z.string(),
  url: z.url(),
  markdownUrl: z.url(),
  markdown: z.string(),
});

const apiEntrySchema = z.object({
  name: z.string().min(1),
  entry: z.string().min(1),
  kind: z.string(),
  doc: z.string(),
  detail: z.string(),
  signature: z.string().optional(),
  url: z.url(),
  guide: z.object({ title: z.string(), path: z.string(), url: z.url() }).optional(),
});

export const docsBundleSchema = z.object({
  format: z.literal(1),
  name: z.string().min(1),
  summary: z.string(),
  siteUrl: z.url(),
  packages: z.record(z.string(), z.string()),
  pages: z.array(pageSchema).min(1),
  api: z.array(apiEntrySchema),
});

export type DocsBundle = z.infer<typeof docsBundleSchema>;
export type DocsPage = DocsBundle["pages"][number];
export type ApiEntry = DocsBundle["api"][number];

/** Validates a parsed docs bundle. Throws an Error naming the first problem. */
export function parseDocsBundle(value: unknown): DocsBundle {
  const result = docsBundleSchema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue && issue.path.length > 0 ? ` at ${issue.path.join(".")}` : "";
    throw new Error(`The AssistKit docs bundle is not valid${where}: ${issue?.message ?? "unknown problem"}.`);
  }
  return result.data;
}

/** Reads the docs bundle shipped next to the built server (dist/docs.json). */
export function loadBundledDocs(file: URL = new URL("./docs.json", import.meta.url)): DocsBundle {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`Could not read the AssistKit docs bundle at ${file.pathname}. Reinstall @assistkit/docs-mcp.`, { cause: error });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`The AssistKit docs bundle at ${file.pathname} is not valid JSON.`, { cause: error });
  }
  return parseDocsBundle(parsed);
}
