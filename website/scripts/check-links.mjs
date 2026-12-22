/**
 * Fails when a page of the built site links to a page or #anchor that does not exist, or when an
 * id appears twice on one page. Run after the build (the build script runs it).
 *
 * Only links inside the site are checked; external links are left alone.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

async function htmlFiles(directory) {
  const files = [];
  for (const name of await readdir(directory)) {
    const path = `${directory}${name}`;
    if ((await stat(path)).isDirectory()) files.push(...(await htmlFiles(`${path}/`)));
    else if (name.endsWith(".html")) files.push(path);
  }
  return files;
}

const decode = (value) => value.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&#x27;", "'");

export async function checkLinks(base) {
  const pages = new Map();
  for (const file of await htmlFiles(dist)) {
    const html = await readFile(file, "utf8");
    const route = `${base}${file.slice(dist.length).replace(/index\.html$/, "")}`;
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => decode(match[1]));
    const hrefs = [...html.matchAll(/\shref="([^"]+)"/g)].map((match) => decode(match[1]));
    pages.set(route, { ids, hrefs });
  }

  const problems = [];
  for (const [route, { ids, hrefs }] of pages) {
    const seen = new Set();
    for (const id of ids) {
      if (seen.has(id)) problems.push(`${route}: id "${id}" is used twice`);
      seen.add(id);
    }
    for (const href of hrefs) {
      if (/^[a-z]+:/i.test(href) || href.startsWith("//")) continue;
      const [path = "", hash] = href.split("#");
      const targetRoute = path === "" ? route : path;
      if (!targetRoute.startsWith(base)) {
        problems.push(`${route}: link "${href}" is outside the site base ${base}`);
        continue;
      }
      // Static files (CSS, favicon, search index) exist when the file does.
      if (/\.[a-z0-9]+$/i.test(targetRoute)) {
        const exists = await stat(`${dist}${targetRoute.slice(base.length)}`).then(
          () => true,
          () => false,
        );
        if (!exists) problems.push(`${route}: file "${href}" does not exist`);
        continue;
      }
      const target = pages.get(targetRoute);
      if (!target) {
        problems.push(`${route}: page "${href}" does not exist`);
        continue;
      }
      if (hash && !target.ids.includes(decode(hash))) problems.push(`${route}: anchor "${href}" does not exist`);
    }
  }
  return { pages: pages.size, problems };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const base = process.env.DOCS_BASE ?? "/assistkit/";
  const { pages, problems } = await checkLinks(base);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`Links: checked ${String(pages)} pages, no broken links.`);
}
