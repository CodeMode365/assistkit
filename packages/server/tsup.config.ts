import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", "testing/index": "src/testing/index.ts", "http/index": "src/http/index.ts", "node/index": "src/node/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "node22",
  platform: "node",
  // Keep `node:` specifiers: these packages target Node 22+ only.
  removeNodeProtocol: false,
  tsconfig: "../../tsconfig.build.json",
  external: ["@assistkit/core", "@assistkit/providers", /^@assistkit\/server/, "zod"],
});
