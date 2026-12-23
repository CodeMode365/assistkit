import js from "@eslint/js";
import tseslint from "typescript-eslint";

const browserPackages = ["core", "client", "react", "ui"];

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "**/*.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true, allowBoolean: true }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-confusing-void-expression": "off",
      "no-empty": ["error", { allowEmptyCatch: false }],
    },
  },
  {
    // Browser-safe packages must never reach server-only code.
    files: browserPackages.map((name) => `packages/${name}/src/**/*.{ts,tsx}`),
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "Browser-safe packages cannot import Node.js built-ins." },
            {
              group: ["@assistkit/server*", "@assistkit/providers*", "@assistkit/memory*", "@assistkit/knowledge*"],
              message: "Browser-safe packages cannot import server-only packages.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/test/**/*.{ts,tsx}", "examples/**/*.ts"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    files: ["**/*.mjs", "**/*.config.ts"],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // Node scripts and config files.
    files: ["scripts/**/*.mjs", "*.mjs", "website/scripts/**/*.mjs", "packages/*/scripts/**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
);
