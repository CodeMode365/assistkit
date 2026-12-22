/** Browser stand-in for `node:fs/promises`. `loadConfig({ files })` is the only caller, and the docs never load files. */
export function readFile(): Promise<never> {
  return Promise.reject(new Error("Reading files is not available in the browser."));
}
