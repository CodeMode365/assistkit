import { useEffect, useRef, useState, type ReactNode } from "react";
import { AssistantProvider, AssistantWindow, useChat, type UiConfig } from "@assistkit/react";
import type { TelemetryEvent } from "@assistkit/server";
import { EventTag } from "../components/content";
import "@assistkit/react/styles.css";
import { useDocsTheme } from "../lib/theme";
import { DEMO_ENDPOINT, type DemoServer, type DemoServerOptions } from "./runtime";
import { useDemoServer } from "./useDemoServer";
import { useWireLog, type WireLog } from "./wire";
import { EventList, HttpList } from "./WirePanel";

export type WireView = "events" | "http" | "state" | "telemetry";

/** The docs' colours for the widget, so demos match the page in light and dark mode. */
export function useDemoUi(overrides: UiConfig = {}): UiConfig {
  const theme = useDocsTheme();
  return {
    theme,
    fontFamily: "var(--font)",
    ...overrides,
    colors: { primary: "#0b7a75", primaryText: "#ffffff", ...overrides.colors },
    darkColors: {
      primary: "#4fd1c5",
      primaryText: "#0b1f1d",
      background: "#15131d",
      surface: "#1e1b29",
      border: "#36314a",
      assistantBubble: "#282436",
      ...overrides.darkColors,
    },
  };
}

function statusFamily(status: string): string {
  if (status === "error") return "error";
  if (status === "awaiting_approval") return "approval";
  if (status === "idle") return "run";
  return "text";
}

/** The browser chat store's state, as `useChat()` returns it. */
function StateView(): ReactNode {
  const chat = useChat();
  const state = {
    status: chat.status,
    conversationId: chat.conversationId,
    messages: chat.messages.map((message) => ({
      role: message.role,
      status: message.status,
      content: message.content.length > 80 ? `${message.content.slice(0, 80)}…` : message.content,
    })),
    pendingApprovals: chat.pendingApprovals,
    tools: chat.tools,
    error: chat.error,
  };
  return (
    <div className="wire-scroll" tabIndex={0} role="region" aria-label="Chat store state">
      <p className="state-status">
        <span>status</span> <code className={`event-tag event-${statusFamily(chat.status)}`}>{chat.status}</code>
      </p>
      <pre className="event-raw state-json">{JSON.stringify(state, null, 2)}</pre>
    </div>
  );
}

function telemetryText(event: TelemetryEvent): string {
  switch (event.type) {
    case "run.started":
      return `${event.scope.tenantId}/${event.scope.userId}`;
    case "run.completed": {
      const cost = event.estimatedCostUsd === undefined ? "" : `, about $${event.estimatedCostUsd.toFixed(5)}`;
      return `${event.status} in ${String(event.durationMs)} ms, ${String(event.steps)} steps, ${String(event.usage?.totalTokens ?? 0)} tokens${cost}`;
    }
    case "run.failed":
      return `${event.code}: ${event.message}`;
    case "provider.request":
      return `${event.provider} ${event.model}, step ${String(event.step)}${event.streaming ? ", streaming" : ""}`;
    case "provider.response":
      return `${String(event.latencyMs)} ms, ${String(event.usage?.totalTokens ?? 0)} tokens, ${event.finishReason}`;
    case "provider.error":
      return `${event.code} after ${String(event.latencyMs)} ms`;
    case "tool.started":
      return event.toolName;
    case "tool.completed":
      return `${event.toolName}: ${event.status} in ${String(event.durationMs)} ms${event.errorCode === undefined ? "" : ` (${event.errorCode})`}`;
    case "approval.required":
      return event.toolNames.join(", ");
  }
}

/** Operational events from assistant.on("*"): what you would send to logs and metrics. */
function TelemetryView({ server }: { readonly server: DemoServer }): ReactNode {
  const [events, setEvents] = useState<readonly { key: number; event: TelemetryEvent }[]>([]);
  const nextKey = useRef(1);
  useEffect(
    () =>
      server.assistant.on("*", (event) => {
        const key = nextKey.current;
        nextKey.current += 1;
        setEvents((current) => [...current.slice(-199), { key, event }]);
      }),
    [server],
  );
  return (
    <div className="wire-scroll" tabIndex={0} role="log" aria-label="Telemetry events" aria-live="off">
      {events.length === 0 ? (
        <p className="wire-empty">Send a message to see what your logs and metrics would receive.</p>
      ) : (
        <ol className="event-rows">
          {events.map(({ key, event }) => (
            <li key={key} className="event-row event-row-plain">
              <EventTag type={event.type} />
              <span className="event-summary">{telemetryText(event)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const VIEW_LABELS: Record<WireView, string> = { events: "Events", http: "HTTP", state: "State", telemetry: "Telemetry" };

/** Must render inside the AssistantProvider, so the State view reads the same store as the chat. */
function WireTabs({ log, views, server }: { readonly log: WireLog; readonly views: readonly WireView[]; readonly server: DemoServer }): ReactNode {
  const [view, setView] = useState<WireView>(views[0] ?? "events");
  return (
    <div className="wire">
      <div className="wire-head">
        <div className="segmented" role="group" aria-label="What to show">
          {views.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === view}
              onClick={() => {
                setView(item);
              }}
            >
              {VIEW_LABELS[item]}
            </button>
          ))}
        </div>
      </div>
      {view === "events" && <EventList events={log.events} />}
      {view === "http" && <HttpList exchanges={log.exchanges} />}
      {view === "state" && <StateView />}
      {view === "telemetry" && <TelemetryView server={server} />}
    </div>
  );
}

export interface LiveChatProps {
  /** Assistant and handler settings for this demo. */
  readonly options?: Omit<DemoServerOptions, "onWire"> | undefined;
  readonly ui?: UiConfig | undefined;
  /** Panels next to the chat. An empty list hides the side panel. */
  readonly views?: readonly WireView[] | undefined;
  readonly height?: number | undefined;
  /** Changing it restarts the demo server, for example after a setting changed. */
  readonly restartKey?: string | undefined;
  /** Extra controls under the chat, with access to the running server. */
  readonly actions?: ((server: DemoServer) => ReactNode) | undefined;
}

/**
 * The React chat window talking to a real AssistKit server inside this tab, next to a live view of
 * the HTTP traffic, the streamed events and the client's state.
 */
export function LiveChat({ options, ui, views = ["events", "http", "state"], height = 480, restartKey = "", actions }: LiveChatProps): ReactNode {
  const log = useWireLog();
  const [run, setRun] = useState(0);
  const key = `${restartKey}:${run}`;
  const { server, error } = useDemoServer(() => ({ ...options, onWire: log.onWire }), key);
  const demoUi = useDemoUi(ui);

  const reset = (): void => {
    log.clear();
    setRun((value) => value + 1);
  };

  if (error !== undefined) return <p className="demo-failed">The demo server did not start: {error}</p>;
  if (!server) {
    return (
      <p className="demo-loading" style={{ minHeight: height }}>
        Starting the in-tab server…
      </p>
    );
  }
  return (
    <AssistantProvider key={key} endpoint={DEMO_ENDPOINT} fetch={server.fetch} anonymous={{ storage: null }} persistConversation={false} ui={demoUi}>
      <div className={views.length > 0 ? "live-chat" : "live-chat live-chat-single"}>
        <div className="live-chat-main">
          <div className="chat-frame" style={{ height }}>
            <AssistantWindow />
          </div>
          <div className="live-chat-actions">
            <button type="button" className="button button-quiet button-small" onClick={reset}>
              Start over
            </button>
            {actions?.(server)}
          </div>
        </div>
        {views.length > 0 && <WireTabs log={log} views={views} server={server} />}
      </div>
    </AssistantProvider>
  );
}
