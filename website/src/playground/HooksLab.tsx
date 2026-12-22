import { useState, type ReactNode } from "react";
import { z } from "zod";
import { definePlugin, ValidationError, type AssistantConfig, type BeforeToolCallHook, type Hooks } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { LiveChat } from "./LiveChat";

interface Settings {
  readonly filter: boolean;
  readonly denyCancel: boolean;
  readonly pricing: boolean;
}

/** A plugin with options, validated when it is created. */
const contentFilter = definePlugin({
  name: "content-filter",
  version: "1.0.0",
  options: z.object({ blocked: z.array(z.string()).min(1) }),
  create: ({ blocked }) => ({
    instructions: "Never ask users for passwords or card numbers.",
    hooks: {
      beforeRun: ({ message }) => {
        const word = blocked.find((item) => message.toLowerCase().includes(item));
        // Throwing stops the run before any model call. ValidationError's message is shown to the user.
        if (word !== undefined) throw new ValidationError(`Please don't share a ${word} in the chat.`);
      },
    },
  }),
});

const pauseCancellations: BeforeToolCallHook = ({ toolName }) =>
  toolName === "cancel_order" ? { deny: "Cancellations are paused during the holiday sale." } : undefined;

function configFor(settings: Settings): Partial<AssistantConfig> {
  const hooks: Hooks = settings.denyCancel ? { beforeToolCall: pauseCancellations } : {};
  return {
    plugins: settings.filter ? [contentFilter({ blocked: ["password", "card number"] })] : [],
    hooks,
    // AssistKit ships no prices. These are made up, for the mock model.
    observability: settings.pricing ? { pricing: { "mock-model": { inputPerMillion: 2.5, outputPerMillion: 10 } } } : {},
  };
}

function codeFor(settings: Settings): string {
  const lines = ["createAssistant({", "  // ..."];
  if (settings.filter) lines.push('  plugins: [contentFilter({ blocked: ["password", "card number"] })],');
  if (settings.denyCancel) {
    lines.push("  hooks: {");
    lines.push("    beforeToolCall: ({ toolName }) =>");
    lines.push('      toolName === "cancel_order" ? { deny: "Cancellations are paused during the holiday sale." } : undefined,');
    lines.push("  },");
  }
  if (settings.pricing) lines.push('  observability: { pricing: { "mock-model": { inputPerMillion: 2.5, outputPerMillion: 10 } } },');
  lines.push("});");
  lines.push("");
  lines.push('assistant.on("*", (event) => metrics.record(event)); // the Telemetry tab');
  return lines.join("\n");
}

function Toggle({ label, checked, onChange }: { readonly label: string; readonly checked: boolean; readonly onChange: (value: boolean) => void }): ReactNode {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      {label}
    </label>
  );
}

/** Plugins, hooks and telemetry on a running assistant. */
export default function HooksLab(): ReactNode {
  const [settings, setSettings] = useState<Settings>({ filter: true, denyCancel: true, pricing: true });
  const update = (patch: Partial<Settings>): void => {
    setSettings((current) => ({ ...current, ...patch }));
  };
  return (
    <div className="lab lab-stack">
      <div className="checks">
        <Toggle label="Plugin: block messages with “password”" checked={settings.filter} onChange={(value) => { update({ filter: value }); }} />
        <Toggle label="Hook: deny cancel_order" checked={settings.denyCancel} onChange={(value) => { update({ denyCancel: value }); }} />
        <Toggle label="Pricing for cost estimates" checked={settings.pricing} onChange={(value) => { update({ pricing: value }); }} />
      </div>
      <LiveChat
        restartKey={JSON.stringify(settings)}
        height={420}
        views={["telemetry", "events"]}
        options={{ config: configFor(settings) }}
        ui={{
          title: "Hooks demo",
          subtitle: "Plugins and hooks at work",
          suggestedQuestions: ["My password is hunter2", "Cancel order 7", "What's the weather in Oslo?"],
        }}
      />
      <CodeBlock title="server.ts" code={codeFor(settings)} />
    </div>
  );
}
