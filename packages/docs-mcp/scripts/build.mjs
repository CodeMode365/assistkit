/**
 * Builds @assistkit/docs-mcp:
 *   1. builds the docs website, which writes website/dist/docs.json,
 *   2. copies that bundle to dist/docs.json, so the published server works offline,
 *   3. compiles the server with tsup.
 *
 * Set DOCS_BUNDLE to the path of an existing docs.json (for example website/dist/docs.json) to skip
 * the website build.
 */
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const websiteBuild = fileURLToPath(new URL("../../../website/scripts/build.mjs", import.meta.url));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: packageDir, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// A relative DOCS_BUNDLE is read from where the command was started (pnpm and npm set INIT_CWD).
let bundle = process.env.DOCS_BUNDLE ? resolve(process.env.INIT_CWD ?? process.cwd(), process.env.DOCS_BUNDLE) : undefined;
if (bundle === undefined) {
  run(process.execPath, [websiteBuild]);
  bundle = fileURLToPath(new URL("../../../website/dist/docs.json", import.meta.url));
}

await rm(`${packageDir}dist`, { recursive: true, force: true });
await mkdir(`${packageDir}dist`, { recursive: true });
await copyFile(bundle, `${packageDir}dist/docs.json`);
run("tsup", []);
