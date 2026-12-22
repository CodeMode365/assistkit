import { describe, expect, it } from "vitest";
import { createAssistantClient, type StreamEvent } from "@assistkit/client";
import { MiniBuffer } from "../src/shims/buffer";
import { createDemoServer, DEMO_ENDPOINT, type WireEntry } from "../src/playground/runtime";

async function demoClient(onWire?: (entry: WireEntry) => void) {
  const server = await createDemoServer({ chunkDelayMs: 0, onWire });
  const client = createAssistantClient({ endpoint: DEMO_ENDPOINT, fetch: server.fetch, anonymous: { storage: null } });
  return { server, client };
}

describe("docs demo runtime", () => {
  it("answers through the real HTTP handler, using a tool", async () => {
    const { server, client } = await demoClient();
    const reply = await client.sendMessage({ message: "Where is order 42?" });
    expect(reply.status).toBe("completed");
    expect(reply.message.content).toContain("shipped");
    await server.dispose();
  });

  it("streams tool and text events over Server-Sent Events", async () => {
    const { server, client } = await demoClient();
    const types: StreamEvent["type"][] = [];
    for await (const event of client.streamMessage({ message: "Weather in Lisbon" })) types.push(event.type);
    expect(types[0]).toBe("run.started");
    expect(types).toContain("tool.started");
    expect(types).toContain("tool.completed");
    expect(types).toContain("text.delta");
    expect(types.at(-1)).toBe("run.completed");
    await server.dispose();
  });

  it("pauses for approval and resumes with the decision", async () => {
    const { server, client } = await demoClient();
    const paused = await client.sendMessage({ message: "Cancel order 42", conversationId: "approval-test" });
    expect(paused.status).toBe("awaiting_approval");
    const toolCallId = paused.pendingApprovals?.[0]?.toolCallId;
    expect(toolCallId).toBeDefined();
    const resumed = await client.respondToApprovals("approval-test", { decisions: [{ toolCallId: toolCallId ?? "", approved: true }] });
    expect(resumed.status).toBe("completed");
    expect(resumed.message.content).toContain("cancelled");
    await server.dispose();
  });

  it("reports requests, responses and streamed chunks to the wire tap", async () => {
    const entries: WireEntry[] = [];
    const { server, client } = await demoClient((entry) => entries.push(entry));
    for await (const _event of client.streamMessage({ message: "hello" })) {
      // drain
    }
    // The first chat request is refused (no session yet), then the client gets a session and retries.
    expect(entries.filter((entry) => entry.kind === "request").map((entry) => entry.path)).toEqual([
      `${DEMO_ENDPOINT}/chat/stream`,
      `${DEMO_ENDPOINT}/sessions`,
      `${DEMO_ENDPOINT}/chat/stream`,
    ]);
    const streamed = entries.flatMap((entry) => (entry.kind === "chunk" ? [entry.text] : [])).join("");
    expect(streamed).toContain("event: run.completed");
    await server.dispose();
  });

  it("lists conversations with cursors", async () => {
    const { server, client } = await demoClient();
    await client.sendMessage({ message: "hi", conversationId: "first" });
    await client.sendMessage({ message: "hi", conversationId: "second" });
    const page = await client.conversations.list({ limit: 1 });
    expect(page.conversations).toHaveLength(1);
    expect(page.nextCursor).toBeDefined();
    const next = await client.conversations.list({ limit: 1, cursor: page.nextCursor });
    expect(next.conversations).toHaveLength(1);
    expect(next.conversations[0]?.id).not.toBe(page.conversations[0]?.id);
    await server.dispose();
  });
});

describe("Buffer shim", () => {
  it("matches Node's base64url encoding both ways", () => {
    for (const text of ["0", "25", "123456789", "héllo wörld"]) {
      const encoded = MiniBuffer.from(text, "utf8").toString("base64url");
      expect(encoded).toBe(Buffer.from(text, "utf8").toString("base64url"));
      expect(MiniBuffer.from(encoded, "base64url").toString("utf8")).toBe(text);
    }
  });
});
