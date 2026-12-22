import type { ReactNode } from "react";
import { CodeBlock } from "../components/CodeBlock";
import { Callout, Details, H2, Learn, NextSteps, Step, Steps, Term } from "../components/content";
import { InstallTabs, Tabs } from "../components/Tabs";
import { Link } from "../router";

const ENV = `
# .env  (never commit this file: add it to .gitignore)
OPENAI_API_KEY=sk-...
SESSION_SECRET=paste-64-random-characters-here
`;

const SECRET = `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`;

const ASSISTANT_OPENAI = `
// assistant.ts
import { z } from "zod";
import { createAssistant, createTool } from "@assistkit/server";

const getTime = createTool({
  name: "get_time",
  description: "Get the current time in a time zone, for example Europe/Paris",
  parameters: z.object({ timeZone: z.string() }),
  execute: ({ timeZone }) => new Date().toLocaleString("en-US", { timeZone }),
});

export const assistant = createAssistant({
  name: "My helper",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
  instructions: "You are a friendly helper. Keep answers short.",
  tools: [getTime],
  ui: {
    title: "Help",
    welcomeMessage: "Hi! How can I help?",
    suggestedQuestions: ["What time is it in Tokyo?"],
  },
});
`;

const ASSISTANT_ANTHROPIC = ASSISTANT_OPENAI.replace(
  'provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },',
  'provider: { type: "anthropic", model: "claude-sonnet-5-5", apiKey: process.env.ANTHROPIC_API_KEY },',
);

const ASSISTANT_OLLAMA = ASSISTANT_OPENAI.replace(
  'provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },',
  '// Runs on your computer. Install Ollama, then: ollama pull llama3.2\n  provider: { type: "ollama", model: "llama3.2" },',
);

const ASSISTANT_MOCK = `
// assistant.ts: no API key, scripted answers. Good for a first try and for tests.
import { createMockProvider } from "@assistkit/core/testing";
import { createAssistant } from "@assistkit/server";

export const assistant = createAssistant({
  name: "My helper",
  provider: createMockProvider(), // answers "Echo: <your message>"
  ui: { title: "Help", welcomeMessage: "Hi! I repeat what you say." },
});
`;

const TRY = `
// try.ts
import { assistant } from "./assistant.js";

await assistant.initialize();

const result = await assistant.chat({ message: "What time is it in Tokyo?" });
console.log(result.content);
`;

const EXPRESS = `
// server.ts
import express from "express";
import { createNodeHandler } from "@assistkit/server/node";
import { assistant } from "./assistant.js";

const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("Set SESSION_SECRET in .env");

await assistant.initialize();

const app = express();
app.use(createNodeHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } }));
app.listen(3000, () => console.log("Assistant API on http://localhost:3000/api/assistant"));
`;

const NEXT = `
// app/api/assistant/[...path]/route.ts
import { createAssistantHandler } from "@assistkit/server/http";
import { assistant } from "@/lib/assistant";

const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("Set SESSION_SECRET in .env");

const handler = createAssistantHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } });

export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };
export const dynamic = "force-dynamic";
`;

const HONO = `
// server.ts
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createAssistantHandler } from "@assistkit/server/http";
import { assistant } from "./assistant.js";

const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("Set SESSION_SECRET in .env");

await assistant.initialize();
const handler = createAssistantHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } });

const app = new Hono();
app.all("/api/assistant/*", (c) => handler(c.req.raw));
serve({ fetch: app.fetch, port: 3000 });
`;

const NODE_HTTP = `
// server.ts
import { createServer } from "node:http";
import { createNodeHandler } from "@assistkit/server/node";
import { assistant } from "./assistant.js";

const secret = process.env.SESSION_SECRET;
if (!secret) throw new Error("Set SESSION_SECRET in .env");

await assistant.initialize();
createServer(createNodeHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } })).listen(3000);
`;

const APP = `
// App.tsx
import { AssistantProvider, AssistantWidget } from "@assistkit/react";
import "@assistkit/react/styles.css";

export function App() {
  return (
    <AssistantProvider endpoint="/api/assistant">
      {/* ...the rest of your app... */}
      <AssistantWidget />
    </AssistantProvider>
  );
}
`;

const VITE_PROXY = `
// vite.config.ts: during development, send /api requests to the server on port 3000
import { defineConfig } from "vite";

export default defineConfig({
  server: { proxy: { "/api": "http://localhost:3000" } },
});
`;

export function Quickstart(): ReactNode {
  return (
    <>
      <Learn
        items={[
          "install AssistKit and keep your API key out of the browser",
          "create an assistant with one tool, and talk to it from a script",
          "put its HTTP API on your server, in the framework you already use",
          "add the chat window to a React page",
        ]}
      />

      <H2 id="before-you-start">Before you start</H2>
      <ul>
        <li>
          <strong>Node.js 22 or newer.</strong> Check with <code>node --version</code>.
        </li>
        <li>
          <strong>A server and a page.</strong> For example an Express server and a React app made with Vite, or a single Next.js app, which has both.
        </li>
        <li>
          <strong>An API key from a model provider</strong>, such as OpenAI or Anthropic. No key yet? Use the scripted mock model or a free local model with
          Ollama; step 3 shows both.
        </li>
      </ul>
      <Callout kind="plain">
        Your app has two halves. The <strong>server</strong> runs on your machine or in the cloud and holds secrets like API keys. The <strong>browser</strong> runs
        on the visitor's computer, where anyone can read the code. AssistKit has a package for each half, and the API key only ever lives on the server.
      </Callout>

      <H2 id="steps">Build it</H2>
      <Steps>
        <Step title="Install the packages">
          <p>On the server:</p>
          <InstallTabs packages="@assistkit/server @assistkit/providers zod" />
          <p>
            In the React app (the same project, if you use Next.js). <Term t="zod">Zod</Term> describes the shape of tool arguments.
          </p>
          <InstallTabs packages="@assistkit/react" />
          <p>
            Using Anthropic? Also install <code>@anthropic-ai/sdk</code>, which the Anthropic adapter is built on.
          </p>
        </Step>

        <Step title="Put your secrets in an environment file">
          <CodeBlock lang="sh" title=".env" code={ENV} />
          <p>
            <code>SESSION_SECRET</code> signs the tokens that keep each visitor's conversations private. Generate one with:
          </p>
          <CodeBlock lang="sh" code={SECRET} />
          <Callout kind="security">
            Never put an API key in browser code, including environment variables your bundler exposes to the page (<code>VITE_*</code>,{" "}
            <code>NEXT_PUBLIC_*</code>). Anyone could read it and spend your money.
          </Callout>
        </Step>

        <Step title="Create the assistant">
          <p>
            One object describes everything: which <Term t="model">model</Term> to use, what the assistant should do, and which <Term t="tool">tools</Term> it
            may call. Pick your provider:
          </p>
          <Tabs
            group="provider"
            label="Model provider"
            items={[
              { id: "openai", label: "OpenAI", content: <CodeBlock title="assistant.ts" code={ASSISTANT_OPENAI} mark={[14]} /> },
              { id: "anthropic", label: "Anthropic", content: <CodeBlock title="assistant.ts" code={ASSISTANT_ANTHROPIC} mark={[14]} /> },
              { id: "ollama", label: "Ollama (local, free)", content: <CodeBlock title="assistant.ts" code={ASSISTANT_OLLAMA} mark={[14, 15]} /> },
              { id: "mock", label: "No key (mock)", content: <CodeBlock title="assistant.ts" code={ASSISTANT_MOCK} /> },
            ]}
          />
          <p>
            The tool is an ordinary function. The model cannot run it directly: it can only ask, and AssistKit checks the arguments against the{" "}
            <code>parameters</code> schema before calling <code>execute</code>.
          </p>
        </Step>

        <Step title="Talk to it from a script">
          <p>Before building any interface, check that the assistant answers:</p>
          <CodeBlock title="try.ts" code={TRY} />
          <CodeBlock lang="sh" code="node --env-file=.env try.ts" />
          <p>
            Node.js 22.18 and newer run TypeScript files directly. On an older version, use <code>npx tsx --env-file=.env try.ts</code>. You should see the
            time in Tokyo: the model asked for <code>get_time</code>, your function ran, and the model wrote the answer from its result.
          </p>
        </Step>

        <Step title="Put the API on your server">
          <p>
            The <Term t="handler">handler</Term> turns the assistant into a set of HTTP endpoints that the chat window calls. Pick your framework:
          </p>
          <Tabs
            group="framework"
            label="Web framework"
            items={[
              { id: "express", label: "Express", content: <CodeBlock title="server.ts" code={EXPRESS} mark={[12]} /> },
              { id: "next", label: "Next.js", content: <CodeBlock title="app/api/assistant/[...path]/route.ts" code={NEXT} mark={[8]} /> },
              { id: "hono", label: "Hono", content: <CodeBlock title="server.ts" code={HONO} mark={[11, 14]} /> },
              { id: "node", label: "node:http", content: <CodeBlock title="server.ts" code={NODE_HTTP} mark={[10]} /> },
            ]}
          />
          <p>
            <code>anonymous</code> lets visitors without an account chat. Each one gets a signed <Term t="session">session</Term> token, so they only ever see
            their own conversations. When your app has logins, use <Link to="/guides/identity-and-security/#authenticate">authenticate</Link> instead.
          </p>
          <p>
            Check it works: open <code>http://localhost:3000/api/assistant/health</code>. You should see <code>{'{"status":"ok","ready":true}'}</code>.
          </p>
        </Step>

        <Step title="Add the chat window">
          <CodeBlock title="App.tsx" lang="tsx" code={APP} mark={[7, 9]} />
          <p>
            The widget is a round button in the corner that opens the chat. Its title, welcome message and suggestions come from the <code>ui</code> settings
            on the server, so you can change them without touching the page.
          </p>
          <Details summary="My React app runs on a different port than the server (Vite)">
            <p>
              Let the Vite dev server forward <code>/api</code> requests, so the page and the API look like one site:
            </p>
            <CodeBlock title="vite.config.ts" code={VITE_PROXY} />
            <p>
              In production, serve both from one domain, or see <Link to="/guides/http-api/#cors">CORS</Link> for separate domains.
            </p>
          </Details>
        </Step>

        <Step title="Try it">
          <p>Start the server and the app, open the page, and click the button in the corner. Then:</p>
          <ul>
            <li>Ask “What time is it in Tokyo?” and watch the answer stream in.</li>
            <li>Reload the page: the conversation is still there.</li>
            <li>Open your browser's developer tools, Network tab, and look at the request to <code>/chat/stream</code>.</li>
          </ul>
        </Step>
      </Steps>

      <Callout kind="tip" title="Want to see it without installing anything?">
        The <Link to="/playground/">playground</Link> runs this same setup in your browser.
      </Callout>

      <H2 id="if-something-goes-wrong">If something goes wrong</H2>
      <Details summary={<>Error: provider.type "openai" needs the @assistkit/providers package</>}>
        <p>
          Install it on the server: <code>npm install @assistkit/providers</code>. AssistKit loads it only when your config uses a provider{" "}
          <code>type</code>.
        </p>
      </Details>
      <Details summary="Error: Session secrets must be strings of at least 32 characters">
        <p>
          <code>SESSION_SECRET</code> is missing or too short. Generate one with the command in step 2, and make sure the server loads your <code>.env</code>{" "}
          file (for example with <code>node --env-file=.env</code>).
        </p>
      </Details>
      <Details summary="The chat says the assistant is unavailable, or requests return 404">
        <p>
          The <code>endpoint</code> on the page and the <code>basePath</code> on the server must match. Open <code>/api/assistant/health</code> in the browser:
          if that is a 404, the handler is not mounted at that path.
        </p>
      </Details>
      <Details summary="The model answers with an authentication error">
        <p>
          The API key is wrong or not loaded. AssistKit does not show provider errors to visitors; check the server's logs, or set a{" "}
          <Link to="/guides/plugins-and-hooks/#logging">logger</Link> to see them.
        </p>
      </Details>
      <p>
        More in <Link to="/reference/faq/">FAQ and troubleshooting</Link>.
      </p>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/concepts/", title: "Core concepts", text: "Understand what just happened: runs, steps, tools and identity." },
          { to: "/guides/tools/", title: "Tools", text: "Give the assistant access to your data, safely." },
          { to: "/guides/memory/#stores", title: "Save conversations", text: "Swap the in-memory store for your database before going live." },
          { to: "/guides/production/", title: "Going to production", text: "The checklist for real users." },
        ]}
      />
    </>
  );
}
