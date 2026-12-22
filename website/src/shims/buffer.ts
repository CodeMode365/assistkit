/**
 * The in-memory conversation store encodes list cursors with `Buffer` (base64url). Browsers have no
 * `Buffer`, so this installs the two conversions it uses. Imported for its side effect by the
 * playground runtime, before any store is created.
 */
type Encoding = "utf8" | "base64url";

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
  try {
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** Exported for tests; the page uses it through `globalThis.Buffer`. */
export class MiniBuffer {
  constructor(private readonly bytes: Uint8Array) {}

  static from(value: string, encoding: Encoding = "utf8"): MiniBuffer {
    return new MiniBuffer(encoding === "base64url" ? fromBase64Url(value) : new TextEncoder().encode(value));
  }

  toString(encoding: Encoding = "utf8"): string {
    return encoding === "base64url" ? toBase64Url(this.bytes) : new TextDecoder().decode(this.bytes);
  }
}

const scope = globalThis as { Buffer?: unknown };
scope.Buffer ??= MiniBuffer;

