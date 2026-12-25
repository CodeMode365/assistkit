import type { ComponentType } from "react";
import type { Level } from "./components/content";
import { Home } from "./pages/Home";
import { Quickstart } from "./pages/Quickstart";
import { Concepts } from "./pages/Concepts";
import { PlaygroundPage } from "./pages/PlaygroundPage";
import { Configuration } from "./pages/guides/Configuration";
import { Providers } from "./pages/guides/Providers";
import { Tools } from "./pages/guides/Tools";
import { Approvals } from "./pages/guides/Approvals";
import { Streaming } from "./pages/guides/Streaming";
import { Memory } from "./pages/guides/Memory";
import { Documents } from "./pages/guides/Documents";
import { Security } from "./pages/guides/Security";
import { HttpApi } from "./pages/guides/HttpApi";
import { PluginsHooks } from "./pages/guides/PluginsHooks";
import { ErrorsRetries } from "./pages/guides/ErrorsRetries";
import { ReactUi } from "./pages/guides/ReactUi";
import { BrowserClient } from "./pages/guides/BrowserClient";
import { Testing } from "./pages/guides/Testing";
import { Production } from "./pages/guides/Production";
import { Packages } from "./pages/reference/Packages";
import { ApiIndex } from "./pages/reference/ApiIndex";
import { Glossary } from "./pages/reference/Glossary";
import { Faq } from "./pages/reference/Faq";
import { AiAgents } from "./pages/reference/AiAgents";

export const SECTIONS = ["Start here", "Build the server", "Build the interface", "Ship it", "Reference"] as const;
export type Section = (typeof SECTIONS)[number];

export interface PageDef {
  readonly path: string;
  /** Source file under website/src/pages, for the "Edit this page" link. */
  readonly file: string;
  readonly title: string;
  /** Shorter label for the sidebar, when the title is long. */
  readonly nav?: string | undefined;
  readonly section: Section;
  /** One sentence, used under the title, in search results and in the page's meta description. */
  readonly description: string;
  readonly level?: Level | undefined;
  /** The page has an interactive demo. Shown in the sidebar. */
  readonly live?: boolean | undefined;
  readonly component: ComponentType;
}

export const PAGES: readonly PageDef[] = [
  {
    path: "/",
    file: "Home.tsx",
    title: "AssistKit",
    nav: "Introduction",
    section: "Start here",
    description: "Add an AI assistant to your app: one config object on the server, one component in the browser.",
    level: "Beginner",
    live: true,
    component: Home,
  },
  {
    path: "/quickstart/",
    file: "Quickstart.tsx",
    title: "Quickstart",
    section: "Start here",
    description: "Go from an empty project to a streaming chat widget in about ten minutes.",
    level: "Beginner",
    component: Quickstart,
  },
  {
    path: "/concepts/",
    file: "Concepts.tsx",
    title: "Core concepts",
    section: "Start here",
    description: "The handful of ideas behind AssistKit, explained without jargon: assistant, model, tools, runs and identity.",
    level: "Beginner",
    live: true,
    component: Concepts,
  },
  {
    path: "/playground/",
    file: "PlaygroundPage.tsx",
    title: "Playground",
    section: "Start here",
    description: "Chat with a real AssistKit server running in this tab, and watch every request and event it produces.",
    level: "Beginner",
    live: true,
    component: PlaygroundPage,
  },
  {
    path: "/guides/configuration/",
    file: "guides/Configuration.tsx",
    title: "Configuration",
    section: "Build the server",
    description: "Every setting of createAssistant(), how settings are validated, and how to load them from files and environment variables.",
    level: "Beginner",
    live: true,
    component: Configuration,
  },
  {
    path: "/guides/providers/",
    file: "guides/Providers.tsx",
    title: "Model providers",
    nav: "Providers",
    section: "Build the server",
    description: "Connect OpenAI, Anthropic, Gemini, OpenRouter, Ollama or any OpenAI-compatible API, or write your own adapter.",
    level: "Beginner",
    live: true,
    component: Providers,
  },
  {
    path: "/guides/tools/",
    file: "guides/Tools.tsx",
    title: "Tools",
    section: "Build the server",
    description: "Let the model call your functions safely: arguments are validated and every call is authorized in your code.",
    level: "Intermediate",
    live: true,
    component: Tools,
  },
  {
    path: "/guides/approvals/",
    file: "guides/Approvals.tsx",
    title: "Approvals",
    section: "Build the server",
    description: "Pause before risky actions and let a person, or a rule in your code, approve or deny them.",
    level: "Intermediate",
    live: true,
    component: Approvals,
  },
  {
    path: "/guides/streaming/",
    file: "guides/Streaming.tsx",
    title: "Streaming",
    section: "Build the server",
    description: "Show answers as they are written, with typed events on the server and Server-Sent Events in the browser.",
    level: "Intermediate",
    live: true,
    component: Streaming,
  },
  {
    path: "/guides/memory/",
    file: "guides/Memory.tsx",
    title: "Conversations and memory",
    nav: "Memory",
    section: "Build the server",
    description: "Keep conversation history, remember facts about users, summarise long threads and store it all in your database.",
    level: "Intermediate",
    live: true,
    component: Memory,
  },
  {
    path: "/guides/documents/",
    file: "guides/Documents.tsx",
    title: "Answers from documents",
    nav: "Documents",
    section: "Build the server",
    description: "Answer questions from your own files and from files users attach, with a source for every answer.",
    level: "Intermediate",
    component: Documents,
  },
  {
    path: "/guides/identity-and-security/",
    file: "guides/Security.tsx",
    title: "Identity and security",
    nav: "Identity and security",
    section: "Build the server",
    description: "Who is asking, what they may see, and which parts of a request AssistKit trusts.",
    level: "Intermediate",
    live: true,
    component: Security,
  },
  {
    path: "/guides/http-api/",
    file: "guides/HttpApi.tsx",
    title: "HTTP API",
    section: "Build the server",
    description: "Mount the assistant in Express, Next.js, Hono, Fastify or plain Node, and call its endpoints directly.",
    level: "Intermediate",
    live: true,
    component: HttpApi,
  },
  {
    path: "/guides/plugins-and-hooks/",
    file: "guides/PluginsHooks.tsx",
    title: "Plugins, hooks and events",
    nav: "Plugins and hooks",
    section: "Build the server",
    description: "Package tools and instructions as plugins, run code before and after each step, and observe what happens.",
    level: "Advanced",
    live: true,
    component: PluginsHooks,
  },
  {
    path: "/guides/errors-and-retries/",
    file: "guides/ErrorsRetries.tsx",
    title: "Errors and retries",
    section: "Build the server",
    description: "Stable error codes, safe messages for browsers, and retries with backoff.",
    level: "Intermediate",
    live: true,
    component: ErrorsRetries,
  },
  {
    path: "/guides/react/",
    file: "guides/ReactUi.tsx",
    title: "React components",
    section: "Build the interface",
    description: "Drop in the chat widget, theme it, translate it, or build your own interface with hooks.",
    level: "Beginner",
    live: true,
    component: ReactUi,
  },
  {
    path: "/guides/browser-client/",
    file: "guides/BrowserClient.tsx",
    title: "Browser client",
    section: "Build the interface",
    description: "Talk to the assistant from any framework, or none, with a small client and a chat state store.",
    level: "Intermediate",
    live: true,
    component: BrowserClient,
  },
  {
    path: "/guides/testing/",
    file: "guides/Testing.tsx",
    title: "Testing",
    section: "Ship it",
    description: "Test assistants without a model or an API key, and check custom stores with the contract suites.",
    level: "Intermediate",
    live: true,
    component: Testing,
  },
  {
    path: "/guides/production/",
    file: "guides/Production.tsx",
    title: "Going to production",
    section: "Ship it",
    description: "A checklist for running AssistKit safely with real users.",
    level: "Intermediate",
    live: true,
    component: Production,
  },
  {
    path: "/reference/packages/",
    file: "reference/Packages.tsx",
    title: "Packages",
    section: "Reference",
    description: "The seven AssistKit packages, where each one runs, and what to install for your project.",
    component: Packages,
  },
  {
    path: "/reference/api/",
    file: "reference/ApiIndex.tsx",
    title: "API index",
    section: "Reference",
    description: "Every public export of every package, searchable, with a one-line description and a link to its guide.",
    live: true,
    component: ApiIndex,
  },
  {
    path: "/reference/glossary/",
    file: "reference/Glossary.tsx",
    title: "Glossary",
    section: "Reference",
    description: "Short, plain definitions of the words used across these docs.",
    level: "Beginner",
    component: Glossary,
  },
  {
    path: "/reference/faq/",
    file: "reference/Faq.tsx",
    title: "FAQ and troubleshooting",
    nav: "FAQ",
    section: "Reference",
    description: "Answers to common questions and fixes for common errors.",
    level: "Beginner",
    component: Faq,
  },
  {
    path: "/reference/ai-agents/",
    file: "reference/AiAgents.tsx",
    title: "AI agents and MCP",
    section: "Reference",
    description: "Give AI coding assistants these docs: llms.txt, a Markdown copy of every page, and an MCP server with search and API lookup.",
    level: "Beginner",
    component: AiAgents,
  },
];

export function findPage(path: string): PageDef | undefined {
  return PAGES.find((page) => page.path === path);
}

export const REPO_URL = "https://github.com/CodeMode365/assistkit";
