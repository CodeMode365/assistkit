/** Plain-language definitions, shown in term tooltips and on the glossary page. */
export interface GlossaryEntry {
  readonly term: string;
  readonly short: string;
  /** Where the idea is explained in depth. */
  readonly link?: string | undefined;
}

export const GLOSSARY = {
  assistant: {
    term: "Assistant",
    short: "The object you create with createAssistant(). It holds your settings, talks to the model, runs tools and keeps conversations.",
    link: "/concepts/#assistant",
  },
  provider: {
    term: "Provider",
    short: "The company or server that runs the AI model, such as OpenAI, Anthropic or a local Ollama. AssistKit talks to it for you.",
    link: "/guides/providers/",
  },
  model: {
    term: "Model",
    short: "The AI itself (for example gpt-5-mini or claude-sonnet-5-5). It reads the conversation and writes the next reply.",
    link: "/concepts/#model",
  },
  tool: {
    term: "Tool",
    short: "A function in your code that the model may ask to run, like looking up an order. Your code decides whether it actually runs.",
    link: "/guides/tools/",
  },
  principal: {
    term: "Principal",
    short: "Who is asking: a user id plus optional tenant, roles and permissions. It always comes from your server code, never from the browser.",
    link: "/guides/identity-and-security/#principal",
  },
  tenant: {
    term: "Tenant",
    short: "A customer organisation in a multi-customer app. Data of one tenant is never visible to another.",
    link: "/guides/identity-and-security/#scope",
  },
  scope: {
    term: "Scope",
    short: "The pair { tenantId, userId }. Every stored conversation and memory belongs to exactly one scope.",
    link: "/guides/identity-and-security/#scope",
  },
  conversation: {
    term: "Conversation",
    short: "A saved thread of messages with an id. Send the same conversationId again and the assistant remembers what was said.",
    link: "/guides/memory/",
  },
  run: {
    term: "Run",
    short: "Everything that happens for one user message: one or more model calls, any tool calls, and the final answer.",
    link: "/concepts/#agent-loop",
  },
  step: {
    term: "Step",
    short: "One call to the model inside a run. A run that uses a tool usually takes two steps: ask for the tool, then answer.",
    link: "/concepts/#agent-loop",
  },
  approval: {
    term: "Approval",
    short: "A pause before a risky tool runs, so a person (or a rule in your code) can say yes or no.",
    link: "/guides/approvals/",
  },
  streaming: {
    term: "Streaming",
    short: "Sending the answer in small pieces as it is written, so the reader sees text appear instead of waiting for the end.",
    link: "/guides/streaming/",
  },
  sse: {
    term: "Server-Sent Events",
    short: "A simple web standard for a server to push a series of messages over one HTTP response. AssistKit streams answers with it.",
    link: "/guides/streaming/#wire-format",
  },
  handler: {
    term: "Handler",
    short: "The function that turns HTTP requests into assistant calls. You mount it in Express, Next.js, Hono or plain Node.",
    link: "/guides/http-api/",
  },
  store: {
    term: "Store",
    short: "Where conversations are saved: memory for development, or PostgreSQL, SQLite, Redis or MongoDB in production.",
    link: "/guides/memory/#stores",
  },
  mock: {
    term: "Mock provider",
    short: "A fake model with scripted answers, for tests and demos. It needs no API key. Every demo in these docs uses it.",
    link: "/guides/testing/",
  },
  zod: {
    term: "Zod",
    short: "A popular TypeScript library for describing the shape of data. AssistKit uses it to check tool arguments and settings.",
    link: "https://zod.dev",
  },
  session: {
    term: "Anonymous session",
    short: "A signed token the server gives a visitor without an account, so their conversations stay theirs.",
    link: "/guides/identity-and-security/#anonymous-sessions",
  },
  instructions: {
    term: "Instructions",
    short: "The text that tells the model who it is and how to behave, also called the system prompt. Built from your config on every run.",
    link: "/guides/configuration/#behavior",
  },
  token: {
    term: "Token",
    short: "The unit models read and write in, roughly three quarters of a word. Providers charge per token, and limits are counted in tokens.",
    link: "/guides/configuration/#limits",
  },
  contextWindow: {
    term: "Context window",
    short: "How much text a model can read at once. Long conversations are trimmed or summarised to fit.",
    link: "/guides/memory/#history",
  },
  sideEffect: {
    term: "Side effect",
    short: "A change in the world, like cancelling an order or sending an email, as opposed to only reading data. Tools with side effects wait for approval.",
    link: "/guides/tools/#permissions",
  },
  idempotent: {
    term: "Idempotent",
    short: "Safe to run twice with the same result, like reading an order. Only idempotent tools are retried after a failure.",
    link: "/guides/tools/#retries",
  },
  hook: {
    term: "Hook",
    short: "A function of yours that AssistKit calls at a fixed moment: before a run, after a tool call, on an error.",
    link: "/guides/plugins-and-hooks/#hooks",
  },
  plugin: {
    term: "Plugin",
    short: "A reusable bundle of tools, instructions, hooks and services, added to an assistant in one line.",
    link: "/guides/plugins-and-hooks/#plugins",
  },
  appContext: {
    term: "App context",
    short: "Facts your server adds to each run, such as the user's plan. Trusted, because your code produced them.",
    link: "/guides/identity-and-security/#context",
  },
  clientContext: {
    term: "Client context",
    short: "Hints the browser sends with a message, such as the current page. Checked against a schema and never trusted for decisions.",
    link: "/guides/identity-and-security/#context",
  },
  budget: {
    term: "Budget",
    short: "A cap on one run: steps, tool calls, tokens or time. It stops a confused model from looping and running up a bill.",
    link: "/guides/configuration/#limits",
  },
  rateLimit: {
    term: "Rate limit",
    short: "A cap on how often one user may send messages. Over it, the server answers 429 and says when to try again.",
    link: "/guides/http-api/#rate-limits",
  },
  cors: {
    term: "CORS",
    short: "The browser rule that decides whether a page on one domain may call an API on another. Needed only when the widget is on a different domain.",
    link: "/guides/http-api/#cors",
  },
  heartbeat: {
    term: "Heartbeat",
    short: "A tiny comment sent on an open stream every 15 seconds, so proxies do not close a quiet connection.",
    link: "/guides/production/#proxies",
  },
  longTermMemory: {
    term: "Long-term memory",
    short: "Facts about a user kept across conversations, like their preferred language. Stored per scope.",
    link: "/guides/memory/#long-term",
  },
  summarization: {
    term: "Summarization",
    short: "Replacing the oldest messages of a long conversation with a short summary, so it still fits the context window.",
    link: "/guides/memory/#history",
  },
  contractTest: {
    term: "Contract test",
    short: "A shared test suite that checks your own store behaves the way AssistKit expects.",
    link: "/guides/testing/#contract-tests",
  },
} as const satisfies Record<string, GlossaryEntry>;

export type GlossaryKey = keyof typeof GLOSSARY;
