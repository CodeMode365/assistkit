export const REDACTED = "[REDACTED]";

const SECRET_KEY = /(api[-_]?key|secret|token|password|passwd|authorization|cookie|credential|private[-_]?key|session[-_]?key|access[-_]?key|bearer)/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * Deep copy with secret-looking keys replaced. Functions become "[Function name]", class
 * instances "[ClassName]", so the result is safe to print or serialise.
 */
export function redactSecrets(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 12) return "[Truncated]";
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1, seen));
  if (!isPlainObject(value)) {
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    // Provider and store instances may hold credentials; describe them, never expand them.
    const label = (value as { name?: unknown }).name;
    return typeof label === "string" ? `[${name ?? "Object"} ${label}]` : `[${name ?? "Object"}]`;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = isSecretKey(key) && item !== undefined && item !== null && item !== "" ? REDACTED : redactSecrets(item, depth + 1, seen);
  }
  return out;
}
