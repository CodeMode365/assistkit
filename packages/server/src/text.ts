/** Cuts text without leaving half of a surrogate pair, which PostgreSQL and strict JSON parsers refuse. */
export function cut(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}
