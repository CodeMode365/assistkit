import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "es2022",
  platform: "browser",
  tsconfig: "../../tsconfig.build.json",
  external: ["@assistkit/client", "@assistkit/core", "react", "react/jsx-runtime"],
  // Components use hooks and browser APIs: mark the bundle as a client module for Next.js App Router.
  banner: { js: '"use client";' },
  esbuildOptions(options) {
    options.jsx = "automatic";
  },
});
