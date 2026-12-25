/**
 * The playground assistant: a mock model by default, a real provider when ASSISTKIT_PROVIDER__TYPE is set.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createMockProvider, type MockTurn } from "@assistkit/core/testing";
import { createKnowledge, directory, type Knowledge } from "@assistkit/knowledge";
import { createProvider } from "@assistkit/providers";
import { createAssistant, createTool, loadConfig, type Assistant, type AssistantConfig, type ModelRequest } from "@assistkit/server";
import { createNodeHandler, type NodeRequestHandler } from "@assistkit/server/node";
import { z } from "zod";

export const BASE_PATH = "/api/assistant";

const getTime = createTool({
  name: "get_time",
  description: "Get the current date and time in an IANA time zone",
  parameters: z.object({ timeZone: z.string().default("UTC") }),
  execute: ({ timeZone }) => ({ timeZone, now: new Date().toLocaleString("en-US", { timeZone }) }),
});

/** Has side effects, so every call waits for a human to approve it in the chat window. */
const cancelOrder = createTool({
  name: "cancel_order",
  description: "Cancel a customer order by its id",
  parameters: z.object({ orderId: z.string().regex(/^\d{1,10}$/) }),
  sideEffects: true,
  describeCall: ({ orderId }) => `Cancel order ${orderId}`,
  execute: ({ orderId }) => ({ orderId, status: "cancelled" }),
});

const MARKDOWN_SAMPLE = [
  "## Markdown rendering",
  "",
  "Some **bold**, some _italic_ and `inline code`.",
  "",
  "- a list item",
  "- a [safe link](https://example.com)",
  "- a [javascript: link](javascript:alert) that is rendered as plain text",
  "",
  "```ts",
  'const greeting = "hello";',
  "```",
].join("\n");

const HELP = [
  "This answer comes from the **mock model**, so no API key is needed. Try:",
  "",
  '- "What time is it?" calls the `get_time` tool',
  '- "Cancel order 42" calls `cancel_order`, which waits for your approval',
  '- "Show me markdown" renders formatted text',
  '- "How long does a refund take?" is answered from the files in `documents/`, with its source',
  "- attach a file and ask about it",
].join("\n");

/** Scripted replies keyed on the last message, so every feature can be tried without a real model. */
export function mockReply(request: ModelRequest): MockTurn {
  const last = request.messages.at(-1);
  if (last?.role === "tool" && !last.isError && last.toolName === "search_documents") return { content: quoteFirstPassage(last.content) };
  if (last?.role === "tool") {
    return last.isError
      ? { content: `The \`${last.toolName}\` tool did not run: ${last.content}` }
      : { content: `The \`${last.toolName}\` tool returned:\n\n\`\`\`json\n${last.content}\n\`\`\`` };
  }
  const text = last?.role === "user" ? last.content : "";
  const lower = text.toLowerCase();
  if (/\btime\b/.test(lower)) return { toolCalls: [{ name: "get_time", arguments: { timeZone: "UTC" } }] };
  const order = /cancel\D*(\d+)/.exec(lower);
  if (order?.[1] !== undefined) return { toolCalls: [{ name: "cancel_order", arguments: { orderId: order[1] } }] };
  if (lower.includes("markdown")) return { content: MARKDOWN_SAMPLE };
  // With a file attached, every other question is a question about the documents.
  const hasAttachment = request.messages[0]?.content.includes("Files the user attached") === true;
  if (hasAttachment || /refund|return|warranty|shipping|deliver|plan|price|support|document/.test(lower)) {
    return { toolCalls: [{ name: "search_documents", arguments: { query: text } }] };
  }
  return { content: `You said: "${text}"\n\n${HELP}` };
}

/** What a real model does with a search result, reduced to quoting the best passage and citing it. */
function quoteFirstPassage(result: string): string {
  const passage = /^Source \[(\d+)\]\n<document>\n([\s\S]*?)\n<\/document>/.exec(result);
  const body = passage?.[2]?.split("\n\n").slice(1).join("\n\n").trim();
  if (passage?.[1] === undefined || body === undefined || body === "") return "I could not find that in the documents.";
  return `The closest passage in the documents is:\n\n> ${body.slice(0, 400).replace(/\n/g, "\n> ")}\n\nSource: [${passage[1]}]`;
}

/** Real embeddings when the configured provider names an embedding model, otherwise the mock's word matching. */
async function createPlaygroundKnowledge(provider: AssistantConfig["provider"] | undefined): Promise<Knowledge> {
  const real = provider !== undefined && "type" in provider && "embeddingModel" in provider && provider.embeddingModel !== undefined;
  return createKnowledge({
    embedder: { provider: real ? await createProvider(provider) : createMockProvider({ embeddingDimensions: 512 }) },
    sources: [directory(fileURLToPath(new URL("./documents", import.meta.url)))],
    // Create or delete the file `uploads-off` to try the server's switch while the playground runs.
    uploads: { enabled: () => !existsSync(new URL("./uploads-off", import.meta.url)), maxFileBytes: 5_000_000, maxDocuments: 5 },
    // The parser thread needs built JavaScript, and the playground runs from TypeScript sources.
    // Keep the default ("worker") in an app that accepts files from users.
    parsing: { isolation: "inline" },
  });
}

export async function createPlaygroundAssistant(env: Readonly<Record<string, string | undefined>> = process.env): Promise<Assistant> {
  // ASSISTKIT_* variables override these defaults, e.g. ASSISTKIT_PROVIDER__TYPE=openai.
  const config = await loadConfig({
    env,
    defaults: {
      name: "Playground",
      instructions: "You are a helpful assistant in a local test playground. You can tell the time, cancel orders and answer questions from the documents.",
      ui: {
        title: "AssistKit playground",
        welcomeMessage: "Hi! Ask me anything, or pick a suggestion.",
        suggestedQuestions: ["How long does a refund take?", "What time is it?", "Cancel order 42", "Show me markdown"],
      },
    },
  });
  const useMock = env.ASSISTKIT_PROVIDER__TYPE === undefined;
  const assistant = createAssistant({
    ...config,
    knowledge: await createPlaygroundKnowledge(useMock ? undefined : config.provider),
    provider: useMock ? createMockProvider({ fallback: mockReply, chunkSize: 3, chunkDelayMs: 15 }) : config.provider,
    tools: [getTime, cancelOrder],
  });
  await assistant.initialize();
  return assistant;
}

export function createPlaygroundHandler(assistant: Assistant, sessionSecret: string): NodeRequestHandler {
  return createNodeHandler(assistant, { basePath: BASE_PATH, anonymous: { secret: sessionSecret }, toolEvents: true });
}
