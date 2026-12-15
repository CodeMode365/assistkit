import { describe, expect, it } from "vitest";
import { encodeSSE, encodeSSEComment, readSSE, SSEParser, type SSEMessage } from "@assistkit/core";

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<SSEMessage[]> {
  const out: SSEMessage[] = [];
  for await (const message of readSSE(stream, signal)) out.push(message);
  return out;
}

describe("SSE codec", () => {
  it("round-trips events with multi-line data", () => {
    const encoded = encodeSSE({ event: "text.delta", data: "line one\nline two", id: "7" });
    expect(encoded).toBe("id: 7\nevent: text.delta\ndata: line one\ndata: line two\n\n");
    const parser = new SSEParser();
    expect(parser.push(encoded)).toEqual([{ event: "text.delta", data: "line one\nline two", id: "7" }]);
  });

  it("strips newlines from event names so a field cannot inject another field", () => {
    expect(encodeSSE({ event: "a\ndata: injected", data: "x" })).toBe("event: a data: injected\ndata: x\n\n");
  });

  it("parses messages split across arbitrary chunk boundaries and CRLF endings", async () => {
    const raw = 'event: one\r\ndata: {"a":1}\r\n\r\n: comment\r\ndata: second\r\n\r\n';
    const chunks = raw.split("").map((char) => char);
    expect(await collect(streamOf(chunks))).toEqual([
      { event: "one", data: '{"a":1}' },
      { data: "second" },
    ]);
  });

  it("ignores comments, empty events and unknown fields; flushes a trailing message", async () => {
    const messages = await collect(streamOf([": keepalive\n\n", "foo: bar\n\n", "data: tail"]));
    expect(messages).toEqual([{ data: "tail" }]);
    expect(encodeSSEComment("ping")).toBe(": ping\n\n");
  });

  it("decodes multi-byte UTF-8 split between chunks", async () => {
    const bytes = new TextEncoder().encode("data: héllo ✓\n\n");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 8));
        controller.enqueue(bytes.slice(8));
        controller.close();
      },
    });
    expect(await collect(stream)).toEqual([{ data: "héllo ✓" }]);
  });

  it("stops reading when the signal aborts", async () => {
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({
      pull(streamController) {
        streamController.enqueue(new TextEncoder().encode("data: tick\n\n"));
      },
    });
    const received: string[] = [];
    await expect(
      (async () => {
        for await (const message of readSSE(stream, controller.signal)) {
          received.push(message.data);
          if (received.length === 3) controller.abort();
        }
      })(),
    ).rejects.toMatchObject({ code: "ABORTED" });
    expect(received).toHaveLength(3);
  });
});
