import { useEffect, useRef, useState, type ReactNode } from "react";
import { createAssistantClient, createChatStore, type ChatState, type ChatStore } from "@assistkit/client";
import { createDemoServer, DEMO_ENDPOINT, type DemoServer } from "./runtime";

const QUESTIONS = ["What time is it?", "Where is order 42?", "Cancel order 7", "Tell me a story"] as const;

interface Change {
  readonly key: number;
  readonly status: ChatState["status"];
  readonly note: string;
}

function noteFor(previous: ChatState | undefined, next: ChatState): string {
  const last = next.messages.at(-1);
  if (previous?.status !== next.status) return `status → ${next.status}`;
  if (next.tools.length !== previous.tools.length || next.tools.some((tool, index) => tool.status !== previous.tools[index]?.status)) {
    return `tools: ${next.tools.map((tool) => `${tool.toolName} ${tool.status}`).join(", ")}`;
  }
  if (last && last.content !== previous.messages.at(-1)?.content) return `message text: ${String(last.content.length)} characters`;
  return "state changed";
}

/** createChatStore without any framework: plain subscribe and getState. */
export default function StoreLab(): ReactNode {
  const [server, setServer] = useState<DemoServer | undefined>(undefined);
  const [store, setStore] = useState<ChatStore | undefined>(undefined);
  const [state, setState] = useState<ChatState | undefined>(undefined);
  const [changes, setChanges] = useState<readonly Change[]>([]);
  const nextKey = useRef(1);

  useEffect(() => {
    let created: DemoServer | undefined;
    let cancelled = false;
    createDemoServer({ chunkDelayMs: 40 }).then(
      (value) => {
        created = value;
        if (cancelled) void value.dispose();
        else setServer(value);
      },
      (error: unknown) => {
        console.error("Store lab server failed to start", error);
      },
    );
    return () => {
      cancelled = true;
      if (created) void created.dispose();
    };
  }, []);

  useEffect(() => {
    if (!server) return;
    const client = createAssistantClient({ endpoint: DEMO_ENDPOINT, fetch: server.fetch, anonymous: { storage: null } });
    const chat = createChatStore(client);
    let previous: ChatState | undefined = chat.getState();
    setStore(chat);
    setState(previous);
    const unsubscribe = chat.subscribe(() => {
      const next = chat.getState();
      const note = noteFor(previous, next);
      previous = next;
      setState(next);
      const key = nextKey.current;
      nextKey.current += 1;
      setChanges((current) => {
        const last = current.at(-1);
        // Text arrives in many small pieces; keep one line for a run of them.
        if (last && note.startsWith("message text") && last.note.startsWith("message text")) return [...current.slice(0, -1), { ...last, note }];
        return [...current.slice(-80), { key, status: next.status, note }];
      });
    });
    return () => {
      unsubscribe();
      chat.destroy();
    };
  }, [server]);

  const busy = state?.status === "submitting" || state?.status === "streaming";

  return (
    <div className="lab">
      <div className="lab-controls">
        <div className="field">
          <span className="field-label">store.send()</span>
          <div className="chips">
            {QUESTIONS.map((question) => (
              <button
                key={question}
                type="button"
                className="chip"
                disabled={!store || busy}
                onClick={() => {
                  void store?.send(question);
                }}
              >
                {question}
              </button>
            ))}
          </div>
        </div>
        <div className="lab-buttons">
          <button type="button" className="button button-small" disabled={!busy} onClick={() => store?.stop()}>
            store.stop()
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={state?.status !== "awaiting_approval"}
            onClick={() => {
              const decisions = (state?.pendingApprovals ?? []).map((approval) => ({ toolCallId: approval.toolCallId, approved: true }));
              void store?.respondToApprovals(decisions);
            }}
          >
            respondToApprovals(yes)
          </button>
          <button
            type="button"
            className="button button-quiet button-small"
            disabled={!store}
            onClick={() => {
              store?.startNew();
              setChanges([]);
            }}
          >
            store.startNew()
          </button>
        </div>
        <div>
          <p className="lab-summary">subscribe() calls, as they happen</p>
          <ol className="timeline" aria-live="off">
            {changes.length === 0 && <li className="muted">Send a message.</li>}
            {changes.map((change) => (
              <li key={change.key}>
                <span className="timeline-time">{change.status}</span>
                <span>{change.note}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
      <div className="lab-output">
        <p className="lab-summary">store.getState()</p>
        <pre className="sse-raw state-json">
          {state === undefined
            ? "Starting…"
            : JSON.stringify(
                { ...state, messages: state.messages.map((message) => ({ ...message, content: message.content.length > 120 ? `${message.content.slice(0, 120)}…` : message.content })) },
                null,
                2,
              )}
        </pre>
      </div>
    </div>
  );
}
