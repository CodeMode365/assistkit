import { readFile } from "node:fs/promises";
import { extname, isAbsolute, resolve as resolvePath, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { AssistantConfigurationError } from "@assistkit/core";
import type { AssistantConfig } from "./types.js";
import type { AppContext, Services } from "../tools/types.js";

/** Identity helper for typed configuration files. */
export function defineConfig<S extends Services = Services, C extends AppContext = AppContext>(config: AssistantConfig<S, C>): AssistantConfig<S, C> {
  return config;
}

export type ConfigLayer = Readonly<Record<string, unknown>>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Objects with function members (providers, stores, loggers, hook sets) are units, never merged. */
function isMergeable(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && !Object.values(value).some((member) => typeof member === "function");
}

/**
 * Deep merge for configuration layers: plain data objects merge recursively; arrays,
 * functions, class instances, objects with function members (providers, stores, loggers,
 * hook sets) and primitives from later layers replace earlier values. `undefined` never
 * overrides.
 */
export function mergeConfig<T extends ConfigLayer>(base: T, ...layers: readonly (ConfigLayer | undefined)[]): T {
  let result: Record<string, unknown> = { ...base };
  for (const layer of layers) {
    if (!layer) continue;
    result = mergeTwo(result, layer);
  }
  return result as T;
}

function mergeTwo(base: Record<string, unknown>, override: ConfigLayer): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (FORBIDDEN_KEYS.has(key) || value === undefined) continue;
    const existing = out[key];
    out[key] = isMergeable(existing) && isMergeable(value) ? mergeTwo(existing, value) : value;
  }
  return out;
}

const INTERPOLATION = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Replaces `${VAR}` and `${VAR:-default}` in every string. A referenced variable that is unset
 * and has no default is an error, so a missing secret never silently becomes "".
 */
export function interpolateEnv<T>(value: T, env: Readonly<Record<string, string | undefined>> = process.env, path = ""): T {
  if (typeof value === "string") {
    return value.replace(INTERPOLATION, (_match, name: string, fallback: string | undefined) => {
      const resolved = env[name];
      if (resolved !== undefined && resolved !== "") return resolved;
      if (fallback !== undefined) return fallback;
      throw new AssistantConfigurationError("Missing environment variable", {
        issues: [{ path: path || "(root)", message: `Environment variable ${name} is not set` }],
      });
    }) as T;
  }
  if (Array.isArray(value)) return value.map((item, index) => interpolateEnv(item as unknown, env, `${path}[${index}]`)) as T;
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      out[key] = interpolateEnv(item, env, path ? `${path}.${key}` : key);
    }
    return out as T;
  }
  return value;
}

function coerce(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function camel(segment: string): string {
  return segment.toLowerCase().replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

/**
 * Reads `PREFIX_A__B_C=value` as `{ a: { bC: value } }`. `__` separates levels and single
 * underscores become camelCase, so `ASSISTKIT_LIMITS__MAX_STEPS=5` sets `limits.maxSteps`.
 * Values "true"/"false", numbers and JSON arrays/objects are parsed.
 */
export function configFromEnv(env: Readonly<Record<string, string | undefined>> = process.env, prefix = "ASSISTKIT_"): ConfigLayer {
  const out: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(env)) {
    if (!name.startsWith(prefix) || raw === undefined) continue;
    const path = name.slice(prefix.length).split("__").filter(Boolean).map(camel);
    if (path.length === 0 || path.some((segment) => FORBIDDEN_KEYS.has(segment))) continue;
    let cursor = out;
    for (const segment of path.slice(0, -1)) {
      const next = cursor[segment];
      if (!isPlainObject(next)) cursor[segment] = {};
      cursor = cursor[segment] as Record<string, unknown>;
    }
    cursor[path[path.length - 1] as string] = coerce(raw);
  }
  return out;
}

async function readLayer(file: string, cwd: string, seen: Set<string>): Promise<ConfigLayer> {
  const absolute = isAbsolute(file) ? file : resolvePath(cwd, file);
  if (seen.has(absolute)) {
    throw new AssistantConfigurationError(`Circular "extends" in configuration: ${[...seen, absolute].join(" -> ")}`);
  }
  seen.add(absolute);
  let layer: unknown;
  const extension = extname(absolute);
  try {
    if (extension === ".json") {
      layer = JSON.parse(await readFile(absolute, "utf8")) as unknown;
    } else if ([".js", ".mjs", ".cjs"].includes(extension)) {
      const module = (await import(pathToFileURL(absolute).href)) as { default?: unknown };
      layer = typeof module.default === "function" ? await (module.default as () => unknown)() : module.default;
    } else {
      throw new AssistantConfigurationError(`Unsupported config file type "${extension}" (use .json, .js, .mjs or .cjs): ${absolute}`);
    }
  } catch (error) {
    if (error instanceof AssistantConfigurationError) throw error;
    throw new AssistantConfigurationError(`Could not read config file ${absolute}`, { cause: error });
  }
  if (!isPlainObject(layer)) throw new AssistantConfigurationError(`Config file ${absolute} must export an object`);
  const { extends: parent, ...rest } = layer;
  if (parent === undefined) return rest;
  if (typeof parent !== "string") throw new AssistantConfigurationError(`"extends" in ${absolute} must be a file path`);
  const base = await readLayer(parent, dirname(absolute), seen);
  return mergeConfig(base, rest);
}

export interface LoadConfigOptions {
  /** Files merged in order; each may `extends` another file (relative to itself). */
  readonly files?: readonly string[] | undefined;
  /** Applied before files (lowest precedence after built-in defaults). */
  readonly defaults?: ConfigLayer | undefined;
  /** Environment to read `ASSISTKIT_*` overrides and `${VAR}` interpolation from. Default process.env. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Default "ASSISTKIT_". Set to false to ignore environment overrides. */
  readonly envPrefix?: string | false | undefined;
  /** Highest precedence: programmatic values (tools, stores, providers, functions). */
  readonly overrides?: ConfigLayer | undefined;
  readonly cwd?: string | undefined;
}

/**
 * Builds a configuration from layers. Precedence, lowest to highest:
 * defaults → files (with their `extends` chains) → environment variables → overrides.
 * `${VAR}` interpolation applies to file and default layers. The result is not validated
 * here; `createAssistant` validates it.
 */
export async function loadConfig(options: LoadConfigOptions = {}): Promise<AssistantConfig> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const fileLayers: ConfigLayer[] = [];
  for (const file of options.files ?? []) fileLayers.push(await readLayer(file, cwd, new Set()));
  const fromFiles = interpolateEnv(mergeConfig(options.defaults ?? {}, ...fileLayers), env);
  const fromEnv = options.envPrefix === false ? {} : configFromEnv(env, options.envPrefix ?? "ASSISTKIT_");
  return mergeConfig(fromFiles, fromEnv, options.overrides) as unknown as AssistantConfig;
}
