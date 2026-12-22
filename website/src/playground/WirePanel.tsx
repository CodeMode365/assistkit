import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { eventFamily } from "../components/content";
import { EVENT_MEANING, summarise, type WireEvent, type WireExchange } from "./wire";

interface DisplayRow {
  readonly key: number;
  readonly type: string;
  readonly summary: string;
  readonly raw: string;
  readonly count: number;
}

/** Merges runs of text.delta into one row, so the list stays readable while text streams. */
function rows(events: readonly WireEvent[], group: boolean): DisplayRow[] {
  const out: DisplayRow[] = [];
  for (const event of events) {
    const previous = out.at(-1);
    if (group && event.type === "text.delta" && previous?.type === "text.delta") {
      const delta = (event.data as { delta?: unknown }).delta;
      const joined = JSON.parse(previous.summary) as string;
      out[out.length - 1] = {
        ...previous,
        summary: JSON.stringify(joined + (typeof delta === "string" ? delta : "")),
        raw: previous.raw + event.raw,
        count: previous.count + 1,
      };
      continue;
    }
    out.push({ key: event.key, type: event.type, summary: summarise(event.type, event.data), raw: event.raw, count: 1 });
  }
  return out;
}

function useStickToBottom(dependency: unknown): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    if (nearBottom) element.scrollTop = element.scrollHeight;
  }, [dependency]);
  return ref;
}

/** The streamed events, colour-coded by family, each expandable to its raw wire form. */
export function EventList({ events, empty }: { readonly events: readonly WireEvent[]; readonly empty?: ReactNode }): ReactNode {
  const [group, setGroup] = useState(true);
  const list = rows(events, group);
  const scroller = useStickToBottom(events.length);
  return (
    <div className="wire-events">
      <div className="wire-toolbar">
        <label className="check">
          <input
            type="checkbox"
            checked={group}
            onChange={(event) => {
              setGroup(event.target.checked);
            }}
          />
          Group text pieces
        </label>
        <span className="wire-count">{events.length} events</span>
      </div>
      <div ref={scroller} className="wire-scroll" tabIndex={0} role="log" aria-label="Streamed events" aria-live="off">
        {list.length === 0 ? (
          <p className="wire-empty">{empty ?? "Send a message to see the events arrive."}</p>
        ) : (
          <ol className="event-rows">
            {list.map((row) => (
              <li key={row.key} className={`event-row event-row-${eventFamily(row.type)}`}>
                <details>
                  <summary>
                    <code className={`event-tag event-${eventFamily(row.type)}`}>{row.type}</code>
                    {row.count > 1 && <span className="event-times">×{row.count}</span>}
                    <span className="event-summary">{row.summary}</span>
                  </summary>
                  <p className="event-meaning">{EVENT_MEANING[row.type] ?? "An event from the server."}</p>
                  <pre className="event-raw">{row.raw}</pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

function statusFamily(status: number | undefined): string {
  if (status === undefined) return "run";
  if (status >= 400) return "error";
  return "text";
}

function pretty(body: string | undefined): string {
  if (body === undefined || body === "") return "";
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

/** Every HTTP request the browser client made, with status and bodies. */
export function HttpList({ exchanges }: { readonly exchanges: readonly WireExchange[] }): ReactNode {
  const scroller = useStickToBottom(exchanges.length);
  return (
    <div ref={scroller} className="wire-scroll" tabIndex={0} role="log" aria-label="HTTP requests" aria-live="off">
      {exchanges.length === 0 ? (
        <p className="wire-empty">No requests yet.</p>
      ) : (
        <ol className="http-rows">
          {exchanges.map((exchange) => (
            <li key={exchange.id}>
              <details>
                <summary>
                  <span className="http-method">{exchange.method}</span>
                  <span className="http-path">{exchange.path}</span>
                  <code className={`event-tag event-${statusFamily(exchange.status)}`}>{exchange.status ?? "…"}</code>
                </summary>
                {exchange.requestBody !== undefined && (
                  <>
                    <p className="http-label">Request body</p>
                    <pre className="event-raw">{pretty(exchange.requestBody)}</pre>
                  </>
                )}
                <p className="http-label">
                  Response{exchange.contentType ? `, ${exchange.contentType.split(";")[0] ?? ""}` : ""}
                  {exchange.status === 401 ? ": no session yet, so the client asks for one and retries" : ""}
                </p>
                <pre className="event-raw">{exchange.streamed ? exchange.responseBody : pretty(exchange.responseBody) || "(empty)"}</pre>
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
