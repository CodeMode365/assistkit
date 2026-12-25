import { useState, type ReactNode } from "react";
import { ArchitectureMap } from "../../components/ArchitectureMap";
import { Callout, H2, NextSteps, Table } from "../../components/content";
import { InstallTabs } from "../../components/Tabs";
import { Link } from "../../router";

type Ui = "react" | "other" | "none";
type Database = "none" | "postgres" | "sqlite" | "redis" | "mongodb";
type Provider = "openai" | "anthropic" | "gemini" | "other";

const UI_OPTIONS: readonly { id: Ui; label: string }[] = [
  { id: "react", label: "React" },
  { id: "other", label: "Another framework, or none" },
  { id: "none", label: "No browser UI" },
];

const DATABASE_OPTIONS: readonly { id: Database; label: string; driver?: string }[] = [
  { id: "none", label: "Not yet (in memory)" },
  { id: "postgres", label: "PostgreSQL", driver: "pg" },
  { id: "sqlite", label: "SQLite" },
  { id: "redis", label: "Redis", driver: "ioredis" },
  { id: "mongodb", label: "MongoDB", driver: "mongodb" },
];

const PROVIDER_OPTIONS: readonly { id: Provider; label: string }[] = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "gemini", label: "Google Gemini" },
  { id: "other", label: "OpenRouter, Ollama or compatible" },
];

function Choice<T extends string>({ label, options, value, onChange }: { readonly label: string; readonly options: readonly { id: T; label: string }[]; readonly value: T; readonly onChange: (value: T) => void }): ReactNode {
  return (
    <fieldset className="group">
      <legend>{label}</legend>
      <div className="chips">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            className="chip"
            aria-pressed={value === option.id}
            onClick={() => {
              onChange(option.id);
            }}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function InstallPicker(): ReactNode {
  const [ui, setUi] = useState<Ui>("react");
  const [database, setDatabase] = useState<Database>("none");
  const [provider, setProvider] = useState<Provider>("openai");

  const server = ["@assistkit/server", "@assistkit/providers", "zod"];
  if (provider === "anthropic") server.push("@anthropic-ai/sdk");
  if (database !== "none") {
    server.push("@assistkit/memory");
    const driver = DATABASE_OPTIONS.find((option) => option.id === database)?.driver;
    if (driver) server.push(driver);
  }
  const browser = ui === "react" ? "@assistkit/react" : ui === "other" ? "@assistkit/client" : undefined;

  return (
    <div className="demo install-picker">
      <div className="lab-controls">
        <Choice label="Your interface" options={UI_OPTIONS} value={ui} onChange={setUi} />
        <Choice label="Where conversations are saved" options={DATABASE_OPTIONS} value={database} onChange={setDatabase} />
        <Choice label="Your model provider" options={PROVIDER_OPTIONS} value={provider} onChange={setProvider} />
      </div>
      <div className="lab-stack">
        <p className="lab-summary">On your server:</p>
        <InstallTabs packages={server.join(" ")} />
        {database === "sqlite" ? (
          <p className="muted">
            SQLite needs no extra package on Node 22: use the built-in <code>node:sqlite</code>, or install <code>better-sqlite3</code>.
          </p>
        ) : null}
        {database === "redis" ? (
          <p className="muted">
            The <code>redis</code> package works too, instead of <code>ioredis</code>.
          </p>
        ) : null}
        {browser ? (
          <>
            <p className="lab-summary">In your frontend:</p>
            <InstallTabs packages={browser} />
          </>
        ) : null}
      </div>
    </div>
  );
}

export function Packages(): ReactNode {
  return (
    <>
      <Callout kind="plain">
        AssistKit is split into small packages so the browser never downloads server code, and your server only loads the database driver it uses.
      </Callout>

      <H2 id="what-to-install">What to install</H2>
      <p>Pick what your project uses. The commands update as you choose.</p>
      <InstallPicker />

      <H2 id="overview">The seven packages</H2>
      <Table
        label="Packages"
        head={["Package", "Runs on", "What it does", "Guide"]}
        rows={[
          [<code key="p">@assistkit/server</code>, "Server", "The assistant: settings, the model loop, tools, approvals, memory, and the HTTP handler.", <Link key="g" to="/guides/configuration/">Configuration</Link>],
          [<code key="p">@assistkit/providers</code>, "Server", "Adapters for OpenAI, Anthropic, Gemini, OpenRouter, Ollama and OpenAI-compatible APIs.", <Link key="g" to="/guides/providers/">Providers</Link>],
          [<code key="p">@assistkit/memory</code>, "Server", "Conversation and memory stores for PostgreSQL, SQLite, Redis and MongoDB. You pass your own database client.", <Link key="g" to="/guides/memory/">Memory</Link>],
          [<code key="p">@assistkit/knowledge</code>, "Server", "Answers from documents: reads files, indexes them in memory or pgvector, and handles chat uploads.", <Link key="g" to="/guides/documents/">Documents</Link>],
          [<code key="p">@assistkit/react</code>, "Browser", "The chat widget, its building blocks, hooks and theming.", <Link key="g" to="/guides/react/">React UI</Link>],
          [<code key="p">@assistkit/client</code>, "Browser", "A small HTTP and streaming client and a chat state store, for any framework.", <Link key="g" to="/guides/browser-client/">Browser client</Link>],
          [<code key="p">@assistkit/core</code>, "Both", "Shared types, errors, the wire protocol and the mock provider. Installed for you by the others.", <Link key="g" to="/guides/testing/">Testing</Link>],
        ]}
      />

      <H2 id="how-they-fit">How they fit together</H2>
      <ArchitectureMap />

      <H2 id="entry-points">Entry points</H2>
      <p>Some packages have more than one import path, so you load only what you use.</p>
      <Table
        label="Import paths"
        head={["Import", "Contains"]}
        rows={[
          [<code key="i">@assistkit/server</code>, "createAssistant, createTool, definePlugin, loadConfig, the in-memory store, and everything from core."],
          [<code key="i">@assistkit/server/http</code>, "createAssistantHandler, for frameworks built on Request and Response (Next.js, Hono, Cloudflare Workers)."],
          [<code key="i">@assistkit/server/node</code>, "createNodeHandler and toNodeHandler, for Node's http module, Express and Fastify."],
          [<code key="i">@assistkit/server/testing</code>, "Contract test suites for your own stores."],
          [<code key="i">@assistkit/providers</code>, "createProvider and every adapter. Each also has its own path, such as @assistkit/providers/openai."],
          [<code key="i">@assistkit/knowledge/testing</code>, "The contract test suite for your own document store."],
          [<code key="i">@assistkit/react/styles.css</code>, "The widget's styles. Import once."],
          [<code key="i">@assistkit/core/testing</code>, "createMockProvider, for tests without a model."],
        ]}
      />

      <H2 id="requirements">Requirements</H2>
      <ul>
        <li>Node.js 22 or newer for the server packages; 22.16 or newer for <code>@assistkit/knowledge</code>.</li>
        <li>
          <code>zod</code> 4 on the server, for tool and settings schemas.
        </li>
        <li>React 18.2 or newer for <code>@assistkit/react</code>.</li>
        <li>
          <code>@anthropic-ai/sdk</code> only if you use Anthropic.
        </li>
        <li>
          <code>pdfjs-dist</code> 6 only if <code>@assistkit/knowledge</code> reads PDF files.
        </li>
        <li>Every package ships ES modules, CommonJS and TypeScript types.</li>
      </ul>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/quickstart/", title: "Quickstart", text: "Put the packages together in ten minutes." },
          { to: "/reference/api/", title: "API index", text: "Every export of every package." },
        ]}
      />
    </>
  );
}
