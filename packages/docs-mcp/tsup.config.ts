import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", cli: "src/cli.ts" },
  format: ["esm"],
  dts: { entry: { index: "src/index.ts" } },
  // Keeps dist/docs.json, which scripts/build.mjs copies in before tsup runs.
  clean: false,
  sourcemap: true,
  target: "node22",
  platform: "node",
  removeNodeProtocol: false,
  tsconfig: "../../tsconfig.build.json",
  external: [/^@modelcontextprotocol\//, "zod"],
});
