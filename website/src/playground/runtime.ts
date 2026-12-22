/**
 * The engine behind every live demo in these docs: the real @assistkit/server runtime and HTTP
 * handler, running in the browser tab with a scripted mock model. No network, no API key, no AI.
 *
 * `createDemoServer().fetch` has the signature of `fetch`, so `@assistkit/client` and
 * `@assistkit/react` talk to it exactly as they would talk to a server over HTTP.
 */
import "../shims/buffer";
import { z } from "zod";
import { createMockProvider, type MockProvider, type MockResponder, type MockTurn } from "@assistkit/core/testing";
import { createAssistant, createTool, ToolUserError, type AnyTool, type Assistant, type AssistantConfig, type ModelProvider, type ModelRequest } from "@assistkit/server";
import { createAssistantHandler, type AssistantHandler, type AssistantHandlerOptions } from "@assistkit/server/http";

/** A made-up origin for requests that never leave the tab. */
export const DEMO_ORIGIN = "https://demo.assistkit.invalid";
export const DEMO_ENDPOINT = "/api/assistant";

const ORDERS: Readonly<Record<string, { item: string; status: string }>> = {
  "42": { item: "Blue running shoes", status: "shipped" },
  "7": { item: "Coffee grinder", status: "processing" },
  "1001": { item: "Desk lamp", status: "delivered" },
};

export const getTime = createTool({
  name: "get_time",
  description: "Get the current date and time in an IANA time zone",
  parameters: z.object({ timeZone: z.string().default("UTC") }),
  execute: ({ timeZone }) => {
    try {
      return { timeZone, now: new Date().toLocaleString("en-US", { timeZone }) };
    } catch {
      throw new ToolUserError(`"${timeZone}" is not a time zone I know.`);
    }
  },
});

export const getWeather = createTool({
  name: "get_weather",
  description: "Current weather for a city",
  parameters: z.object({ city: z.string().min(1).max(80) }),
  idempotent: true,
  execute: ({ city }) => {
    // Deterministic fake weather, so the same city always gets the same answer.
    const lower = city.toLowerCase();
    let seed = 0;
    for (let index = 0; index < lower.length; index += 1) seed += lower.charCodeAt(index);
    const conditions = ["sunny", "cloudy", "light rain", "windy", "snowy"];
    return { city, temperatureC: (seed % 30) - 2, conditions: conditions[seed % conditions.length] };
  },
});

export const getOrder = createTool({
  name: "get_order",
  description: "Look up an order by its id",
  parameters: z.object({ orderId: z.string().regex(/^\d{1,10}$/, "Order ids are digits") }),
  execute: ({ orderId }) => {
    const order = ORDERS[orderId];
    if (!order) throw new ToolUserError(`Order ${orderId} was not found.`);
    return { orderId, ...order };
  },
});

/** Has side effects, so every call waits for a person to approve it. */
export const cancelOrder = createTool({
  name: "cancel_order",
  description: "Cancel a customer order by its id",
  parameters: z.object({ orderId: z.string().regex(/^\d{1,10}$/, "Order ids are digits") }),
  sideEffects: true,
  describeCall: ({ orderId }) => `Cancel order ${orderId}`,
  execute: ({ orderId }) => ({ orderId, status: "cancelled" }),
});

export const DEMO_TOOLS: readonly AnyTool[] = [getTime, getWeather, getOrder, cancelOrder];

const MARKDOWN_SAMPLE = [
  "Here is what the **Markdown renderer** handles:",
  "",
  "- **bold**, _italic_ and `inline code`",
  "- a [safe link](https://example.com)",
  "- a [javascript: link](javascript:stealCookies) that stays plain text",
  "",
  "```ts",
  'const assistant = createAssistant({ name: "Docs" });',
  "```",
].join("\n");

const STORY = [
  "Once upon a time, a developer wanted a helpful assistant inside their app. ",
  "They wrote one config object, registered a couple of tools, and mounted a handler. ",
  "The assistant streamed its answers word by word, asked before doing anything risky, ",
  "and remembered every conversation for the right person only. ",
  "This answer is long on purpose: press Stop while it is still arriving, ",
  "and the part you already received stays on screen, marked as stopped.",
].join("");

export const DEMO_HELP = [
  "I'm the **docs demo**. My answers are scripted, but everything around them is the real AssistKit code. Try:",
  "",
  '- "What time is it?" calls the `get_time` tool',
  '- "Weather in Lisbon" calls `get_weather`',
  '- "Where is order 42?" calls `get_order`',
  '- "Cancel order 42" asks for your approval first',
  '- "Tell me a story" streams a long answer you can stop',
  '- "Show me markdown" renders formatted text',
].join("\n");

function lastMessage(request: ModelRequest): ModelRequest["messages"][number] | undefined {
  return request.messages.at(-1);
}

/** Summarises a tool result the way a model would, so the demo reads naturally. */
function describeToolResult(toolName: string, content: string, isError: boolean): string {
  if (isError) return `The \`${toolName}\` tool reported a problem: ${content}`;
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(content) as Record<string, unknown>;
  } catch {
    return `The \`${toolName}\` tool returned: ${content}`;
  }
  const field = (key: string): string => {
    const value = data[key];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  switch (toolName) {
    case "get_time":
      return `It is **${field("now")}** in ${field("timeZone")}.`;
    case "get_weather":
      return `In ${field("city")} it is ${field("temperatureC")} °C and ${field("conditions")}.`;
    case "get_order":
      return `Order ${field("orderId")} (${field("item")}) is **${field("status")}**.`;
    case "cancel_order":
      return `Done: order ${field("orderId")} is now **${field("status")}**.`;
    default:
      return `The \`${toolName}\` tool returned:\n\n\`\`\`json\n${content}\n\`\`\``;
  }
}

/**
 * The scripted "model": reads the last message and either answers or asks for a tool, the two
 * things a real model does in AssistKit's agent loop.
 */
export function demoReply(request: ModelRequest): MockTurn {
  const last = lastMessage(request);
  if (last?.role === "tool") return { content: describeToolResult(last.toolName, last.content, last.isError === true) };
  const text = last?.role === "user" ? last.content : "";
  const lower = text.toLowerCase();
  const offered = new Set((request.tools ?? []).map((tool) => tool.name));
  const call = (name: string, args: Record<string, unknown>): MockTurn =>
    offered.has(name) ? { toolCalls: [{ name, arguments: args }] } : { content: `I would call \`${name}\`, but that tool is not available to me right now.` };

  if (/\btime\b/.test(lower)) return call("get_time", { timeZone: /tokyo/.test(lower) ? "Asia/Tokyo" : "UTC" });
  const weather = /weather (?:in|for) ([a-z .'-]{1,40})/.exec(lower);
  if (weather?.[1] !== undefined) return call("get_weather", { city: weather[1].trim().replace(/\b\w/g, (char) => char.toUpperCase()) });
  if (lower.includes("weather")) return call("get_weather", { city: "Kathmandu" });
  const cancel = /cancel\D*(\d+)/.exec(lower);
  if (cancel?.[1] !== undefined) return call("cancel_order", { orderId: cancel[1] });
  const order = /order\D*(\d+)/.exec(lower);
  if (order?.[1] !== undefined) return call("get_order", { orderId: order[1] });
  if (lower.includes("markdown")) return { content: MARKDOWN_SAMPLE };
  if (lower.includes("story") || lower.includes("long")) return { content: STORY };
  if (/^(hi|hello|hey)\b/.test(lower)) return { content: `Hello! ${DEMO_HELP}` };
  return { content: `You said: "${text}"\n\n${DEMO_HELP}` };
}

export interface WireRequest {
  readonly kind: "request";
  readonly id: number;
  readonly method: string;
  readonly path: string;
  readonly body: string | undefined;
}

export interface WireResponse {
  readonly kind: "response";
  readonly id: number;
  readonly status: number;
  readonly contentType: string;
  /** Present for JSON responses; streams report their text through `chunk` entries. */
  readonly body: string | undefined;
}

export interface WireChunk {
  readonly kind: "chunk";
  readonly id: number;
  readonly text: string;
}

export type WireEntry = WireRequest | WireResponse | WireChunk;

export interface DemoServerOptions {
  /** Assistant settings merged over the demo defaults (tools, ui, approvals, toolPolicy, ...). */
  readonly config?: Partial<AssistantConfig> | undefined;
  /** HTTP handler settings merged over the demo defaults. */
  readonly handler?: Partial<AssistantHandlerOptions> | undefined;
  /** Replaces the scripted model, for demos of hand-written providers. */
  readonly model?: ModelProvider | undefined;
  /** Scripted model turns, used before `demoReply`. */
  readonly responses?: readonly MockResponder[] | undefined;
  /** Delay between streamed chunks, so streaming is visible. Default 24 ms. */
  readonly chunkDelayMs?: number | undefined;
  /** Characters per streamed chunk. Default 4. */
  readonly chunkSize?: number | undefined;
  /** Sees every request, response and streamed chunk, for the wire inspectors. */
  readonly onWire?: ((entry: WireEntry) => void) | undefined;
}

export interface DemoServer {
  readonly assistant: Assistant;
  readonly provider: MockProvider;
  readonly handler: AssistantHandler;
  /** Same signature as `fetch`; requests go to the in-tab handler instead of the network. */
  readonly fetch: typeof fetch;
  dispose(): Promise<void>;
}

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function bodyText(body: RequestInit["body"]): Promise<string | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return body;
  return new Response(body).text();
}

/** Reports a streamed body to `onWire` as it passes through, without changing it. */
function tapStream(body: ReadableStream<Uint8Array>, id: number, onWire: (entry: WireEntry) => void): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const text = decoder.decode(chunk, { stream: true });
        if (text !== "") onWire({ kind: "chunk", id, text });
        controller.enqueue(chunk);
      },
    }),
  );
}

export async function createDemoServer(options: DemoServerOptions = {}): Promise<DemoServer> {
  const provider = createMockProvider({
    responses: options.responses,
    fallback: demoReply,
    chunkSize: options.chunkSize ?? 4,
    chunkDelayMs: options.chunkDelayMs ?? 24,
  });
  const assistant = createAssistant({
    name: "Docs demo",
    description: "A scripted assistant that runs in your browser tab",
    instructions: "You are the AssistKit docs demo. Be brief.",
    tools: DEMO_TOOLS,
    ui: {
      title: "Docs demo",
      subtitle: "Runs in this tab",
      welcomeMessage: "Hi! Ask me something, or pick a suggestion.",
      suggestedQuestions: ["What time is it?", "Where is order 42?", "Cancel order 42", "Tell me a story"],
    },
    ...options.config,
    provider: options.model ?? provider,
  });
  await assistant.initialize();
  const handler = createAssistantHandler(assistant, {
    basePath: DEMO_ENDPOINT,
    anonymous: { secret: randomSecret() },
    toolEvents: true,
    heartbeatMs: 60_000,
    ...options.handler,
  });

  let nextId = 1;
  const onWire = options.onWire;
  const demoFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), DEMO_ORIGIN);
    const id = nextId;
    nextId += 1;
    const text = await bodyText(init?.body);
    onWire?.({ kind: "request", id, method: init?.method ?? "GET", path: url.pathname + url.search, body: text });
    const request = new Request(url, { ...init, ...(text !== undefined ? { body: text } : {}) });
    const response = await handler(request);
    const contentType = response.headers.get("content-type") ?? "";
    if (!onWire) return response;
    if (contentType.includes("text/event-stream") && response.body) {
      onWire({ kind: "response", id, status: response.status, contentType, body: undefined });
      return new Response(tapStream(response.body, id, onWire), { status: response.status, statusText: response.statusText, headers: response.headers });
    }
    const copy = response.status === 204 ? "" : await response.clone().text();
    onWire({ kind: "response", id, status: response.status, contentType, body: copy });
    return response;
  };

  return {
    assistant,
    provider,
    handler,
    fetch: demoFetch,
    dispose: () => assistant.shutdown({ timeoutMs: 1_000 }),
  };
}
