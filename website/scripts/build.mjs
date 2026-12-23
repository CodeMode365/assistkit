/**
 * Builds the docs as static files for GitHub Pages:
 *   1. the browser bundle (vite build),
 *   2. a server-side bundle used only here, to render every page to HTML,
 *   3. one index.html per page, 404.html, search-index.json and sitemap.xml,
 *   4. files for AI agents: llms.txt, llms-full.txt, a Markdown copy of every page and docs.json
 *      (the bundle @assistkit/docs-mcp ships).
 *
 * Environment: DOCS_BASE (mount path, default /assistkit/) and DOCS_SITE_URL (origin used in the
 * sitemap and canonical links, default https://codemode365.github.io).
 */
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = `${root}dist/`;
const ssrDir = `${root}.ssr/`;
const siteUrl = (process.env.DOCS_SITE_URL ?? "https://codemode365.github.io").replace(/\/+$/, "");

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The API reference page reads this file, generated from the packages' TypeScript sources.
await import("./api-index.mjs");
await build({ root, logLevel: "warn" });
await build({ root, logLevel: "warn", build: { ssr: "src/entry-server.tsx", outDir: ".ssr", emptyOutDir: true, copyPublicDir: false } });

const entry = await import(pathToFileURL(`${ssrDir}entry-server.js`).href);
const base = entry.SITE_BASE;
const template = await readFile(`${dist}index.html`, "utf8");
if (!template.includes("<!--app-html-->") || !template.includes("<!--app-head-->")) {
  throw new Error("dist/index.html lost its <!--app-head--> or <!--app-html--> placeholder.");
}

function page(rendered, path, { indexable = true } = {}) {
  const url = `${siteUrl}${base}${path.replace(/^\//, "")}`;
  const head = [
    `<title>${escapeHtml(rendered.title)}</title>`,
    `<meta name="description" content="${escapeHtml(rendered.description)}" />`,
    indexable ? `<link rel="canonical" href="${escapeHtml(url)}" />` : `<meta name="robots" content="noindex" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(rendered.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(rendered.description)}" />`,
    indexable ? `<meta property="og:url" content="${escapeHtml(url)}" />` : "",
  ]
    .filter(Boolean)
    .join("\n    ");
  // Function replacements, so "$" in page content is never read as a replacement pattern.
  return template.replace("<!--app-head-->", () => head).replace("<!--app-html-->", () => rendered.html);
}

const urls = [];
for (const path of entry.ROUTES) {
  const directory = `${dist}${path.replace(/^\//, "")}`;
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}index.html`, page(entry.render(path), path));
  urls.push(`${siteUrl}${base}${path.replace(/^\//, "")}`);
}

// GitHub Pages serves 404.html for any unknown path.
await writeFile(`${dist}404.html`, page(entry.render("/404/"), "/404/", { indexable: false }));
await writeFile(`${dist}search-index.json`, JSON.stringify(entry.buildSearchIndex()));
await writeFile(
  `${dist}sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((url) => `  <url><loc>${escapeHtml(url)}</loc></url>`).join("\n")}\n</urlset>\n`,
);
// The published packages and versions the docs describe, for llms.txt and docs.json.
const packagesDir = fileURLToPath(new URL("../../packages/", import.meta.url));
const packages = {};
for (const name of (await readdir(packagesDir)).sort()) {
  const manifest = JSON.parse(await readFile(`${packagesDir}${name}/package.json`, "utf8").catch(() => "{}"));
  if (typeof manifest.name === "string" && manifest.private !== true && manifest.name !== "@assistkit/docs-mcp") packages[manifest.name] = manifest.version;
}
const agentFiles = entry.buildAgentFiles({ siteUrl: `${siteUrl}${base}`, base, packages });
for (const [path, content] of Object.entries(agentFiles)) {
  await mkdir(dirname(`${dist}${path}`), { recursive: true });
  await writeFile(`${dist}${path}`, content);
}
await rm(ssrDir, { recursive: true, force: true });

console.log(`Built ${urls.length} pages, 404.html, search-index.json and sitemap.xml into ${dist}`);
console.log(`Agent files: llms.txt, llms-full.txt, docs.json and ${String(Object.keys(agentFiles).length - 3)} Markdown pages.`);

const { checkLinks } = await import("./check-links.mjs");
const links = await checkLinks(base);
if (links.problems.length > 0) {
  console.error(`Broken links:\n${links.problems.join("\n")}`);
  process.exit(1);
}
console.log(`Links: checked ${String(links.pages)} pages, no broken links.`);
