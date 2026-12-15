/**
 * Random identifiers. Uses Web Crypto (available in Node >= 19 and all evergreen browsers),
 * never Math.random, because ids double as unguessable conversation handles.
 */
export function createId(prefix?: string): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return prefix ? `${prefix}_${hex}` : hex;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Ids supplied by callers are restricted to a conservative charset before reaching storage keys. */
export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID.test(value);
}
