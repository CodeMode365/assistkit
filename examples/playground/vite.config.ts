import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NodeRequestHandler } from "@assistkit/server/node";
import { defineConfig, type Plugin } from "vite";

const here = new URL(".", import.meta.url);
const repoRoot = new URL("../../", import.meta.url);
const BASE_PATH = "/api/assistant";

// Resolve workspace packages to their TypeScript sources (same map as tsconfig "paths"), so the
// playground runs without `pnpm build` and picks up source edits.
const base = JSON.parse(readFileSync(new URL("tsconfig.base.json", repoRoot), "utf8")) as {
  compilerOptions: { paths: Record<string, string[]> };
};
const escape = (text: string): string => text.replace(/[/\\^$.*+?()[\]{}|-]/g, "\\$&");
const alias = [
  { find: /^@assistkit\/react\/styles\.css$/, replacement: new URL("packages/react/styles.css", repoRoot).pathname },
  ...Object.entries(base.compilerOptions.paths)
    .filter(([key]) => !key.endsWith("/*"))
    // Most specific first: "@assistkit/core/testing" before "@assistkit/core".
    .sort(([a], [b]) => b.length - a.length)
    .map(([key, [target]]) => ({ find: new RegExp(`^${escape(key)}$`), replacement: new URL(target ?? "", repoRoot).pathname })),
];

/** Mounts the assistant's HTTP API inside the Vite dev server, so one process serves the page and the API. */
function assistantApi(): Plugin {
  return {
    name: "assistkit-playground-api",
    configureServer(server) {
      // Anonymous session tokens are signed with this; a fresh one each run is fine for local testing.
      process.env.PLAYGROUND_SESSION_SECRET ??= randomBytes(32).toString("hex");
      server.middlewares.use((req, res, next) => {
        if (req.url === undefined || !req.url.startsWith(BASE_PATH)) {
          next();
          return;
        }
        server.ssrLoadModule("/server.ts").then(
          (module) => (module as { handler: NodeRequestHandler }).handler(req, res, next),
          (error: unknown) => next(error),
        );
      });
    },
  };
}

export default defineConfig({
  root: here.pathname,
  resolve: { alias, dedupe: ["react", "react-dom"] },
  plugins: [assistantApi()],
});
