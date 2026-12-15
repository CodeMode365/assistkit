#!/usr/bin/env node
/**
 * Fails when a browser package (core, client, react) imports anything a browser cannot load or
 * must not receive: Node built-ins, server packages, provider SDKs or database drivers.
 *
 * Checks `src` always and `dist` when it has been built. Run after `pnpm build` in CI:
 *   node scripts/check-browser-bundles.mjs
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Package -> bare specifiers it may import. Relative imports are always allowed. */
export const ALLOWED_IMPORTS = {
  core: ["@assistkit/core"],
  client: ["@assistkit/core"],
  react: ["@assistkit/client", "@assistkit/core", "react", "react/jsx-runtime"],
};

const NODE_GLOBALS = /\b(?:process\.(?:env|cwd|exit|on)|Buffer\.|__dirname|__filename)\b/;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

function files(directory, extensions) {
  let entries;
  try {
    entries = readdirSync(directory);
  } catch {
    // A package that has not been built has no dist folder.
    return [];
  }
  return entries.flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return files(path, extensions);
    return extensions.some((extension) => name.endsWith(extension)) && !name.endsWith(".d.ts") && !name.endsWith(".d.cts") ? [path] : [];
  });
}

/** Strips comments so that documentation examples are not mistaken for imports. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

export function findViolations() {
  const violations = [];
  for (const [name, allowed] of Object.entries(ALLOWED_IMPORTS)) {
    const directory = join(root, "packages", name);
    const sources = [...files(join(directory, "src"), [".ts", ".tsx"]), ...files(join(directory, "dist"), [".js", ".cjs"])];
    for (const file of sources) {
      const text = code(readFileSync(file, "utf8"));
      const where = relative(root, file);
      for (const match of text.matchAll(SPECIFIER)) {
        const specifier = match[1];
        if (specifier.startsWith(".")) continue;
        if (!allowed.includes(specifier)) violations.push(`${where}: imports "${specifier}"`);
      }
      const global = NODE_GLOBALS.exec(text);
      if (global) violations.push(`${where}: uses the Node global "${global[0]}"`);
    }
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = findViolations();
  if (violations.length > 0) {
    console.error(`Browser packages must not import server-only code:\n  ${violations.join("\n  ")}`);
    process.exit(1);
  }
  console.log("Browser packages import only browser-safe modules.");
}
