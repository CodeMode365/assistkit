/** Where a page's Markdown copy is served, relative to the site base: "/" -> "index.md", "/guides/tools/" -> "guides/tools.md". */
export function markdownPath(path: string): string {
  const trimmed = path.replace(/^\/+|\/+$/g, "");
  return trimmed === "" ? "index.md" : `${trimmed}.md`;
}
