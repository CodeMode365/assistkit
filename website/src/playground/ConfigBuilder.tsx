import { useId, useState, type ReactNode } from "react";
import { configFromEnv, interpolateEnv, isAssistantError, mergeConfig, redactSecrets, validateAssistantConfig, type ConfigLayer } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { Tabs } from "../components/Tabs";

type ProviderType = "openai" | "anthropic" | "gemini" | "openrouter" | "ollama" | "openai-compatible";

const PROVIDERS: readonly { readonly type: ProviderType; readonly model: string; readonly keyVar: string | undefined }[] = [
  { type: "openai", model: "gpt-5-mini", keyVar: "OPENAI_API_KEY" },
  { type: "anthropic", model: "claude-sonnet-5-5", keyVar: "ANTHROPIC_API_KEY" },
  { type: "gemini", model: "gemini-2.5-flash", keyVar: "GEMINI_API_KEY" },
  { type: "openrouter", model: "anthropic/claude-sonnet-5-5", keyVar: "OPENROUTER_API_KEY" },
  { type: "ollama", model: "llama3.2", keyVar: undefined },
  { type: "openai-compatible", model: "my-model", keyVar: undefined },
];

interface Form {
  readonly name: string;
  readonly provider: ProviderType;
  readonly model: string;
  readonly temperature: string;
  readonly instructions: string;
  readonly tone: string;
  readonly responseStyle: "" | "concise" | "balanced" | "detailed";
  readonly maxSteps: string;
  readonly maxMessages: string;
  readonly title: string;
  readonly welcomeMessage: string;
  readonly theme: "auto" | "light" | "dark";
  readonly logoUrl: string;
  readonly typo: boolean;
  readonly env: string;
}

const INITIAL: Form = {
  name: "Acme support",
  provider: "openai",
  model: "gpt-5-mini",
  temperature: "0.3",
  instructions: "You help Acme customers with orders and returns.",
  tone: "friendly",
  responseStyle: "concise",
  maxSteps: "6",
  maxMessages: "50",
  title: "Acme help",
  welcomeMessage: "Hi! How can I help?",
  theme: "auto",
  logoUrl: "",
  typo: false,
  env: "ASSISTKIT_LIMITS__MAX_STEPS=4",
};

const MISTAKES: readonly { readonly label: string; readonly patch: Partial<Form> }[] = [
  { label: "Temperature 3", patch: { temperature: "3" } },
  { label: "Empty name", patch: { name: "" } },
  { label: "Zero steps", patch: { maxSteps: "0" } },
  { label: "A javascript: logo", patch: { logoUrl: "javascript:alert(1)" } },
  { label: "Misspelled setting", patch: { typo: true } },
  { label: "Missing variable", patch: { env: "", provider: "openai" } },
];

/** A pretend environment: the builder resolves ${VAR} placeholders against it. */
const FAKE_SECRETS: Readonly<Record<string, string>> = { OPENAI_API_KEY: "sk-demo-1234", ANTHROPIC_API_KEY: "sk-ant-demo", GEMINI_API_KEY: "demo", OPENROUTER_API_KEY: "sk-or-demo" };

function numberOr(text: string): number | string | undefined {
  if (text.trim() === "") return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : text;
}

function clean<T extends Record<string, unknown>>(object: T): Partial<T> {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined && value !== "")) as Partial<T>;
}

/** The settings as they would appear in an assistant.json file. */
function fileLayer(form: Form): ConfigLayer {
  const provider = PROVIDERS.find((item) => item.type === form.provider);
  return clean({
    name: form.name,
    provider: clean({
      type: form.provider,
      model: form.model,
      apiKey: provider?.keyVar === undefined ? undefined : `\${${provider.keyVar}}`,
      baseURL: form.provider === "openai-compatible" ? "http://localhost:8000/v1" : undefined,
      temperature: numberOr(form.temperature),
    }),
    [form.typo ? "instruction" : "instructions"]: form.instructions,
    behavior: clean({ tone: form.tone, responseStyle: form.responseStyle }),
    limits: clean({ maxSteps: numberOr(form.maxSteps) }),
    memory: clean({ maxMessages: numberOr(form.maxMessages) }),
    ui: clean({ title: form.title, welcomeMessage: form.welcomeMessage, theme: form.theme, logoUrl: form.logoUrl }),
  });
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) env[match[1]] = match[2].trim();
  }
  return env;
}

interface Outcome {
  readonly config: unknown;
  readonly issues: readonly { readonly path: string; readonly message: string }[];
  readonly fatal: string | undefined;
}

/** The same steps loadConfig() and createAssistant() run: interpolate, layer, validate. */
function evaluate(form: Form): Outcome {
  // An empty box means an empty environment, so ${OPENAI_API_KEY} has nothing to resolve to.
  const env: Record<string, string> = form.env.trim() === "" ? {} : { ...FAKE_SECRETS, ...parseEnv(form.env) };
  let merged: unknown;
  try {
    merged = mergeConfig(interpolateEnv(fileLayer(form), env), configFromEnv(env));
  } catch (error) {
    return { config: undefined, issues: [], fatal: isAssistantError(error) ? error.message : String(error) };
  }
  try {
    validateAssistantConfig(merged);
    return { config: merged, issues: [], fatal: undefined };
  } catch (error) {
    const issues = isAssistantError(error) && Array.isArray(error.details["issues"]) ? (error.details["issues"] as Outcome["issues"]) : [];
    return { config: merged, issues, fatal: issues.length === 0 ? String(error) : undefined };
  }
}

function typescriptFor(form: Form): string {
  const provider = PROVIDERS.find((item) => item.type === form.provider);
  const lines = [
    'import { createAssistant } from "@assistkit/server";',
    "",
    "const assistant = createAssistant({",
    `  name: ${JSON.stringify(form.name)},`,
    `  provider: {`,
    `    type: ${JSON.stringify(form.provider)},`,
    `    model: ${JSON.stringify(form.model)},`,
    ...(provider?.keyVar === undefined ? [] : [`    apiKey: process.env.${provider.keyVar},`]),
    ...(form.provider === "openai-compatible" ? ['    baseURL: "http://localhost:8000/v1",'] : []),
    ...(form.temperature.trim() === "" ? [] : [`    temperature: ${form.temperature},`]),
    "  },",
    `  ${form.typo ? "instruction" : "instructions"}: ${JSON.stringify(form.instructions)},`,
    `  behavior: { tone: ${JSON.stringify(form.tone)}${form.responseStyle === "" ? "" : `, responseStyle: ${JSON.stringify(form.responseStyle)}`} },`,
    `  limits: { maxSteps: ${form.maxSteps || "8"} },`,
    `  memory: { maxMessages: ${form.maxMessages || "50"} },`,
    `  ui: {`,
    `    title: ${JSON.stringify(form.title)},`,
    `    welcomeMessage: ${JSON.stringify(form.welcomeMessage)},`,
    `    theme: ${JSON.stringify(form.theme)},`,
    ...(form.logoUrl === "" ? [] : [`    logoUrl: ${JSON.stringify(form.logoUrl)},`]),
    "  },",
    "});",
  ];
  return lines.join("\n");
}

const LOAD = `import { createAssistant, loadConfig } from "@assistkit/server";

// Reads the file, fills in \${VARS}, applies ASSISTKIT_* variables on top.
const config = await loadConfig({ files: ["assistant.json"] });
const assistant = createAssistant(config);`;

export default function ConfigBuilder(): ReactNode {
  const [form, setForm] = useState<Form>(INITIAL);
  const id = useId();
  const set = (patch: Partial<Form>): void => {
    setForm((current) => ({ ...current, ...patch }));
  };
  const outcome = evaluate(form);
  const valid = outcome.fatal === undefined && outcome.issues.length === 0;
  const field = (name: keyof Form): string => `${id}-${name}`;

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="field">
          <span className="field-label">Try a mistake</span>
          <div className="chips">
            {MISTAKES.map((mistake) => (
              <button
                key={mistake.label}
                type="button"
                className="chip"
                onClick={() => {
                  set(mistake.patch);
                }}
              >
                {mistake.label}
              </button>
            ))}
            <button
              type="button"
              className="chip"
              onClick={() => {
                setForm(INITIAL);
              }}
            >
              Reset
            </button>
          </div>
        </div>
        <label className="field" htmlFor={field("name")}>
          <span>Name</span>
          <input
            id={field("name")}
            type="text"
            value={form.name}
            onChange={(event) => {
              set({ name: event.target.value });
            }}
          />
        </label>
        <div className="field-row">
          <label className="field" htmlFor={field("provider")}>
            <span>Provider</span>
            <select
              id={field("provider")}
              value={form.provider}
              onChange={(event) => {
                const provider = PROVIDERS.find((item) => item.type === event.target.value);
                if (provider) set({ provider: provider.type, model: provider.model });
              }}
            >
              {PROVIDERS.map((provider) => (
                <option key={provider.type} value={provider.type}>
                  {provider.type}
                </option>
              ))}
            </select>
          </label>
          <label className="field" htmlFor={field("model")}>
            <span>Model</span>
            <input
              id={field("model")}
              type="text"
              value={form.model}
              onChange={(event) => {
                set({ model: event.target.value });
              }}
            />
          </label>
        </div>
        <label className="field" htmlFor={field("instructions")}>
          <span>Instructions</span>
          <textarea
            id={field("instructions")}
            rows={3}
            value={form.instructions}
            onChange={(event) => {
              set({ instructions: event.target.value });
            }}
          />
        </label>
        <div className="field-row">
          <label className="field" htmlFor={field("tone")}>
            <span>Tone</span>
            <select
              id={field("tone")}
              value={form.tone}
              onChange={(event) => {
                set({ tone: event.target.value });
              }}
            >
              <option value="friendly">friendly</option>
              <option value="professional">professional</option>
              <option value="playful">playful</option>
            </select>
          </label>
          <label className="field" htmlFor={field("responseStyle")}>
            <span>Response style</span>
            <select
              id={field("responseStyle")}
              value={form.responseStyle}
              onChange={(event) => {
                set({ responseStyle: event.target.value as Form["responseStyle"] });
              }}
            >
              <option value="concise">concise</option>
              <option value="balanced">balanced</option>
              <option value="detailed">detailed</option>
            </select>
          </label>
        </div>
        <div className="field-row">
          <label className="field" htmlFor={field("temperature")}>
            <span>Temperature</span>
            <input
              id={field("temperature")}
              type="text"
              inputMode="decimal"
              value={form.temperature}
              onChange={(event) => {
                set({ temperature: event.target.value });
              }}
            />
            <small>0 is focused, 2 is most random</small>
          </label>
          <label className="field" htmlFor={field("maxSteps")}>
            <span>Max steps per run</span>
            <input
              id={field("maxSteps")}
              type="text"
              inputMode="numeric"
              value={form.maxSteps}
              onChange={(event) => {
                set({ maxSteps: event.target.value });
              }}
            />
          </label>
        </div>
        <div className="field-row">
          <label className="field" htmlFor={field("title")}>
            <span>Chat window title</span>
            <input
              id={field("title")}
              type="text"
              value={form.title}
              onChange={(event) => {
                set({ title: event.target.value });
              }}
            />
          </label>
          <label className="field" htmlFor={field("theme")}>
            <span>Theme</span>
            <select
              id={field("theme")}
              value={form.theme}
              onChange={(event) => {
                set({ theme: event.target.value as Form["theme"] });
              }}
            >
              <option value="auto">auto (follow the system)</option>
              <option value="light">light</option>
              <option value="dark">dark</option>
            </select>
          </label>
        </div>
        <label className="field" htmlFor={field("env")}>
          <span>Environment variables</span>
          <textarea
            id={field("env")}
            rows={3}
            value={form.env}
            spellCheck={false}
            onChange={(event) => {
              set({ env: event.target.value });
            }}
          />
          <small>
            One <code>NAME=value</code> per line. <code>ASSISTKIT_</code> variables override the file; <code>__</code> separates levels. API keys are filled
            in with demo values unless you clear this box.
          </small>
        </label>
      </form>
      <div className="lab-output">
        <div className={valid ? "result result-ok" : "result result-bad"} role="status" aria-live="polite">
          {valid ? (
            <p className="result-title">Valid. createAssistant() would accept these settings.</p>
          ) : outcome.fatal !== undefined ? (
            <>
              <p className="result-title">loadConfig() would stop here</p>
              <p>{outcome.fatal}</p>
            </>
          ) : (
            <>
              <p className="result-title">
                createAssistant() would throw AssistantConfigurationError with {outcome.issues.length} problem{outcome.issues.length === 1 ? "" : "s"}:
              </p>
              <ul className="issue-list">
                {outcome.issues.map((issue) => (
                  <li key={`${issue.path}:${issue.message}`}>
                    <code>{issue.path === "" ? "(top level)" : issue.path}</code> {issue.message}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <Tabs
          label="Generated configuration"
          items={[
            { id: "ts", label: "In code", content: <CodeBlock title="assistant.ts" code={typescriptFor(form)} /> },
            {
              id: "json",
              label: "In a file",
              content: (
                <>
                  <CodeBlock title="assistant.json" lang="json" code={JSON.stringify(fileLayer(form), null, 2)} />
                  <CodeBlock title="server.ts" code={LOAD} />
                </>
              ),
            },
            {
              id: "result",
              label: "Final result",
              content: <CodeBlock title="assistant.getConfig(): after layering, secrets redacted" lang="json" code={JSON.stringify(outcome.config === undefined ? null : redactSecrets(outcome.config), null, 2)} />,
            },
          ]}
        />
      </div>
    </div>
  );
}
