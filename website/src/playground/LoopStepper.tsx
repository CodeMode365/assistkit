import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MockResponder } from "@assistkit/core/testing";
import type { AssistantEvent } from "@assistkit/server";
import { eventFamily } from "../components/content";
import { createDemoServer, type DemoServer } from "./runtime";

interface Scenario {
  readonly id: string;
  readonly label: string;
  readonly message: string;
  readonly responses?: readonly MockResponder[] | undefined;
}

const SCENARIOS: readonly Scenario[] = [
  { id: "plain", label: "A plain answer", message: "Hello!" },
  { id: "tool", label: "One tool call", message: "What's the weather in Lisbon?" },
  {
    id: "two-tools",
    label: "Two tools in a row",
    message: "Where is order 42, and what's the weather there?",
    responses: [
      { toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] },
      { toolCalls: [{ name: "get_weather", arguments: { city: "Lisbon" } }] },
      { content: "Order 42 (blue running shoes) has shipped. It is sunny in Lisbon, where it is headed." },
    ],
  },
  { id: "approval", label: "A risky tool", message: "Cancel order 42" },
];

type Stage = "message" | "model" | "tools" | "answer";

interface Explained {
  readonly stage: Stage;
  readonly title: string;
  readonly text: string;
}

function explain(event: AssistantEvent): Explained {
  switch (event.type) {
    case "run.started":
      return { stage: "message", title: "The run starts", text: "AssistKit loads the conversation history, builds the instructions, and checks the run is allowed to start." };
    case "step.started":
      return { stage: "model", title: `Step ${event.step}: ask the model`, text: "The whole conversation, plus the list of tools, goes to the model. It will either write an answer or ask for tools." };
    case "text.delta":
      return { stage: "model", title: "The model writes", text: "Text arrives in small pieces. Each piece is forwarded to the browser immediately, which is what makes the answer appear to type itself." };
    case "tool.started":
      return {
        stage: "tools",
        title: `Run ${event.toolName}`,
        text: `The model asked for ${event.toolName} with ${JSON.stringify(event.arguments)}. AssistKit validated the arguments and checked permissions, and now your function runs.`,
      };
    case "tool.completed":
      return {
        stage: "tools",
        title: `${event.toolName} finished: ${event.status}`,
        text:
          event.status === "success"
            ? `It returned ${JSON.stringify(event.result)}. The result goes back to the model in the next step.`
            : `It did not succeed (${event.error?.code ?? "error"}). The model is told, so it can explain or try something else.`,
      };
    case "approval.required":
      return { stage: "tools", title: "Waiting for approval", text: "This tool changes something, so the run pauses here and is saved. It continues when someone approves or denies, even on another server." };
    case "step.completed":
      return {
        stage: event.finishReason === "tool_calls" ? "tools" : "model",
        title: `Step ${event.step} done`,
        text: event.finishReason === "tool_calls" ? "The model asked for tools, so the loop goes around again with their results." : "The model wrote a final answer, so there is no need for another step.",
      };
    case "run.completed":
      return {
        stage: "answer",
        title: event.result.status === "awaiting_approval" ? "The run is paused" : "The run is complete",
        text:
          event.result.status === "awaiting_approval"
            ? "The result says awaiting_approval and lists what needs a decision. Nothing was cancelled yet."
            : `The answer and ${event.result.steps} step${event.result.steps === 1 ? "" : "s"} of history are saved. Tokens used: ${event.result.usage?.totalTokens ?? "unknown"}.`,
      };
    case "error":
      return { stage: "answer", title: "The run failed", text: event.error.message };
  }
}

/** Merges the text pieces of one step, so stepping through stays readable. */
function condense(events: readonly AssistantEvent[]): AssistantEvent[] {
  const out: AssistantEvent[] = [];
  for (const event of events) {
    const previous = out.at(-1);
    if (event.type === "text.delta" && previous?.type === "text.delta" && previous.step === event.step) {
      out[out.length - 1] = { ...previous, delta: previous.delta + event.delta };
    } else {
      out.push(event);
    }
  }
  return out;
}

const STAGES: readonly { readonly id: Stage; readonly label: string }[] = [
  { id: "message", label: "Your message" },
  { id: "model", label: "Model" },
  { id: "tools", label: "Tools" },
  { id: "answer", label: "Answer" },
];

/** Runs a real assistant with a scripted model, then lets the reader step through every event. */
export default function LoopStepper(): ReactNode {
  const [scenario, setScenario] = useState<Scenario>(SCENARIOS[1] ?? SCENARIOS[0] ?? { id: "plain", label: "", message: "" });
  const [events, setEvents] = useState<AssistantEvent[]>([]);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const server = useRef<DemoServer | undefined>(undefined);

  useEffect(() => {
    // Read through a function, so the async code below sees the cleanup's change after each await.
    const effect = { cancelled: false };
    const isCancelled = () => effect.cancelled;
    setBusy(true);
    setEvents([]);
    setIndex(0);
    const run = async () => {
      const created = await createDemoServer({ responses: scenario.responses, chunkDelayMs: 0, chunkSize: 14 });
      if (isCancelled()) {
        await created.dispose();
        return;
      }
      server.current = created;
      const collected: AssistantEvent[] = [];
      for await (const event of created.assistant.stream({ message: scenario.message, conversationId: `loop-${scenario.id}` })) collected.push(event);
      if (!isCancelled()) {
        setEvents(condense(collected));
        setBusy(false);
      }
    };
    run().catch((error: unknown) => {
      // The demo has nothing to show without its run; say so instead of spinning forever.
      console.error("Loop demo failed", error);
      if (!isCancelled()) setBusy(false);
    });
    return () => {
      effect.cancelled = true;
      void server.current?.dispose();
      server.current = undefined;
    };
  }, [scenario]);

  const current = events[index];
  const explained = current ? explain(current) : undefined;
  const last = events.length - 1;

  return (
    <div className="lab lab-loop">
      <div className="lab-controls">
        <div className="field">
          <span className="field-label">Pick a scenario</span>
          <div className="chips" role="group" aria-label="Scenario">
            {SCENARIOS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="chip"
                aria-pressed={item.id === scenario.id}
                onClick={() => {
                  setScenario(item);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <small>
            The user says: “{scenario.message}”
          </small>
        </div>
        <ol className="loop-stages" aria-label="Where the run is">
          {STAGES.map((stage) => (
            <li key={stage.id} data-active={explained?.stage === stage.id ? "true" : undefined}>
              {stage.label}
            </li>
          ))}
        </ol>
        <div className="loop-nav">
          <button
            type="button"
            className="button button-quiet button-small"
            disabled={busy || index === 0}
            onClick={() => {
              setIndex((value) => Math.max(0, value - 1));
            }}
          >
            Previous event
          </button>
          <span className="loop-count" aria-live="polite">
            {busy ? "Running…" : `Event ${index + 1} of ${events.length}`}
          </span>
          <button
            type="button"
            className="button button-small"
            disabled={busy || index >= last}
            onClick={() => {
              setIndex((value) => Math.min(last, value + 1));
            }}
          >
            Next event
          </button>
        </div>
        {explained && (
          <div className="result" aria-live="polite">
            <p className="result-title">{explained.title}</p>
            <p>{explained.text}</p>
          </div>
        )}
      </div>
      <div className="lab-output">
        <p className="field-label">Events from assistant.stream(), in order</p>
        <ol className="event-rows loop-events">
          {events.map((event, position) => (
            <li key={position} data-current={position === index ? "true" : undefined}>
              <button
                type="button"
                className="loop-event"
                aria-current={position === index ? "step" : undefined}
                onClick={() => {
                  setIndex(position);
                }}
              >
                <code className={`event-tag event-${eventFamily(event.type)}`}>{event.type}</code>
                <span className="event-summary">{event.type === "text.delta" ? JSON.stringify(event.delta) : "step" in event ? `step ${event.step}` : ""}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
