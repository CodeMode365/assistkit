import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Alias, type Plugin } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../", import.meta.url));

/**
 * Where the site is served from. GitHub Pages serves a project site at /<repository>/, so the
 * default matches https://codemode365.github.io/assistkit/. Set DOCS_BASE=/ for a custom domain.
 */
const base = normaliseBase(process.env.DOCS_BASE ?? "/assistkit/");

/** The site's public address, shown on the AI agents page. Same default as scripts/build.mjs. */
const siteUrl = `${(process.env.DOCS_SITE_URL ?? "https://codemode365.github.io").replace(/\/+$/, "")}${base}`;

function normaliseBase(value: string): string {
  const trimmed = value.trim().replace(/^\/*/, "/").replace(/\/*$/, "/");
  return trimmed === "//" ? "/" : trimmed;
}

const escape = (text: string): string => text.replace(/[/\\^$.*+?()[\]{}|-]/g, "\\$&");

// Workspace packages resolve to their TypeScript sources (the same map as tsconfig "paths"), so the
// docs always run the code in this repository and need no `pnpm build` first.
const paths = (JSON.parse(readFileSync(`${repoRoot}tsconfig.base.json`, "utf8")) as { compilerOptions: { paths: Record<string, string[]> } })
  .compilerOptions.paths;
const packageAliases: Alias[] = Object.entries(paths)
  .sort(([a], [b]) => b.length - a.length)
  .map(([key, [target]]) => {
    const file = `${repoRoot}${(target ?? "").replace(/^\.\//, "")}`;
    if (key.endsWith("/*")) {
      return { find: new RegExp(`^${escape(key.slice(0, -1))}(.+)$`), replacement: file.replace("*", "$1") };
    }
    return { find: new RegExp(`^${escape(key)}$`), replacement: file };
  });

// The playgrounds run @assistkit/server in the browser. It imports a few Node built-ins that the
// browser lacks; these shims cover exactly what the in-browser code paths touch (see src/shims).
const nodeShims: Alias[] = ["util", "fs/promises", "path", "url"].map((name) => ({
  find: new RegExp(`^node:${escape(name)}$`),
  replacement: `${here}src/shims/${name.replace("/", "-")}.ts`,
}));

// The server loads @assistkit/providers only for provider configs ({ type: "openai", ... }). Demos pass
// a mock provider instance, so a stub keeps vendor SDKs out of the bundle.
const providerStub: Alias = { find: /^@assistkit\/providers(\/.*)?$/, replacement: `${here}src/shims/providers.ts` };

/** Serves the search index during `vite dev`; the production build writes it as a file. */
function devSearchIndex(): Plugin {
  return {
    name: "assistkit-docs-search-index",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== `${base}search-index.json`) {
          next();
          return;
        }
        server
          .ssrLoadModule("/src/entry-server.tsx")
          .then((module) => {
            const entry = module as { buildSearchIndex: () => unknown };
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(entry.buildSearchIndex()));
          })
          .catch((error: unknown) => {
            next(error);
          });
      });
    },
  };
}

export default defineConfig({
  root: here,
  base,
  define: { "import.meta.env.DOCS_SITE_URL": JSON.stringify(siteUrl) },
  resolve: {
    alias: [{ find: /^@assistkit\/react\/styles\.css$/, replacement: `${repoRoot}packages/react/styles.css` }, ...nodeShims, providerStub, ...packageAliases],
    dedupe: ["react", "react-dom", "zod"],
  },
  plugins: [devSearchIndex()],
  server: { fs: { allow: [repoRoot] } },
  build: { target: "es2023", chunkSizeWarningLimit: 900 },
});
