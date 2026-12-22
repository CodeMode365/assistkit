/**
 * Browser stand-in for `node:util`. @assistkit/server imports only `inspect`, to give the Assistant a
 * readable console form; the browser just needs the symbol to exist.
 */
function inspectValue(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export const inspect = Object.assign(inspectValue, { custom: Symbol.for("nodejs.util.inspect.custom") });
