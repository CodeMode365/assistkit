/** Browser stand-in for `node:url`, used only by `loadConfig({ files })`, which the docs never call. */
export function pathToFileURL(path: string): URL {
  return new URL(`file://${path}`);
}
