import { defineConfig } from "tsup";

const adapters = ["openai", "anthropic", "gemini", "openrouter", "ollama", "openai-compatible"];

export default defineConfig({
  entry: {
    index: "src/index.ts",
    ...Object.fromEntries(adapters.map((name) => [`${name}/index`, `src/${name}/index.ts`])),
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "es2022",
  platform: "neutral",
  tsconfig: "../../tsconfig.build.json",
  // Self-references keep each adapter in its own chunk, loaded on demand by createProvider().
  external: ["@assistkit/core", "@assistkit/providers", /^@assistkit\/providers\//, "@anthropic-ai/sdk"],
});
