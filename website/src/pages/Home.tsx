import type { ReactNode } from "react";
import { ArchitectureMap } from "../components/ArchitectureMap";
import { CodeBlock } from "../components/CodeBlock";
import { H2, NextSteps, Term } from "../components/content";
import { Demo } from "../components/Demo";
import { Tabs } from "../components/Tabs";
import { Link } from "../router";

const loadHero = () => import("../playground/HeroDemo");

const SERVER = `
import { z } from "zod";
import { createAssistant, createTool } from "@assistkit/server";
import { createNodeHandler } from "@assistkit/server/node";
import express from "express";
import { orders } from "./orders.js"; // your own data access

const getOrder = createTool({
  name: "get_order",
  description: "Look up an order by its id",
  parameters: z.object({ orderId: z.string() }),
  execute: ({ orderId }, ctx) => orders.find(orderId, { userId: ctx.scope.userId }),
});

const assistant = createAssistant({
  name: "Acme support",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
  instructions: "You help Acme customers with their orders.",
  tools: [getOrder],
});
await assistant.initialize();

const app = express();
// Visitors without an account get a signed session token, so their chats stay theirs.
const secret = process.env.SESSION_SECRET; // 32 or more random characters
if (!secret) throw new Error("Set SESSION_SECRET");
app.use(createNodeHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } }));
app.listen(3000);
`;

const CLIENT = `
import { AssistantProvider, AssistantWidget } from "@assistkit/react";
import "@assistkit/react/styles.css";

export function App() {
  return (
    <AssistantProvider endpoint="/api/assistant">
      <AssistantWidget />
    </AssistantProvider>
  );
}
`;

export function Home(): ReactNode {
  return (
    <>
      <section className="hero" aria-labelledby="page-title">
        <div>
          <h1 id="page-title" tabIndex={-1}>
            Add an AI assistant to your app
          </h1>
          <p className="hero-lead">
            AssistKit is a TypeScript SDK. Describe your assistant in one config object on the server, give it functions it may call, and put a chat window on your
            page with one React component. AssistKit handles the model, streaming, tools, approvals and saved conversations.
          </p>
          <div className="hero-actions">
            <Link to="/quickstart/" className="button">
              Start the quickstart
            </Link>
            <Link to="/playground/" className="button button-quiet">
              Open the playground
            </Link>
          </div>
          <CodeBlock lang="sh" code="npm install @assistkit/server @assistkit/providers @assistkit/react zod" />
        </div>
        <div className="hero-demo">
          <Demo
            load={loadHero}
            title="A real AssistKit server, running in this tab"
            hint="Pick a suggestion or type a message. The panel shows every event the server streams back. The answers are scripted, so no API key is needed."
            minHeight={540}
          />
        </div>
      </section>

      <H2 id="how-it-works">What happens when someone sends a message</H2>
      <p className="section-lead">
        Six parts, three of which you write: the <Term t="tool">tools</Term>, the settings, and the one line that mounts the <Term t="handler">handler</Term>.
        Select a part to see what it does.
      </p>
      <ArchitectureMap />

      <H2 id="start">Pick where to start</H2>
      <NextSteps
        links={[
          { to: "/quickstart/", title: "I want a chat window on my site", text: "Follow the quickstart: install, configure, mount, done. About ten minutes." },
          { to: "/concepts/", title: "I want to understand the ideas first", text: "Core concepts explains assistants, tools, runs and identity in plain words." },
          { to: "/playground/", title: "I want to try it before I install anything", text: "The playground runs everything in your browser and shows what happens underneath." },
          { to: "/guides/tools/", title: "I already know AI assistants", text: "Go straight to tools, approvals and the security model." },
        ]}
      />

      <H2 id="features">What you get</H2>
      <dl className="features">
        <div>
          <dt>Any model</dt>
          <dd>
            OpenAI, Anthropic, Gemini, OpenRouter, Ollama or any OpenAI-compatible server. Switch with one setting. <Link to="/guides/providers/">Providers</Link>
          </dd>
        </div>
        <div>
          <dt>Tools that cannot go rogue</dt>
          <dd>
            The model only asks; your code validates the arguments and checks permissions before every call. <Link to="/guides/tools/">Tools</Link>
          </dd>
        </div>
        <div>
          <dt>A person in the loop</dt>
          <dd>
            Risky actions wait for approval, and the decision can come from any server instance. <Link to="/guides/approvals/">Approvals</Link>
          </dd>
        </div>
        <div>
          <dt>Streaming by default</dt>
          <dd>
            Text appears as it is written, over standard Server-Sent Events. <Link to="/guides/streaming/">Streaming</Link>
          </dd>
        </div>
        <div>
          <dt>Conversations that stay private</dt>
          <dd>
            Every conversation is stored per tenant and user, in memory or in PostgreSQL, SQLite, Redis or MongoDB. <Link to="/guides/memory/">Memory</Link>
          </dd>
        </div>
        <div>
          <dt>A chat window in one line</dt>
          <dd>
            An accessible React widget you can theme, translate, or replace piece by piece. <Link to="/guides/react/">React components</Link>
          </dd>
        </div>
        <div>
          <dt>Secure defaults</dt>
          <dd>
            API keys stay on the server, identity comes from your code, and errors sent to browsers never leak internals.{" "}
            <Link to="/guides/identity-and-security/">Security</Link>
          </dd>
        </div>
        <div>
          <dt>Testable without an API key</dt>
          <dd>
            A scripted mock model makes tests fast and repeatable. Every demo on this site uses it. <Link to="/guides/testing/">Testing</Link>
          </dd>
        </div>
      </dl>

      <H2 id="example">The whole thing, end to end</H2>
      <p className="section-lead">A server with one tool, and the page that talks to it. The quickstart walks through each line.</p>
      <Tabs
        label="Example files"
        items={[
          { id: "server", label: "server.ts", content: <CodeBlock title="server.ts" code={SERVER} /> },
          { id: "client", label: "App.tsx", content: <CodeBlock title="App.tsx" lang="tsx" code={CLIENT} /> },
        ]}
      />
    </>
  );
}
