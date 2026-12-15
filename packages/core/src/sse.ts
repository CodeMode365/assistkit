/**
 * Server-Sent Events codec (https://html.spec.whatwg.org/multipage/server-sent-events.html).
 * Used by the HTTP handler to write events, by provider adapters to read vendor streams,
 * and by the browser client to read the assistant stream.
 */
import { throwIfAborted } from "./async.js";

export interface SSEMessage {
  readonly event?: string | undefined;
  readonly data: string;
  readonly id?: string | undefined;
  readonly retry?: number | undefined;
}

export function encodeSSE(message: SSEMessage): string {
  let out = "";
  if (message.id !== undefined) out += `id: ${stripNewlines(message.id)}\n`;
  if (message.event !== undefined) out += `event: ${stripNewlines(message.event)}\n`;
  if (message.retry !== undefined) out += `retry: ${Math.max(0, Math.floor(message.retry))}\n`;
  for (const line of message.data.split(/\r\n|\r|\n/)) out += `data: ${line}\n`;
  return `${out}\n`;
}

/** A comment line; ignored by parsers, keeps intermediaries from closing idle connections. */
export function encodeSSEComment(text = ""): string {
  return `: ${stripNewlines(text)}\n\n`;
}

function stripNewlines(value: string): string {
  return value.replace(/[\r\n]/g, " ");
}

/**
 * Incremental parser. Feed decoded text with `push`; complete messages are returned.
 * Handles chunks split anywhere, CRLF/CR/LF line endings, multi-line data and comments.
 */
export class SSEParser {
  #buffer = "";
  #data: string[] = [];
  #event: string | undefined;
  #id: string | undefined;
  #retry: number | undefined;
  #sawField = false;

  push(text: string): SSEMessage[] {
    this.#buffer += text;
    const messages: SSEMessage[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.#buffer);
      if (!match) break;
      // A lone trailing "\r" may be the first half of "\r\n"; wait for more input.
      if (match[0] === "\r" && match.index === this.#buffer.length - 1) break;
      const line = this.#buffer.slice(0, match.index);
      this.#buffer = this.#buffer.slice(match.index + match[0].length);
      const message = this.#line(line);
      if (message) messages.push(message);
    }
    return messages;
  }

  /** Flushes a final message that was not followed by a blank line. */
  end(): SSEMessage[] {
    const messages: SSEMessage[] = [];
    if (this.#buffer.length > 0) {
      const message = this.#line(this.#buffer);
      this.#buffer = "";
      if (message) messages.push(message);
    }
    const last = this.#dispatch();
    if (last) messages.push(last);
    return messages;
  }

  #line(rawLine: string): SSEMessage | undefined {
    const line = rawLine.startsWith("﻿") ? rawLine.slice(1) : rawLine;
    if (line === "") return this.#dispatch();
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    switch (field) {
      case "data":
        this.#data.push(value);
        this.#sawField = true;
        break;
      case "event":
        this.#event = value;
        this.#sawField = true;
        break;
      case "id":
        if (!value.includes("\0")) this.#id = value;
        this.#sawField = true;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.#retry = Number(value);
        break;
      default:
        break;
    }
    return undefined;
  }

  #dispatch(): SSEMessage | undefined {
    if (!this.#sawField || this.#data.length === 0) {
      this.#reset();
      return undefined;
    }
    const message: SSEMessage = {
      data: this.#data.join("\n"),
      ...(this.#event !== undefined && this.#event !== "" ? { event: this.#event } : {}),
      ...(this.#id !== undefined ? { id: this.#id } : {}),
      ...(this.#retry !== undefined ? { retry: this.#retry } : {}),
    };
    this.#reset();
    return message;
  }

  #reset(): void {
    this.#data = [];
    this.#event = undefined;
    this.#retry = undefined;
    this.#sawField = false;
  }
}

/** Reads a byte stream as SSE messages. Releases the reader on completion, error or abort. */
export async function* readSSE(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SSEMessage> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parser = new SSEParser();
  const onAbort = (): void => {
    reader.cancel(signal?.reason).catch(() => {
      // Cancellation races with stream completion; a failure to cancel an ended stream is expected.
    });
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      throwIfAborted(signal);
      const { value, done } = await reader.read();
      if (done) break;
      yield* parser.push(decoder.decode(value, { stream: true }));
    }
    throwIfAborted(signal);
    yield* parser.push(decoder.decode());
    yield* parser.end();
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

/** Reads newline-delimited JSON text lines from a byte stream (used by some providers). */
export async function* readLines(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      throwIfAborted(signal);
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        if (line.trim() !== "") yield line;
        index = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() !== "") yield buffer;
  } finally {
    reader.releaseLock();
  }
}
