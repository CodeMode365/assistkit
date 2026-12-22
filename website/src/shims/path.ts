/** Browser stand-in for `node:path`, used only by `loadConfig({ files })`, which the docs never call. */
export function extname(path: string): string {
  const match = /\.[^./\\]*$/.exec(path);
  return match ? match[0] : "";
}

export function isAbsolute(path: string): boolean {
  return path.startsWith("/");
}

export function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

export function resolve(...segments: string[]): string {
  return segments.reduce((current, segment) => (isAbsolute(segment) ? segment : `${current.replace(/\/$/, "")}/${segment}`), "/");
}
