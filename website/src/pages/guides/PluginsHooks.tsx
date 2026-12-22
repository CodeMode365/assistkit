import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, EventTag, H2, H3, Learn, NextSteps, PropTable, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadLab = () => import("../../playground/HooksLab");

const PLUGIN = `
import { definePlugin, createTool } from "@assistkit/server";
import { z } from "zod";

export const orders = definePlugin({
  name: "orders",
  version: "1.0.0",
  options: z.object({ apiUrl: z.url(), apiKey: z.string().min(1) }), // checked when created
  create: ({ apiUrl, apiKey }) => {
    const client = createOrdersClient(apiUrl, apiKey);
    return {
      tools: [getOrder, cancelOrder],
      services: { orders: client },            // tools get it as ctx.services.orders
      instructions: "Always confirm the order number before you act on it.",
      hooks: { afterToolCall: (call, record) => audit.log(call.toolName, record.status) },
    };
  },
});

// In your app:
createAssistant({ /* ... */ plugins: [orders({ apiUrl: process.env.ORDERS_URL, apiKey: process.env.ORDERS_KEY })] });
`;

const SETUP = `
const plugin: AssistantPlugin = {
  name: "feature-flags",
  async setup(api) {
    const flags = await loadFlags();           // runs once, in assistant.initialize()
    if (flags.refunds) api.registerTool(refundTool);
    api.addInstructions(\`Today's promotion: \${flags.promotion}\`);
    api.provideServices({ flags });
    api.logger.info({ flags }, "feature flags loaded");
  },
  async teardown() {
    await closeFlagsClient();                  // runs in assistant.shutdown()
  },
};
`;

const HOOKS = `
createAssistant({
  // ...
  hooks: {
    beforeRun: async ({ principal, message }) => {
      // Throw to stop the run before any model call, for example a quota check.
      if (await quota.exceeded(principal)) throw new RateLimitError("Daily limit reached.");
    },
    beforeToolCall: ({ toolName, principal }) =>
      toolName === "delete_account" && !principal?.roles?.includes("admin")
        ? { deny: "Only admins can delete accounts." } // the model sees this reason
        : undefined,
    afterToolCall: (call, record) => audit.write({ tool: call.toolName, status: record.status, ms: record.durationMs }),
    afterRun: (run, { status }) => analytics.track("assistant_run", { status }),
    onError: (run, error) => alerts.notify(run.runId, error),
  },
});
`;

const EVENTS = `
// Everything, for metrics:
const stop = assistant.on("*", (event) => metrics.increment(\`assistant.\${event.type}\`));

// One kind:
assistant.on("run.completed", (event) => {
  metrics.histogram("assistant.run.ms", event.durationMs);
  if (event.estimatedCostUsd) metrics.add("assistant.cost.usd", event.estimatedCostUsd);
});

stop(); // unsubscribe
`;

const LOGGING = `
import pino from "pino";

createAssistant({
  // ...
  logger: pino({ level: "info" }),       // any logger with debug, info, warn and error
  observability: {
    logContent: false,                    // default: no message text or tool arguments in logs
    pricing: {                            // USD per million tokens, from your provider's price list
      "gpt-5-mini": { inputPerMillion: 0.25, outputPerMillion: 2 },
    },
  },
});
`;

export function PluginsHooks(): ReactNode {
  return (
    <>
      <Learn items={["package tools and instructions as a reusable plugin", "run your own code before and after runs and tool calls", "send events to logs, metrics and cost reports"]} />

      <Callout kind="plain">
        Hooks are functions AssistKit calls at fixed moments, such as “before a run starts” or “after a tool ran”. A plugin is a bundle of tools, instructions,
        services and hooks that you can share between assistants or projects. Events tell your monitoring what happened.
      </Callout>

      <H2 id="try-it">Try it</H2>
      <p>
        Send “My password is hunter2” with the plugin on and off. Ask to cancel an order with the hook on. The Telemetry tab shows what your metrics would
        receive, including an estimated cost.
      </p>
      <Demo load={loadLab} title="Plugins, hooks and telemetry" hint="The beforeRun hook stops the run before the model is called: no provider.request event appears." minHeight={680} wide />

      <H2 id="plugins">Plugins</H2>
      <CodeBlock title="plugins/orders.ts" code={PLUGIN} />
      <PropTable
        label="Plugin fields"
        rows={[
          { name: "name", type: "string", description: "Required. Shown in logs and errors." },
          { name: "version", type: "string", description: "For your own bookkeeping." },
          { name: "tools", type: "Tool[]", description: "Added to the assistant's tools. Names must be unique across all plugins." },
          { name: "instructions", type: "string", description: "Added to the system prompt." },
          { name: "services", type: "object", description: "Merged into ctx.services. A key that already exists is an error." },
          { name: "hooks", type: "Hooks", description: "Run before the assistant's own hooks." },
          { name: "setup(api)", type: "function", description: "Runs once in initialize(): registerTool, addInstructions, provideServices, logger." },
          { name: "teardown()", type: "function", description: "Runs in shutdown(). Close connections here." },
        ]}
      />
      <H3 id="setup">Setup that needs to wait</H3>
      <CodeBlock code={SETUP} />
      <Callout kind="security">
        Plugins cannot change tool permissions and cannot remove the security section of the system prompt. A plugin's tools go through the same checks as
        your own. Still, a plugin runs with your server's access, so only install plugins you trust.
      </Callout>

      <H2 id="hooks">Hooks</H2>
      <CodeBlock code={HOOKS} />
      <Table
        label="Hooks"
        head={["Hook", "Runs", "Can it stop things?"]}
        rows={[
          [<code key="h">beforeRun</code>, "before the model is called", "Yes: throw. The run fails with your error."],
          [<code key="h">beforeToolCall</code>, "after a tool call passed its permission checks, before approval", <>Yes: return <code>{"{ deny: reason }"}</code>. The model is told the reason.</>],
          [<code key="h">afterToolCall</code>, "after every tool call, also failed and denied ones", "No. Gets the ToolCallRecord."],
          [<code key="h">afterRun</code>, "after a run finished", "No. Gets the content and status."],
          [<code key="h">onError</code>, "when a run failed", "No. For alerts."],
        ]}
      />
      <p>
        When several plugins and the assistant all set the same hook, all of them run: plugins first, in the order you listed them, then the assistant's own.
      </p>

      <H2 id="events">Events for monitoring</H2>
      <CodeBlock code={EVENTS} />
      <Table
        label="Telemetry events"
        head={["Event", "Carries"]}
        rows={[
          [<EventTag key="e" type="run.started" />, "runId, conversationId, scope"],
          [<EventTag key="e" type="run.completed" />, "durationMs, steps, toolCalls, usage, estimatedCostUsd, status, finishReason"],
          [<EventTag key="e" type="run.failed" />, "durationMs, code, message"],
          [<EventTag key="e" type="provider.request" />, "provider, model, step, streaming"],
          [<EventTag key="e" type="provider.response" />, "latencyMs, usage, finishReason, estimatedCostUsd"],
          [<EventTag key="e" type="provider.error" />, "code, latencyMs"],
          [<EventTag key="e" type="tool.started" />, "toolName, toolCallId (arguments only with logContent)"],
          [<EventTag key="e" type="tool.completed" />, "toolName, status, durationMs, attempts, errorCode"],
          [<EventTag key="e" type="approval.required" />, "toolNames of the waiting calls"],
        ]}
      />
      <p>
        <code>observability.onEvent</code> in the config does the same as <code>assistant.on("*")</code>. A listener that throws is logged and never breaks a
        run. These are different from the <Link to="/guides/streaming/">stream events</Link>, which describe one answer for the person waiting for it.
      </p>

      <H2 id="logging">Logging and cost</H2>
      <CodeBlock code={LOGGING} />
      <ul>
        <li>
          By default AssistKit logs nothing. Pass a logger, such as pino, to see warnings and errors. A pino logger fits as it is.
        </li>
        <li>
          Message text and tool arguments stay out of logs and events unless you set <code>logContent: true</code>. Turn it on only where you are allowed to
          store what users write.
        </li>
        <li>
          Cost is an estimate from token counts and the prices you enter. AssistKit ships no prices, because they change. Check your provider's price list.
        </li>
      </ul>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/errors-and-retries/", title: "Errors and retries", text: "What to throw, and what users see." },
          { to: "/guides/production/", title: "Production", text: "Monitoring and launch checklist." },
        ]}
      />
    </>
  );
}
