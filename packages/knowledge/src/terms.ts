const MAX_TERMS = 8;

/**
 * Codes and numbers in a question, such as "KX-4471", "v2.10" or "2024/17". Embeddings blur them, so they
 * are also looked up literally.
 */
export function exactTerms(query: string): string[] {
  const terms = new Map<string, string>();
  for (const [word] of query.matchAll(/[\p{L}\p{N}][\p{L}\p{N}._/#:-]{0,63}/gu)) {
    const term = word.replace(/[._/#:-]+$/, "");
    // Short numbers ("5 days") appear everywhere and would only add noise.
    if (term.length >= 3 && /\p{N}/u.test(term) && !terms.has(term.toLowerCase())) terms.set(term.toLowerCase(), term);
    if (terms.size === MAX_TERMS) break;
  }
  return [...terms.values()];
}

export function countTerms(text: string, terms: readonly string[]): number {
  const lower = text.toLowerCase();
  return terms.filter((term) => lower.includes(term.toLowerCase())).length;
}
