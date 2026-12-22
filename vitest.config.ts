import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Resolve workspace packages to their TypeScript sources (same map as tsconfig "paths"),
// so tests never depend on a prior build.
const root = fileURLToPath(new URL(".", import.meta.url));
const base = JSON.parse(readFileSync(new URL("./tsconfig.base.json", import.meta.url), "utf8")) as {
  compilerOptions: { paths: Record<string, string[]> };
};
const alias = Object.entries(base.compilerOptions.paths)
  // Most specific first: "@assistkit/core/testing" before "@assistkit/core".
  .sort(([a], [b]) => b.length - a.length)
  .map(([key, [target]]) => {
    const file = `${root}${(target ?? "").replace(/^\.\//, "")}`;
    if (key.endsWith("/*")) {
      const prefix = key.slice(0, -1).replace(/[/\\^$.*+?()[\]{}|-]/g, "\\$&");
      return { find: new RegExp(`^${prefix}(.+)$`), replacement: file.replace("*", "$1") };
    }
    return { find: new RegExp(`^${key.replace(/[/\\^$.*+?()[\]{}|-]/g, "\\$&")}$`), replacement: file };
  });

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["packages/*/test/**/*.test.ts", "examples/test/**/*.test.ts", "website/test/**/*.test.ts"],
        },
      },
      {
        extends: true,
        test: { name: "dom", environment: "jsdom", include: ["packages/*/test/**/*.test.tsx"], setupFiles: ["./packages/react/test/setup.ts"] },
      },
    ],
    testTimeout: 15_000,
    globalSetup: ["./vitest.global-setup.ts"],
    pool: "threads",
    maxWorkers: 2,
  },
});
