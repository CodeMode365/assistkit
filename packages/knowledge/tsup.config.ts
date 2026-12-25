import { defineConfig } from "tsup";

export default defineConfig({
  // `worker` is not exported: the parser starts dist/worker.js by URL.
  entry: { index: "src/index.ts", "testing/index": "src/testing/index.ts", worker: "src/worker.ts" },
  format: ["esm", "cjs"],
  dts: { entry: { index: "src/index.ts", "testing/index": "src/testing/index.ts" } },
  clean: true,
  sourcemap: true,
  // import.meta.url in the CommonJS build.
  shims: true,
  target: "node22",
  platform: "node",
  // Keep `node:` specifiers: these packages target Node 22+ only.
  removeNodeProtocol: false,
  tsconfig: "../../tsconfig.build.json",
  external: [/^@assistkit\//, /^pdfjs-dist/],
});
