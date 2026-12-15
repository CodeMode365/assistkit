import { AssistantConfigurationError } from "@assistkit/core";
import type { z } from "zod";
import type { Hooks } from "./config/types.js";
import type { Logger } from "./logger.js";
import type { AnyTool, Services } from "./tools/types.js";
import { zodIssues } from "./config/schema.js";

export interface PluginSetupApi {
  readonly assistantName: string;
  readonly logger: Logger;
  registerTool(tool: AnyTool): void;
  addInstructions(text: string): void;
  provideServices(services: Services): void;
}

/**
 * A reusable integration: tools, prompt instructions, services and lifecycle hooks.
 * Plugins cannot change tool permissions or remove the security policy.
 */
export interface AssistantPlugin {
  readonly name: string;
  readonly version?: string | undefined;
  readonly tools?: readonly AnyTool[] | undefined;
  readonly instructions?: string | undefined;
  /** Merged into `ctx.services`; keys must not collide with other services. */
  readonly services?: Services | undefined;
  readonly hooks?: Hooks | undefined;
  setup?(api: PluginSetupApi): void | Promise<void>;
  teardown?(): void | Promise<void>;
}

export interface PluginDefinition<O> {
  readonly name: string;
  readonly version?: string | undefined;
  /** Validates options when the plugin is instantiated. */
  readonly options?: z.ZodType<O> | undefined;
  create(options: O): Omit<AssistantPlugin, "name" | "version">;
}

/**
 * Declares a configurable plugin.
 *
 * ```ts
 * export const weather = definePlugin({
 *   name: "weather",
 *   options: z.object({ apiKey: z.string() }),
 *   create: ({ apiKey }) => ({ tools: [makeWeatherTool(apiKey)] }),
 * });
 * createAssistant({ ..., plugins: [weather({ apiKey: env.WEATHER_KEY })] });
 * ```
 */
export function definePlugin<O = void>(definition: PluginDefinition<O>): (options: O) => AssistantPlugin {
  return (options: O) => {
    let validated = options;
    if (definition.options) {
      const result = definition.options.safeParse(options);
      if (!result.success) {
        throw new AssistantConfigurationError(`Invalid options for plugin "${definition.name}"`, { issues: zodIssues(result.error) });
      }
      validated = result.data;
    }
    return { ...definition.create(validated), name: definition.name, version: definition.version };
  };
}
