import { useCallback, useRef, useState } from "react";
import { encodeSSE, SSEParser } from "@assistkit/core";
import type { WireEntry } from "./runtime";

export interface WireEvent {
  readonly key: number;
  /** The HTTP request this event belongs to. */
  readonly requestId: number;
  readonly type: string;
  readonly data: unknown;
  /** The event as it travelled over the wire. */
  readonly raw: string;
}

export interface WireExchange {
  readonly id: number;
  readonly method: string;
  readonly path: string;
  readonly requestBody: string | undefined;
  readonly status: number | undefined;
  readonly contentType: string | undefined;
  readonly responseBody: string | undefined;
  readonly streamed: boolean;
}

export interface WireLog {
  readonly exchanges: readonly WireExchange[];
  readonly events: readonly WireEvent[];
  readonly onWire: (entry: WireEntry) => void;
  readonly clear: () => void;
}

const MAX_EVENTS = 600;
const MAX_STREAM_TEXT = 20_000;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Collects what the demo server sends and receives. Streamed bodies are parsed with the real
 * `SSEParser` from @assistkit/core, the same parser the browser client uses.
 */
export function useWireLog(): WireLog {
  const [exchanges, setExchanges] = useState<readonly WireExchange[]>([]);
  const [events, setEvents] = useState<readonly WireEvent[]>([]);
  const parsers = useRef(new Map<number, SSEParser>());
  const nextKey = useRef(1);

  const onWire = useCallback((entry: WireEntry) => {
    if (entry.kind === "request") {
      setExchanges((list) => [
        ...list,
        { id: entry.id, method: entry.method, path: entry.path, requestBody: entry.body, status: undefined, contentType: undefined, responseBody: undefined, streamed: false },
      ]);
      return;
    }
    if (entry.kind === "response") {
      const streamed = entry.contentType.includes("text/event-stream");
      if (streamed) parsers.current.set(entry.id, new SSEParser());
      setExchanges((list) =>
        list.map((exchange) => (exchange.id === entry.id ? { ...exchange, status: entry.status, contentType: entry.contentType, responseBody: entry.body ?? "", streamed } : exchange)),
      );
      return;
    }
    setExchanges((list) =>
      list.map((exchange) =>
        exchange.id === entry.id ? { ...exchange, responseBody: ((exchange.responseBody ?? "") + entry.text).slice(-MAX_STREAM_TEXT) } : exchange,
      ),
    );
    const parser = parsers.current.get(entry.id);
    if (!parser) return;
    const messages = parser.push(entry.text);
    if (messages.length === 0) return;
    const parsed = messages.map((message) => {
      const key = nextKey.current;
      nextKey.current += 1;
      return { key, requestId: entry.id, type: message.event ?? "message", data: parseJson(message.data), raw: encodeSSE(message) };
    });
    setEvents((list) => [...list, ...parsed].slice(-MAX_EVENTS));
  }, []);

  const clear = useCallback(() => {
    parsers.current.clear();
    setExchanges([]);
    setEvents([]);
  }, []);

  return { exchanges, events, onWire, clear };
}

export const EVENT_MEANING: Readonly<Record<string, string>> = {
  "run.started": "The server accepted the message and started a run.",
  "text.delta": "A piece of the answer. The interface appends it to the message on screen.",
  "tool.started": "The model asked for a tool, and your server code is running it now.",
  "tool.completed": "The tool finished: success, error, or denied by a permission check.",
  "approval.required": "The run is paused. Someone must approve or deny the action before it continues.",
  "run.completed": "The run is finished. This event carries the final message and token usage.",
  error: "The run failed. The message is safe to show to the user; details stay in server logs.",
};

/** One-line summary of an event's data, for the event list. */
export function summarise(type: string, data: unknown): string {
  if (typeof data !== "object" || data === null) return "";
  const record = data as Record<string, unknown>;
  const text = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");
  switch (type) {
    case "run.started":
      return record["conversationId"] === undefined ? "no conversation id" : `conversation ${text(record["conversationId"])}`;
    case "text.delta":
      return JSON.stringify(record["delta"]);
    case "tool.started":
      return text(record["toolName"]);
    case "tool.completed":
      return `${text(record["toolName"])}: ${text(record["status"])} in ${text(record["durationMs"])} ms`;
    case "approval.required": {
      const approvals = Array.isArray(record["approvals"]) ? (record["approvals"] as { description?: unknown }[]) : [];
      return approvals.map((approval) => text(approval.description)).join(", ");
    }
    case "run.completed": {
      const result = (record["result"] ?? {}) as Record<string, unknown>;
      const usage = (result["usage"] ?? {}) as Record<string, unknown>;
      return `${text(result["status"])}${usage["totalTokens"] === undefined ? "" : `, ${text(usage["totalTokens"])} tokens`}`;
    }
    case "error": {
      const error = (record["error"] ?? {}) as Record<string, unknown>;
      return `${text(error["code"])}: ${text(error["message"])}`;
    }
    default:
      return "";
  }
}
