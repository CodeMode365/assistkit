import { AssistantConfigurationError, createId } from "@assistkit/core";

/**
 * Anonymous session tokens: `<sessionId>.<expiresAtSeconds>.<signature>`, where the signature is
 * HMAC-SHA256 over `v1.<sessionId>.<expiresAtSeconds>`. Stateless, so any server instance that
 * shares the secret can verify them. Web Crypto only, so this runs on Node and edge runtimes.
 */
export interface SessionTokenOptions {
  /** At least 32 characters. An array rotates secrets: the first signs, all of them verify. */
  readonly secret: string | readonly string[];
  /** Lifetime of a new token. Default 7 days. */
  readonly ttlSeconds?: number | undefined;
}

export interface IssuedSession {
  readonly sessionId: string;
  readonly token: string;
  readonly expiresAt: string;
}

/** Web Crypto key type, derived so the package does not need the DOM type library. */
type HmacKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const SESSION_ID = /^[a-f0-9]{32}$/;
const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export class SessionTokens {
  readonly #keys: Promise<HmacKey[]>;
  readonly #ttlSeconds: number;
  readonly #now: () => number;

  constructor(options: SessionTokenOptions, now: () => number = Date.now) {
    const secrets = typeof options.secret === "string" ? [options.secret] : [...options.secret];
    if (secrets.length === 0 || secrets.some((secret) => typeof secret !== "string" || secret.length < 32)) {
      throw new AssistantConfigurationError("Session secrets must be strings of at least 32 characters.");
    }
    const ttl = options.ttlSeconds ?? 7 * 24 * 3600;
    if (!Number.isInteger(ttl) || ttl < 60) throw new AssistantConfigurationError("Session ttlSeconds must be an integer of at least 60.");
    this.#ttlSeconds = ttl;
    this.#now = now;
    this.#keys = Promise.all(
      secrets.map((secret) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"])),
    );
  }

  async issue(): Promise<IssuedSession> {
    const [key] = await this.#keys;
    if (!key) throw new AssistantConfigurationError("No session secret is configured.");
    const sessionId = createId();
    const expires = Math.floor(this.#now() / 1000) + this.#ttlSeconds;
    const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`v1.${sessionId}.${expires}`));
    return { sessionId, token: `${sessionId}.${expires}.${toBase64Url(signature)}`, expiresAt: new Date(expires * 1000).toISOString() };
  }

  /** Returns the session id of a valid, unexpired token; otherwise undefined. */
  async verify(token: string | null | undefined): Promise<string | undefined> {
    if (typeof token !== "string" || token.length > 200) return undefined;
    const [sessionId, expires, signature] = token.split(".");
    if (sessionId === undefined || expires === undefined || signature === undefined || token.split(".").length !== 3) return undefined;
    if (!SESSION_ID.test(sessionId) || !/^\d{1,12}$/.test(expires)) return undefined;
    if (Number(expires) * 1000 <= this.#now()) return undefined;
    const bytes = fromBase64Url(signature);
    if (!bytes) return undefined;
    const data = encoder.encode(`v1.${sessionId}.${expires}`);
    for (const key of await this.#keys) {
      // subtle.verify compares in constant time.
      if (await crypto.subtle.verify("HMAC", key, bytes, data)) return sessionId;
    }
    return undefined;
  }
}
