import { useId, useState, type ReactNode } from "react";
import { CodeBlock } from "../components/CodeBlock";
import { Tabs } from "../components/Tabs";

interface ProviderInfo {
  readonly type: string;
  readonly label: string;
  readonly factory: string;
  readonly model: string;
  readonly keyVar: string;
  /** "required", "optional" or "none". */
  readonly key: "required" | "optional" | "none";
  readonly defaultBaseURL: string | undefined;
  readonly note: string;
}

const PROVIDERS: readonly ProviderInfo[] = [
  {
    type: "openai",
    label: "OpenAI",
    factory: "openai",
    model: "gpt-5-mini",
    keyVar: "OPENAI_API_KEY",
    key: "required",
    defaultBaseURL: "https://api.openai.com/v1",
    note: "Get a key at platform.openai.com.",
  },
  {
    type: "anthropic",
    label: "Anthropic",
    factory: "anthropic",
    model: "claude-sonnet-5-5",
    keyVar: "ANTHROPIC_API_KEY",
    key: "optional",
    defaultBaseURL: undefined,
    note: "Also install the official SDK: npm install @anthropic-ai/sdk. Without apiKey, the SDK reads ANTHROPIC_API_KEY itself.",
  },
  {
    type: "gemini",
    label: "Google Gemini",
    factory: "gemini",
    model: "gemini-2.5-flash",
    keyVar: "GEMINI_API_KEY",
    key: "required",
    defaultBaseURL: "https://generativelanguage.googleapis.com/v1beta",
    note: "Get a key in Google AI Studio.",
  },
  {
    type: "openrouter",
    label: "OpenRouter",
    factory: "openrouter",
    model: "anthropic/claude-sonnet-5-5",
    keyVar: "OPENROUTER_API_KEY",
    key: "required",
    defaultBaseURL: "https://openrouter.ai/api/v1",
    note: "One key for models from many vendors. Model ids look like vendor/model.",
  },
  {
    type: "ollama",
    label: "Ollama (local)",
    factory: "ollama",
    model: "llama3.2",
    keyVar: "",
    key: "none",
    defaultBaseURL: "http://localhost:11434/v1",
    note: "Free and private: the model runs on your computer. Install Ollama, then run: ollama pull llama3.2",
  },
  {
    type: "openai-compatible",
    label: "Other (OpenAI-compatible)",
    factory: "openaiCompatible",
    model: "my-model",
    keyVar: "LLM_API_KEY",
    key: "optional",
    defaultBaseURL: undefined,
    note: "For vLLM, LM Studio, Groq, Together and any server that speaks the OpenAI chat API. baseURL is required.",
  },
];

interface Form {
  readonly type: string;
  readonly model: string;
  readonly keyVar: string;
  readonly baseURL: string;
  readonly temperature: string;
  readonly timeoutMs: string;
  readonly maxAttempts: string;
}

function initialFor(provider: ProviderInfo): Form {
  return {
    type: provider.type,
    model: provider.model,
    keyVar: provider.keyVar,
    baseURL: provider.type === "openai-compatible" ? "http://localhost:8000/v1" : "",
    temperature: "",
    timeoutMs: "",
    maxAttempts: "",
  };
}

const FIRST = PROVIDERS[0] as ProviderInfo;

function infoFor(type: string): ProviderInfo {
  return PROVIDERS.find((provider) => provider.type === type) ?? FIRST;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

type Field = readonly [key: string, code: string, json: unknown];

/** The settings the form produces, as [name, TypeScript source, JSON value] triples. */
function fieldsOf(form: Form, info: ProviderInfo, forFile: boolean): Field[] {
  const fields: Field[] = [["model", quote(form.model), form.model]];
  if (info.key !== "none" && form.keyVar.trim() !== "") {
    const name = form.keyVar.trim();
    fields.push(["apiKey", `process.env.${name}`, forFile ? `\${${name}}` : name]);
  }
  if (form.baseURL.trim() !== "") fields.push(["baseURL", quote(form.baseURL.trim()), form.baseURL.trim()]);
  if (info.type === "openai-compatible") fields.push(["name", quote("my-llm"), "my-llm"]);
  const temperature = Number(form.temperature);
  if (form.temperature.trim() !== "" && Number.isFinite(temperature)) fields.push(["temperature", String(temperature), temperature]);
  const timeout = Number(form.timeoutMs);
  if (form.timeoutMs.trim() !== "" && Number.isFinite(timeout)) fields.push(["timeoutMs", String(timeout), timeout]);
  const attempts = Number(form.maxAttempts);
  if (form.maxAttempts.trim() !== "" && Number.isInteger(attempts)) fields.push(["retry", `{ maxAttempts: ${attempts} }`, { maxAttempts: attempts }]);
  return fields;
}

function configCode(form: Form, info: ProviderInfo): string {
  const fields = fieldsOf(form, info, false);
  const body = [`type: ${quote(info.type)}`, ...fields.map(([key, code]) => `${key}: ${code}`)].join(",\n    ");
  return `import { createAssistant } from "@assistkit/server";

const assistant = createAssistant({
  name: "Helper",
  provider: {
    ${body},
  },
});
`;
}

function instanceCode(form: Form, info: ProviderInfo): string {
  // Runtime keys (temperature and friends) are request defaults, so they move to generation.
  const fields = fieldsOf(form, info, false);
  const adapter = fields.filter(([key]) => key !== "temperature");
  const temperature = fields.find(([key]) => key === "temperature");
  const body = adapter.map(([key, code]) => `${key}: ${code}`).join(",\n    ");
  return `import { createAssistant } from "@assistkit/server";
import { ${info.factory} } from "@assistkit/providers/${info.type}";

const assistant = createAssistant({
  name: "Helper",
  provider: ${info.factory}({
    ${body},
  }),${temperature ? `\n  generation: { temperature: ${temperature[1]} },` : ""}
});
`;
}

function fileCode(form: Form, info: ProviderInfo): string {
  const provider: Record<string, unknown> = { type: info.type };
  for (const [key, , json] of fieldsOf(form, info, true)) provider[key] = json;
  return JSON.stringify({ name: "Helper", provider }, null, 2);
}

function envFileCode(form: Form, info: ProviderInfo): string {
  if (info.key === "none" || form.keyVar.trim() === "") return "# No API key needed";
  return `# Never commit this file. Add .env to .gitignore.\n${form.keyVar.trim()}=paste-your-key-here`;
}

function envOnlyCode(form: Form, info: ProviderInfo): string {
  const lines = [`ASSISTKIT_PROVIDER__TYPE=${info.type}`, `ASSISTKIT_PROVIDER__MODEL=${form.model}`];
  if (info.key !== "none" && form.keyVar.trim() !== "") lines.push("ASSISTKIT_PROVIDER__API_KEY=paste-your-key-here");
  if (form.baseURL.trim() !== "") lines.push(`ASSISTKIT_PROVIDER__BASE_URL=${form.baseURL.trim()}`);
  if (form.temperature.trim() !== "") lines.push(`ASSISTKIT_PROVIDER__TEMPERATURE=${form.temperature.trim()}`);
  if (form.timeoutMs.trim() !== "") lines.push(`ASSISTKIT_PROVIDER__TIMEOUT_MS=${form.timeoutMs.trim()}`);
  if (form.maxAttempts.trim() !== "") lines.push(`ASSISTKIT_PROVIDER__RETRY__MAX_ATTEMPTS=${form.maxAttempts.trim()}`);
  return lines.join("\n");
}

interface Check {
  readonly ok: boolean;
  readonly text: string;
}

function checksFor(form: Form, info: ProviderInfo): Check[] {
  const checks: Check[] = [];
  if (form.model.trim() === "") checks.push({ ok: false, text: "provider.model is required." });
  if (info.key === "required" && form.keyVar.trim() === "") checks.push({ ok: false, text: `${info.label} needs an API key. Name the environment variable that holds it.` });
  if (form.keyVar.trim() !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(form.keyVar.trim())) {
    checks.push({ ok: false, text: "An environment variable name uses only letters, digits and underscores." });
  }
  if (info.type === "openai-compatible" && form.baseURL.trim() === "") checks.push({ ok: false, text: "openai-compatible has no default address: set baseURL." });
  if (form.baseURL.trim() !== "") {
    try {
      const url = new URL(form.baseURL.trim());
      if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        checks.push({ ok: false, text: "This baseURL uses plain http on another machine, so your API key would travel unencrypted. Use https." });
      }
    } catch {
      checks.push({ ok: false, text: "baseURL is not a full URL, for example https://my-gateway.example.com/v1" });
    }
  }
  const temperature = Number(form.temperature);
  if (form.temperature.trim() !== "" && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    checks.push({ ok: false, text: "temperature must be a number from 0 to 2." });
  }
  const timeout = Number(form.timeoutMs);
  if (form.timeoutMs.trim() !== "" && (!Number.isInteger(timeout) || timeout <= 0)) checks.push({ ok: false, text: "timeoutMs must be a whole number of milliseconds." });
  const attempts = Number(form.maxAttempts);
  if (form.maxAttempts.trim() !== "" && (!Number.isInteger(attempts) || attempts < 1)) checks.push({ ok: false, text: "retry.maxAttempts must be 1 or more (1 means no retries)." });
  checks.push({ ok: true, text: info.note });
  return checks;
}

/** Builds a provider setting for each supported vendor and shows it in every form AssistKit accepts. */
export default function ProviderPicker(): ReactNode {
  const [form, setForm] = useState<Form>(() => initialFor(FIRST));
  const id = useId();
  const info = infoFor(form.type);
  const set = (patch: Partial<Form>): void => {
    setForm((current) => ({ ...current, ...patch }));
  };
  const checks = checksFor(form, info);
  const problems = checks.filter((check) => !check.ok);
  const field = (name: string): string => `${id}-${name}`;

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <fieldset className="field">
          <legend className="field-label">Provider</legend>
          <div className="chips">
            {PROVIDERS.map((provider) => (
              <button
                key={provider.type}
                type="button"
                className="chip"
                aria-pressed={provider.type === form.type}
                onClick={() => {
                  setForm(initialFor(provider));
                }}
              >
                {provider.label}
              </button>
            ))}
          </div>
        </fieldset>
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
          <small>The model id from your provider's list of models.</small>
        </label>
        {info.key !== "none" && (
          <label className="field" htmlFor={field("key")}>
            <span>Environment variable with the API key{info.key === "optional" ? " (optional)" : ""}</span>
            <input
              id={field("key")}
              type="text"
              spellCheck={false}
              value={form.keyVar}
              onChange={(event) => {
                set({ keyVar: event.target.value });
              }}
            />
            <small>The key itself never goes in your code. Only its variable name does.</small>
          </label>
        )}
        <label className="field" htmlFor={field("base")}>
          <span>Address (baseURL){info.type === "openai-compatible" ? "" : " (optional)"}</span>
          <input
            id={field("base")}
            type="text"
            spellCheck={false}
            placeholder={info.defaultBaseURL ?? "the SDK's default"}
            value={form.baseURL}
            onChange={(event) => {
              set({ baseURL: event.target.value });
            }}
          />
          <small>Leave empty for the default. Set it for a proxy, a gateway or a self-hosted server.</small>
        </label>
        <div className="field-row">
          <label className="field" htmlFor={field("temperature")}>
            <span>Temperature</span>
            <input
              id={field("temperature")}
              type="text"
              inputMode="decimal"
              placeholder="model default"
              value={form.temperature}
              onChange={(event) => {
                set({ temperature: event.target.value });
              }}
            />
          </label>
          <label className="field" htmlFor={field("timeout")}>
            <span>Timeout (ms)</span>
            <input
              id={field("timeout")}
              type="text"
              inputMode="numeric"
              placeholder="60000"
              value={form.timeoutMs}
              onChange={(event) => {
                set({ timeoutMs: event.target.value });
              }}
            />
          </label>
          <label className="field" htmlFor={field("attempts")}>
            <span>Attempts</span>
            <input
              id={field("attempts")}
              type="text"
              inputMode="numeric"
              placeholder="3"
              value={form.maxAttempts}
              onChange={(event) => {
                set({ maxAttempts: event.target.value });
              }}
            />
          </label>
        </div>
      </form>
      <div className="lab-output">
        <div className={problems.length === 0 ? "result result-ok" : "result result-bad"} role="status" aria-live="polite">
          {problems.length === 0 ? <p className="result-title">Ready to use.</p> : <p className="result-title">Fix before you start the server:</p>}
          <ul className="issue-list">
            {checks.map((check) => (
              <li key={check.text}>{check.text}</li>
            ))}
          </ul>
        </div>
        <Tabs
          label="Provider setting"
          group="provider-form"
          items={[
            { id: "config", label: "Config object", content: <CodeBlock title="server.ts" code={configCode(form, info)} /> },
            { id: "instance", label: "Adapter instance", content: <CodeBlock title="server.ts" code={instanceCode(form, info)} /> },
            {
              id: "file",
              label: "Config file",
              content: (
                <>
                  <CodeBlock title="assistant.json" lang="json" code={fileCode(form, info)} />
                  <CodeBlock title=".env" lang="sh" code={envFileCode(form, info)} />
                </>
              ),
            },
            { id: "env", label: "Only variables", content: <CodeBlock title=".env (with loadConfig)" lang="sh" code={envOnlyCode(form, info)} /> },
          ]}
        />
      </div>
    </div>
  );
}
