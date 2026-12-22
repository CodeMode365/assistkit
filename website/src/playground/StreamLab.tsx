import { useRef, useState, type ReactNode } from "react";
import type { AssistantEvent, AssistantStream } from "@assistkit/server";
import { EventTag } from "../components/content";
import { DEMO_ENDPOINT } from "./runtime";
import { useDemoServer } from "./useDemoServer";
import { useWireLog } from "./wire";
import { EventList } from "./WirePanel";

const QUESTIONS = ["What time is it?", "What's the weather in Paris?", "Where is order 99?", "Tell me a story"] as const;

interface Row {
  readonly key: number;
  readonly type: string;
  readonly text: string;
  readonly count: number;
}

function describe(event: AssistantEvent): string {
  switch (event.type) {
    case "run.started":
      return `conversationId: ${event.conversationId ?? "none (stateless run)"}`;
    case "step.started":
      return `step ${String(event.step)}: asking the model`;
    case "text.delta":
      return event.delta;
    case "tool.started":
      return `${event.toolName}(${JSON.stringify(event.arguments)})`;
    case "tool.completed":
      return `${event.toolName}: ${event.status}, ${String(event.durationMs)} ms, ${JSON.stringify(event.status === "success" ? event.result : event.error)}`;
    case "approval.required":
      return event.approvals.map((call) => call.description).join(", ");
    case "step.completed":
      return `step ${String(event.step)} finished: ${event.finishReason}`;
    case "run.completed":
      return `status ${event.result.status}, ${String(event.result.steps)} steps, ${String(event.result.toolCalls.length)} tool calls`;
    case "error":
      return `${event.error.code}: ${event.error.message}`;
  }
}

/** Runs one question twice: through assistant.stream() and through the HTTP handler, side by side. */
export default function StreamLab(): ReactNode {
  const log = useWireLog();
  const { server, error } = useDemoServer(
    () => ({
      handler: { authenticate: () => ({ userId: "stream-lab" }) },
      chunkDelayMs: 45,
      onWire: log.onWire,
    }),
    "stream-lab",
  );
  const [rows, setRows] = useState<readonly Row[]>([]);
  const [running, setRunning] = useState(false);
  const active = useRef<{ run: AssistantStream; http: AbortController } | undefined>(undefined);
  const nextKey = useRef(1);

  const add = (event: AssistantEvent): void => {
    const text = describe(event);
    setRows((current) => {
      const last = current.at(-1);
      if (event.type === "text.delta" && last?.type === "text.delta") {
        return [...current.slice(0, -1), { ...last, text: last.text + text, count: last.count + 1 }];
      }
      const key = nextKey.current;
      nextKey.current += 1;
      return [...current, { key, type: event.type, text, count: 1 }];
    });
  };

  const start = (question: string): void => {
    if (!server || running) return;
    setRows([]);
    log.clear();
    setRunning(true);
    const run = server.assistant.stream({ message: question, principal: { userId: "stream-lab" } });
    const http = new AbortController();
    active.current = { run, http };

    const serverSide = (async () => {
      for await (const event of run) add(event);
    })();
    const wireSide = (async () => {
      const response = await server.fetch(`${DEMO_ENDPOINT}/chat/stream`, {
        method: "POST",
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ message: question }),
        signal: http.signal,
      });
      // Reading the body is what moves the stream; the wire log sees each chunk as it passes.
      const reader = response.body?.getReader();
      if (!reader) return;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
      }
    })().catch((reason: unknown) => {
      // Stopping aborts the request on purpose; anything else is shown in the panel.
      if (!http.signal.aborted) console.error("Stream lab request failed", reason);
    });
    void Promise.allSettled([serverSide, wireSide]).then(() => {
      active.current = undefined;
      setRunning(false);
    });
  };

  const stop = (): void => {
    active.current?.run.abort();
    active.current?.http.abort();
  };

  if (error !== undefined) return <p className="demo-failed">The demo server did not start: {error}</p>;
  return (
    <div className="lab lab-stack">
      <div className="field">
        <span className="field-label" id="stream-lab-questions">
          Ask
        </span>
        <div className="chips" role="group" aria-labelledby="stream-lab-questions">
          {QUESTIONS.map((question) => (
            <button
              key={question}
              type="button"
              className="chip"
              disabled={!server || running}
              onClick={() => {
                start(question);
              }}
            >
              {question}
            </button>
          ))}
          <button type="button" className="button button-small" disabled={!running} onClick={stop}>
            Stop
          </button>
        </div>
      </div>
      <div className="compare">
        <section aria-labelledby="stream-lab-server">
          <h4 id="stream-lab-server" className="compare-title">
            On your server: <code>assistant.stream()</code>
          </h4>
          <div className="wire-events">
            <div className="wire-toolbar">
              <span>Includes tool arguments and results</span>
              <span className="wire-count">{rows.length} rows</span>
            </div>
            <div className="wire-scroll" tabIndex={0} role="log" aria-label="Server events" aria-live="off">
              {rows.length === 0 ? (
                <p className="wire-empty">Pick a question.</p>
              ) : (
                <ol className="event-rows">
                  {rows.map((row) => (
                    <li key={row.key} className="event-row event-row-plain">
                      <EventTag type={row.type} />
                      {row.count > 1 && <span className="event-times">×{row.count}</span>}
                      <span className="event-summary">{row.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        </section>
        <section aria-labelledby="stream-lab-wire">
          <h4 id="stream-lab-wire" className="compare-title">
            In the browser: <code>POST /chat/stream</code>
          </h4>
          <EventList events={log.events} empty={<p className="muted">The same question, through the HTTP handler.</p>} />
        </section>
      </div>
    </div>
  );
}
