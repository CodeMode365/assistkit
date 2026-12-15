import { AssistantConfigurationError, type JsonSchema } from "@assistkit/core";
import { z } from "zod";
import type { AppContext, Services, Tool } from "./types.js";

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Identity helper that infers argument and result types from the schema.
 *
 * ```ts
 * const getWeather = createTool({
 *   name: "get_weather",
 *   description: "Current weather for a city",
 *   parameters: z.object({ city: z.string() }),
 *   execute: async ({ city }) => weather.get(city),
 * });
 * ```
 */
export function createTool<P extends z.ZodType, R, S = Services, C = AppContext>(tool: Tool<P, R, S, C>): Tool<P, R, S, C> {
  validateToolShape(tool);
  return tool;
}

export function validateToolShape(tool: unknown): void {
  const candidate = tool as Partial<Tool> | null;
  const issues: { path: string; message: string }[] = [];
  if (typeof candidate !== "object" || candidate === null) {
    throw new AssistantConfigurationError("Invalid tool definition", { issues: [{ path: "", message: "Expected an object" }] });
  }
  const label = typeof candidate.name === "string" ? candidate.name : "<unnamed>";
  if (typeof candidate.name !== "string" || !TOOL_NAME.test(candidate.name)) {
    issues.push({ path: "name", message: "Use 1-64 characters: letters, digits, _ and -" });
  }
  if (typeof candidate.description !== "string" || candidate.description.trim() === "") {
    issues.push({ path: "description", message: "A description is required so the model knows when to use the tool" });
  }
  if (!isZodSchema(candidate.parameters)) {
    issues.push({ path: "parameters", message: "Expected a Zod schema (zod v4), e.g. z.object({...})" });
  }
  if (typeof candidate.execute !== "function") {
    issues.push({ path: "execute", message: "Expected a function" });
  }
  if (candidate.permission !== undefined && !["auto", "approval", "disabled"].includes(candidate.permission)) {
    issues.push({ path: "permission", message: 'Expected "auto", "approval" or "disabled"' });
  }
  if (candidate.timeoutMs !== undefined && (!Number.isInteger(candidate.timeoutMs) || candidate.timeoutMs <= 0)) {
    issues.push({ path: "timeoutMs", message: "Expected a positive integer" });
  }
  if (issues.length > 0) {
    throw new AssistantConfigurationError(`Invalid tool "${label}"`, { issues });
  }
}

/** Structural check, so schemas from another copy of zod v4 are accepted too. */
export function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    "_zod" in value &&
    typeof (value as { safeParseAsync?: unknown }).safeParseAsync === "function"
  );
}

/** Converts a tool's Zod parameters to the JSON Schema sent to model providers. */
export function toolParametersSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, { target: "draft-07", io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  const { $schema: _schema, ...rest } = json;
  // Providers require an object schema at the top level.
  if (rest["type"] !== "object") {
    throw new AssistantConfigurationError("Tool parameters must be a Zod object schema (z.object({...})).");
  }
  return rest;
}
