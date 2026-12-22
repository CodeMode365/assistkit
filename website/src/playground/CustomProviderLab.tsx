import { useState, type ReactNode } from "react";
import { DEFAULT_CAPABILITIES, type ModelProvider, type ModelRequest, type ModelResponse, type ModelStreamEvent } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { LiveChat } from "./LiveChat";

type Mode = "echo" | "shout" | "reverse" | "count";

const MODES: readonly { readonly id: Mode; readonly label: string; readonly code: string }[] = [
  { id: "echo", label: "Echo", code: "(text) => `You said: ${text}`" },
  { id: "shout", label: "Shout", code: "(text) => text.toUpperCase() + \"!\"" },
  { id: "reverse", label: "Reverse words", code: "(text) => text.split(\" \").reverse().join(\" \")" },
  { id: "count", label: "Count words", code: "(text) => `That was ${text.split(/\\s+/).filter(Boolean).length} words.`" },
];

const TRANSFORMS: Record<Mode, (text: string) => string> = {
  echo: (text) => `You said: ${text}`,
  shout: (text) => `${text.toUpperCase()}!`,
  reverse: (text) => text.split(" ").reverse().join(" "),
  count: (text) => `That was ${String(text.split(/\s+/).filter(Boolean).length)} words.`,
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The same code the reader sees below, running for real. */
function wordProvider(transform: (text: string) => string): ModelProvider {
  const answer = (request: ModelRequest): ModelResponse => {
    const lastUser = request.messages.findLast((message) => message.role === "user");
    const content = transform(lastUser?.content ?? "");
    return { content, toolCalls: [], finishReason: "stop", model: "words-1" };
  };
  return {
    name: "words",
    model: "words-1",
    capabilities: () => ({ ...DEFAULT_CAPABILITIES, tools: false }),
    generate: (request) => Promise.resolve(answer(request)),
    async *stream(request): AsyncIterable<ModelStreamEvent> {
      const response = answer(request);
      for (const word of response.content.split(/(?<= )/)) {
        await wait(60);
        yield { type: "text-delta", delta: word };
      }
      yield { type: "finish", response };
    },
  };
}

function sourceFor(mode: Mode): string {
  const transform = MODES.find((item) => item.id === mode)?.code ?? "";
  return `import { DEFAULT_CAPABILITIES, type ModelProvider, type ModelRequest, type ModelResponse } from "@assistkit/core";

function wordProvider(transform: (text: string) => string): ModelProvider {
  const answer = (request: ModelRequest): ModelResponse => {
    const lastUser = request.messages.findLast((message) => message.role === "user");
    const content = transform(lastUser?.content ?? "");
    return { content, toolCalls: [], finishReason: "stop", model: "words-1" };
  };
  return {
    name: "words",
    model: "words-1",
    capabilities: () => ({ ...DEFAULT_CAPABILITIES, tools: false }),
    generate: async (request) => answer(request),
    async *stream(request) {
      const response = answer(request);
      for (const word of response.content.split(/(?<= )/)) {
        yield { type: "text-delta", delta: word };
      }
      yield { type: "finish", response }; // always last
    },
  };
}

const assistant = createAssistant({
  name: "Words",
  provider: wordProvider(${transform}),
});
`;
}

/** A hand-written ModelProvider, plugged into a real assistant in this tab. */
export default function CustomProviderLab(): ReactNode {
  const [mode, setMode] = useState<Mode>("echo");
  return (
    <div className="lab lab-stack">
      <div className="field">
        <span className="field-label" id="custom-provider-mode">
          What the provider does with your message
        </span>
        <div className="chips" role="group" aria-labelledby="custom-provider-mode">
          {MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              className="chip"
              aria-pressed={item.id === mode}
              onClick={() => {
                setMode(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <LiveChat
        restartKey={mode}
        height={360}
        views={["events"]}
        options={{ model: wordProvider(TRANSFORMS[mode]), config: { tools: [] } }}
        ui={{ title: "Words", subtitle: "A provider you wrote", suggestedQuestions: ["hello there friend", "the quick brown fox"], welcomeMessage: "Type anything." }}
      />
      <CodeBlock title="words-provider.ts" code={sourceFor(mode)} />
    </div>
  );
}
