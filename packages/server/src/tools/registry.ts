import type { z } from "zod";
import { AssistantConfigurationError, type JsonSchema, type ToolDefinition } from "@assistkit/core";
import { toolParametersSchema, validateToolShape } from "./create.js";
import type { AnyTool, ToolInfo, ToolPermission } from "./types.js";

export interface ToolPolicy {
  /** Per-tool permission overrides, e.g. `{ delete_account: "disabled" }`. */
  readonly permissions: Readonly<Record<string, ToolPermission>>;
  /** False disables every tool. */
  readonly allowExecution: boolean;
  /** False disables every tool marked `sideEffects: true`. */
  readonly allowSideEffects: boolean;
}

export interface RegisteredTool {
  readonly tool: AnyTool;
  readonly source: string;
  readonly parameters: JsonSchema;
}

export class ToolRegistry {
  readonly #tools = new Map<string, RegisteredTool>();

  register(tool: AnyTool, source = "app"): void {
    validateToolShape(tool);
    const existing = this.#tools.get(tool.name);
    if (existing) {
      throw new AssistantConfigurationError(
        `Tool "${tool.name}" is already registered (by ${existing.source}). Tool names must be unique.`,
      );
    }
    this.#tools.set(tool.name, { tool, source, parameters: toolParametersSchema(tool.parameters as z.ZodType) });
  }

  unregister(name: string): boolean {
    return this.#tools.delete(name);
  }

  get(name: string): RegisteredTool | undefined {
    return this.#tools.get(name);
  }

  has(name: string): boolean {
    return this.#tools.has(name);
  }

  get size(): number {
    return this.#tools.size;
  }

  names(): string[] {
    return [...this.#tools.keys()];
  }

  list(policy: ToolPolicy): ToolInfo[] {
    return [...this.#tools.values()].map((entry) => ({
      name: entry.tool.name,
      description: entry.tool.description,
      parameters: entry.parameters,
      permission: effectivePermission(entry.tool, policy),
      sideEffects: entry.tool.sideEffects === true,
      source: entry.source,
    }));
  }

  /** Definitions offered to the model: every tool that is not disabled under `policy`. */
  definitions(policy: ToolPolicy): ToolDefinition[] {
    const out: ToolDefinition[] = [];
    for (const entry of this.#tools.values()) {
      if (effectivePermission(entry.tool, policy) === "disabled") continue;
      out.push({ name: entry.tool.name, description: entry.tool.description, parameters: entry.parameters });
    }
    return out;
  }

  clone(): ToolRegistry {
    const copy = new ToolRegistry();
    for (const [name, entry] of this.#tools) copy.#tools.set(name, entry);
    return copy;
  }
}

/**
 * Resolution order (first match wins): execution disabled → side effects disabled →
 * config override → tool's own permission → "approval" for side-effecting tools → "auto".
 */
export function effectivePermission(tool: AnyTool, policy: ToolPolicy): ToolPermission {
  if (!policy.allowExecution) return "disabled";
  if (tool.sideEffects === true && !policy.allowSideEffects) return "disabled";
  const override = policy.permissions[tool.name];
  if (override) return override;
  if (tool.permission) return tool.permission;
  return tool.sideEffects === true ? "approval" : "auto";
}
