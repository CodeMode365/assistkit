import { useEffect, useId, useState, type ReactNode } from "react";
import { z } from "zod";
import { SESSION_HEADER } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { createDemoServer, DEMO_ENDPOINT, type DemoServer } from "./runtime";

interface Endpoint {
  readonly id: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly body?: string | undefined;
  readonly stream?: boolean | undefined;
  readonly note: string;
}

const ENDPOINTS: readonly Endpoint[] = [
  { id: "health", method: "GET", path: "/health", note: "Is the assistant ready? For load balancers. No session needed." },
  { id: "config", method: "GET", path: "/config", note: "Public settings for the chat window. Never contains secrets." },
  { id: "sessions", method: "POST", path: "/sessions", note: "A signed token for a visitor without an account. The explorer keeps it and sends it from now on." },
  { id: "chat", method: "POST", path: "/chat", body: '{ "message": "Where is order 42?", "conversationId": "{conversation}" }', note: "Send a message and wait for the whole answer." },
  {
    id: "stream",
    method: "POST",
    path: "/chat/stream",
    body: '{ "message": "What time is it?", "conversationId": "{conversation}" }',
    stream: true,
    note: "The same, as Server-Sent Events.",
  },
  { id: "list", method: "GET", path: "/conversations?limit=20", note: "This visitor's conversations, newest first." },
  { id: "get", method: "GET", path: "/conversations/{conversation}", note: "One conversation with its messages and any pending approvals." },
  {
    id: "approve",
    method: "POST",
    path: "/conversations/{conversation}/approvals",
    body: '{ "decisions": [{ "toolCallId": "{toolCall}", "approved": true }] }',
    note: "Answer a pending approval. Send “Cancel order 7” to /chat first.",
  },
  { id: "delete", method: "DELETE", path: "/conversations/{conversation}", note: "Delete a conversation. Answers 204 with no body." },
];

const FIRST = ENDPOINTS[0] as Endpoint;

interface Result {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
  readonly ms: number;
}

const SHOWN_HEADERS = new Set(["content-type", "cache-control", "allow", "retry-after", "x-accel-buffering"]);

function fill(template: string, conversation: string, toolCall: string): string {
  return template.replaceAll("{conversation}", conversation).replaceAll("{toolCall}", toolCall);
}

function pretty(text: string, contentType: string): string {
  if (!contentType.includes("json")) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Sends real requests to a real AssistKit handler running in this tab. */
export default function ApiExplorer(): ReactNode {
  const [server, setServer] = useState<DemoServer | undefined>(undefined);
  const [endpoint, setEndpoint] = useState<Endpoint>(FIRST);
  const [path, setPath] = useState(FIRST.path);
  const [body, setBody] = useState("");
  const [token, setToken] = useState<string | undefined>(undefined);
  const [sendToken, setSendToken] = useState(true);
  const [conversation] = useState(() => crypto.randomUUID());
  const [toolCall, setToolCall] = useState("call_…");
  const [result, setResult] = useState<Result | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const id = useId();

  useEffect(() => {
    let created: DemoServer | undefined;
    let cancelled = false;
    createDemoServer({ chunkDelayMs: 4 }).then(
      (value) => {
        created = value;
        if (cancelled) void value.dispose();
        else setServer(value);
      },
      (error: unknown) => {
        console.error("API explorer server failed to start", error);
      },
    );
    return () => {
      cancelled = true;
      if (created) void created.dispose();
    };
  }, []);

  const choose = (next: Endpoint): void => {
    setEndpoint(next);
    setPath(fill(next.path, conversation, toolCall));
    setBody(next.body === undefined ? "" : fill(next.body, conversation, toolCall));
    setResult(undefined);
  };

  const send = async (): Promise<void> => {
    if (!server) return;
    const headers: Record<string, string> = {};
    if (endpoint.method === "POST") headers["content-type"] = "application/json";
    if (endpoint.stream === true) headers.accept = "text/event-stream";
    if (sendToken && token !== undefined) headers[SESSION_HEADER] = token;
    const started = performance.now();
    const response = await server.fetch(`${DEMO_ENDPOINT}${path}`, {
      method: endpoint.method,
      headers,
      ...(endpoint.method === "POST" ? { body } : {}),
    });
    const text = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    setResult({
      status: response.status,
      headers: [...response.headers.entries()].filter(([name]) => SHOWN_HEADERS.has(name)),
      body: pretty(text, contentType),
      ms: Math.round(performance.now() - started),
    });
    if (endpoint.id === "sessions" && response.ok) {
      setToken(z.object({ token: z.string() }).parse(JSON.parse(text)).token);
    }
    // Remember a pending approval's id so the approvals request is ready to send.
    const pending = /"toolCallId"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    if (pending !== undefined && text.includes("awaiting_approval")) setToolCall(pending);
  };

  const sendNow = (): void => {
    setBusy(true);
    send()
      .catch((error: unknown) => {
        setResult({ status: 0, headers: [], body: error instanceof Error ? error.message : String(error), ms: 0 });
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
          sendNow();
        }}
      >
        <div className="field">
          <span className="field-label">Endpoint</span>
          <ul className="endpoint-list">
            {ENDPOINTS.map((item) => (
              <li key={item.id}>
                <button type="button" aria-pressed={item.id === endpoint.id} onClick={() => choose(item)}>
                  <span className={`method method-${item.method.toLowerCase()}`}>{item.method}</span>
                  <code>{item.path.replace("?limit=20", "")}</code>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <p className="lab-summary">{endpoint.note}</p>
        <label className="field" htmlFor={`${id}-path`}>
          <span>
            {endpoint.method} {DEMO_ENDPOINT}
          </span>
          <input
            id={`${id}-path`}
            type="text"
            spellCheck={false}
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
            }}
          />
        </label>
        {endpoint.method === "POST" && endpoint.body !== undefined && (
          <label className="field" htmlFor={`${id}-body`}>
            <span>Body (JSON)</span>
            <textarea
              id={`${id}-body`}
              rows={4}
              spellCheck={false}
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
              }}
            />
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={sendToken}
            disabled={token === undefined}
            onChange={(event) => {
              setSendToken(event.target.checked);
            }}
          />
          <span>
            Send <code>{SESSION_HEADER}</code> {token === undefined ? "(call POST /sessions first)" : `(${token.slice(0, 10)}…)`}
          </span>
        </label>
        <button type="submit" className="button" disabled={!server || busy}>
          {busy ? "Sending…" : "Send request"}
        </button>
      </form>
      <div className="lab-output">
        {result === undefined ? (
          <p className="muted">Start with GET /health, then POST /sessions, then POST /chat. Without a session, most endpoints answer 401.</p>
        ) : (
          <>
            <div className={result.status >= 200 && result.status < 300 ? "result result-ok" : "result result-bad"} role="status" aria-live="polite">
              <p className="result-title">
                {result.status === 0 ? "The request failed" : `HTTP ${String(result.status)}`} <span className="muted">in {result.ms} ms</span>
              </p>
              {result.headers.map(([name, value]) => (
                <p key={name} className="header-line">
                  <code>
                    {name}: {value}
                  </code>
                </p>
              ))}
            </div>
            {result.body !== "" && <CodeBlock title="Response body" lang={result.body.startsWith("event:") ? "text" : "json"} code={result.body} />}
          </>
        )}
      </div>
    </div>
  );
}
