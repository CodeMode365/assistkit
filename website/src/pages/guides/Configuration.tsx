import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadBuilder = () => import("../../playground/ConfigBuilder");

const MINIMAL = `
import { createAssistant } from "@assistkit/server";

const assistant = createAssistant({
  name: "Helper",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
});
`;

const FULL = `
import { createAssistant, defineConfig } from "@assistkit/server";

const assistant = createAssistant(defineConfig({
  name: "Acme helper",
  description: "Answers questions about Acme orders and products",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY, temperature: 0.3 },
  instructions: "You help customers of the Acme store.",
  behavior: {
    tone: "friendly",
    language: "en",
    responseStyle: "concise",
    rules: ["Never invent order data", "Ask for the order id if it is missing"],
    fallbackMessage: "Sorry, I could not finish that. Please try again.",
  },
  tools: [getOrder, cancelOrder],
  services: { orders },             // handed to every tool as ctx.services
  memory: { store: postgresStore({ client: pool }), maxMessages: 50, longTerm: { enabled: true } },
  limits: { maxSteps: 6, maxToolCalls: 10, maxDurationMs: 60_000 },
  ui: { title: "Acme help", theme: "auto", welcomeMessage: "Hi! How can I help?" },
}));
`;

const JSON_FILE = `
{
  "name": "Acme helper",
  "provider": { "type": "openai", "model": "gpt-5-mini", "apiKey": "\${OPENAI_API_KEY}" },
  "limits": { "maxSteps": 6 },
  "ui": { "title": "Acme help", "welcomeMessage": "\${WELCOME_TEXT:-Hi! How can I help?}" }
}
`;

const LOAD = `
import { createAssistant, loadConfig } from "@assistkit/server";

const config = await loadConfig({
  files: ["assistant.json"],               // may "extends" another file
  overrides: { tools: [getOrder], memory: { store } }, // objects and functions go here
});
const assistant = createAssistant(config);
`;

const UPDATE = `
// Applies to runs that start afterwards; running answers keep their settings.
await assistant.updateConfig({ behavior: { tone: "professional" } });

console.log(assistant.getConfig());       // apiKey: "[REDACTED]", safe to log
console.log(assistant.getPublicConfig()); // what GET /config sends to browsers, except whether uploads are on
`;

export function Configuration(): ReactNode {
  return (
    <>
      <Learn
        items={[
          "write a configuration and read the errors when something is wrong",
          "find every setting and its default",
          "keep settings in a file and override them per environment",
        ]}
      />

      <H2 id="minimal">The smallest configuration</H2>
      <p>Two settings are required: a name and a provider. Everything else has a sensible default.</p>
      <CodeBlock code={MINIMAL} />

      <H2 id="builder">Build a configuration, live</H2>
      <p>
        Change the fields, or press one of the mistakes, and watch what AssistKit says. The checks run the real <code>loadConfig</code> steps and{" "}
        <code>validateAssistantConfig</code> from <code>@assistkit/server</code>, in your browser.
      </p>
      <Demo
        load={loadBuilder}
        title="Configuration builder"
        hint="Every problem is reported with its path, all at once, so you can fix them in one go."
        minHeight={620}
        wide
      />

      <H2 id="example">A fuller example</H2>
      <CodeBlock code={FULL} />
      <Callout kind="tip">
        <code>defineConfig()</code> does nothing at runtime. It only gives your editor the types, which helps when the config lives in its own file.
      </Callout>

      <H2 id="settings">All settings</H2>
      <PropTable
        label="Assistant settings"
        rows={[
          { name: "name", type: "string", description: "Shown in the chat window and used in logs. Required." },
          { name: "provider", type: "ModelProvider | ProviderConfig", description: <>Which model to use. A config object, or an adapter instance. Required. <Link to="/guides/providers/">Providers</Link></> },
          { name: "description", type: "string", description: "A sentence about the assistant. Sent to browsers in the public config." },
          { name: "instructions", type: "string", description: "Your system prompt: who the assistant is and what it does." },
          { name: "behavior", type: "BehaviorConfig", description: <>Tone, language, style, rules. See <a href="#behavior">behavior</a>.</> },
          { name: "generation", type: "GenerationSettings", description: "model, temperature, maxTokens, topP, stop and providerOptions for every run. Overrides the same keys in provider." },
          { name: "tools", type: "Tool[]", defaultValue: "[]", description: <>Functions the model may call. <Link to="/guides/tools/">Tools</Link></> },
          { name: "toolPolicy", type: "ToolPolicyConfig", description: <>Override permissions per tool name, or switch off tool execution or side effects for the whole assistant. <Link to="/guides/tools/#policy">Tool policy</Link></> },
          { name: "services", type: "object", description: "Your database clients and domain services, handed to tools as ctx.services." },
          { name: "context", type: "ContextConfig", description: <>Page hints from the browser and trusted app context. <Link to="/guides/identity-and-security/#context">Context</Link></> },
          { name: "knowledge", type: "KnowledgeBase", description: <>Documents to answer from, and uploads. Fixed after creation. <Link to="/guides/documents/">Documents</Link></> },
          { name: "memory", type: "MemoryConfig", defaultValue: "in-memory store", description: <>Conversation store, history size, long-term facts, summaries. <Link to="/guides/memory/">Memory</Link></> },
          { name: "limits", type: "LimitsConfig", description: <>Budgets per run. See <a href="#limits">limits</a>.</> },
          { name: "streaming", type: "{ enabled, heartbeatMs }", defaultValue: "true, 15000", description: "Whether browsers should stream answers, and how often (in ms) a keep-alive is sent while a stream is quiet." },
          { name: "approvals", type: "{ handler, timeoutMs }", defaultValue: "15 minutes", description: <>Decide approvals in code, and how long a paused run waits. <Link to="/guides/approvals/">Approvals</Link></> },
          { name: "plugins", type: "AssistantPlugin[]", description: <>Reusable bundles of tools, instructions and hooks. <Link to="/guides/plugins-and-hooks/">Plugins</Link></> },
          { name: "ui", type: "UiConfig", description: <>Title, colours, welcome message and more for the chat window. Public. <Link to="/guides/react/#theming">Theming</Link></> },
          { name: "hooks", type: "Hooks", description: <>beforeRun, afterRun, beforeToolCall, afterToolCall, onError. <Link to="/guides/plugins-and-hooks/#hooks">Hooks</Link></> },
          { name: "observability", type: "ObservabilityConfig", description: <>onEvent listener, pricing for cost estimates, logContent. <Link to="/guides/plugins-and-hooks/#events">Events</Link></> },
          { name: "logger", type: "Logger", defaultValue: "silent", description: "Any pino-compatible logger: debug, info, warn and error methods." },
          { name: "defaultTenantId", type: "string", defaultValue: '"default"', description: "Tenant for principals that have none." },
          { name: "instructionBuilder", type: "function", description: "Replaces how the system prompt is built. The security section is still appended." },
          { name: "configVersion", type: "1", defaultValue: "1", description: "The format version, so future releases can migrate old files." },
        ]}
      />

      <H3 id="behavior">behavior</H3>
      <PropTable
        label="Behavior settings"
        rows={[
          { name: "tone", type: "string", description: 'For example "friendly", "professional", "playful".' },
          { name: "language", type: "string", description: 'A language tag or name, for example "en" or "German".' },
          { name: "matchUserLanguage", type: "boolean", defaultValue: "true", description: "Reply in the user's language when it differs from language." },
          { name: "responseStyle", type: '"concise" | "balanced" | "detailed"', description: "How long answers should be." },
          { name: "responseFormat", type: '"markdown" | "plain"', description: "Whether answers may use Markdown." },
          { name: "maxResponseWords", type: "number", description: "A soft limit, told to the model." },
          { name: "personality", type: "string", description: "A short description of the assistant's character." },
          { name: "communicationStyle", type: "string", description: "Free-form guidance on how to write." },
          { name: "expertise", type: "string[]", description: "Topics the assistant knows well." },
          { name: "rules", type: "string[]", description: "Rules the model should follow." },
          { name: "allowedActions", type: "string[]", description: "What the assistant may do." },
          { name: "prohibitedActions", type: "string[]", description: "What it must never do." },
          { name: "safety", type: "string[]", description: "Extra safety guidance." },
          { name: "explainActions", type: "boolean", defaultValue: "false", description: "Mention which actions were taken (never private reasoning)." },
          { name: "fallbackMessage", type: "string", description: "Shown when a run ends without an answer, for example after a budget runs out." },
        ]}
      />
      <Callout kind="note">
        Behavior settings are instructions to the model, so they guide it but cannot force it. Anything that must hold, such as who may cancel an order, belongs
        in code: <Link to="/guides/tools/#permissions">tool permissions</Link>.
      </Callout>

      <H3 id="limits">limits</H3>
      <PropTable
        label="Limits"
        rows={[
          { name: "maxSteps", type: "number", defaultValue: "8", description: "Model calls per run. The last step hides the tools, so the model must answer." },
          { name: "maxToolCalls", type: "number", defaultValue: "16", description: "Tool calls per run." },
          { name: "maxDurationMs", type: "number", defaultValue: "120000", description: "Time budget per run." },
          { name: "maxTokens", type: "number", defaultValue: "unlimited", description: "Input plus output tokens across all steps of a run." },
          { name: "maxConcurrentTools", type: "number", defaultValue: "4", description: "Tool calls run at the same time within one step." },
          { name: "maxConcurrentRuns", type: "number", defaultValue: "100", description: "Runs at the same time per assistant. Extra runs fail fast with OVERLOADED instead of queueing." },
          { name: "maxInputChars", type: "number", defaultValue: "16000", description: "Longest accepted user message." },
          { name: "maxToolResultChars", type: "number", defaultValue: "16000", description: "Tool results are cut to this length before the model sees them." },
          { name: "toolTimeoutMs", type: "number", defaultValue: "30000", description: "Default time limit per tool call." },
          { name: "maxDepth", type: "number", defaultValue: "3", description: "How deeply assistants may call other assistants." },
        ]}
      />
      <p>
        The step, tool-call and token budgets end a run gently: the model is asked to answer without tools, or the run ends with your{" "}
        <code>fallbackMessage</code> and the finish reason <code>budget_exceeded</code>. The time budget is different: a run that takes longer than{" "}
        <code>maxDurationMs</code> stops with an <code>EXECUTION_TIMEOUT</code> error.
      </p>

      <H2 id="files-and-environment">Files and environment variables</H2>
      <p>
        <code>loadConfig()</code> builds a configuration from layers. Later layers win:
      </p>
      <ol>
        <li>
          <code>defaults</code> you pass in code
        </li>
        <li>
          config files (<code>.json</code>, <code>.js</code>, <code>.mjs</code>, <code>.cjs</code>), each of which may <code>extends</code> another
        </li>
        <li>
          <code>ASSISTKIT_*</code> environment variables
        </li>
        <li>
          <code>overrides</code> you pass in code
        </li>
      </ol>
      <CodeBlock title="assistant.json" lang="json" code={JSON_FILE} />
      <CodeBlock title="server.ts" code={LOAD} />
      <H3 id="placeholders">Placeholders in files</H3>
      <p>
        <code>{"${NAME}"}</code> is replaced with an environment variable, and <code>{"${NAME:-fallback}"}</code> uses the fallback when it is not set. A missing
        variable without a fallback is an error, never an empty string, so a forgotten API key fails at startup instead of at the first message. A variable set to
        an empty string counts as missing.
      </p>
      <H3 id="environment-variables">Environment variable names</H3>
      <p>
        Start with <code>ASSISTKIT_</code>, separate levels with <code>__</code>, and write each name in capitals with underscores between words. Values{" "}
        <code>true</code>, <code>false</code>, numbers and JSON are converted.
      </p>
      <Table
        label="Environment variable examples"
        head={["Variable", "Sets"]}
        rows={[
          [<code key="v">ASSISTKIT_PROVIDER__MODEL=gpt-5</code>, <code key="s">provider.model</code>],
          [<code key="v">ASSISTKIT_PROVIDER__API_KEY=sk-…</code>, <code key="s">provider.apiKey</code>],
          [<code key="v">ASSISTKIT_LIMITS__MAX_STEPS=4</code>, <code key="s">limits.maxSteps</code>],
          [<code key="v">ASSISTKIT_UI__SUGGESTED_QUESTIONS=["Hi"]</code>, <code key="s">ui.suggestedQuestions</code>],
        ]}
      />
      <H3 id="merging">How layers merge</H3>
      <p>
        Plain objects merge key by key. Arrays, functions and objects with methods (a provider instance, a store, a logger) replace the earlier value whole. So
        passing <code>{"{ provider: myProvider }"}</code> in <code>overrides</code> replaces the provider from the file instead of mixing the two.
      </p>

      <H2 id="at-runtime">Changing settings at runtime</H2>
      <CodeBlock code={UPDATE} />
      <p>
        <code>updateConfig()</code> validates the merged result before switching, so a bad change is rejected and the old settings stay. Plugins and memory stores
        cannot change at runtime: create a new assistant for that.
      </p>
      <Callout kind="security">
        <code>getConfig()</code> replaces anything that looks like a secret (<code>apiKey</code>, <code>token</code>, <code>password</code>, <code>secret</code>,{" "}
        <code>authorization</code>, <code>cookie</code> and similar) with <code>[REDACTED]</code>. Browsers only ever get <code>getPublicConfig()</code>, which is
        built from an allowlist of fields, so a new secret setting cannot leak by accident.
      </Callout>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/providers/", title: "Model providers", text: "Every provider's options." },
          { to: "/guides/tools/", title: "Tools", text: "Let the model call your code." },
        ]}
      />
    </>
  );
}
