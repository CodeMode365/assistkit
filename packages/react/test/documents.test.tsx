import { render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { createMockProvider, type MockTurn } from "@assistkit/core/testing";
import { createKnowledge, text } from "@assistkit/knowledge";
import { createAssistant } from "@assistkit/server";
import { createAssistantHandler } from "@assistkit/server/http";
import type { StorageLike } from "@assistkit/client";
import { AssistantProvider, AssistantWindow, SourceList } from "@assistkit/react";

const SECRET = "react-test-secret-react-test-secret-0001";

function memory(): StorageLike {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) };
}

function readFile(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error("read failed"));
    reader.readAsArrayBuffer(blob);
  });
}

function setup(options: { uploads?: boolean; responses?: MockTurn[]; gate?: Promise<void> } = {}) {
  const knowledge = createKnowledge({
    embedder: { provider: createMockProvider({ embeddingDimensions: 64 }) },
    parsing: { isolation: "inline" },
    sources: [text({ name: "faq.md", url: "/faq", content: "# Refunds\nRefunds take ten days." })],
    uploads: { enabled: options.uploads ?? true, maxFileBytes: 1_000 },
  });
  const assistant = createAssistant({ name: "Docs", provider: createMockProvider(options.responses ? { responses: options.responses } : {}), knowledge });
  const handler = createAssistantHandler(assistant, { basePath: "/api", anonymous: { secret: SECRET } });
  // jsdom's AbortSignal and Blob are not the classes Node's Request accepts, so neither is forwarded as is.
  const fetchViaHandler: typeof fetch = async (input, init) => {
    const { signal: _signal, body, ...rest } = init ?? {};
    const url = input instanceof Request ? input.url : input;
    if (body instanceof Blob) await options.gate;
    const sent = body instanceof Blob ? new Uint8Array(await readFile(body)) : body;
    return handler(new Request(new URL(url, "http://app.test"), { ...rest, ...(sent != null ? { body: sent } : {}) }));
  };
  const persist = memory();
  const props = { endpoint: "/api", fetch: fetchViaHandler, anonymous: { storage: memory() }, persistConversation: persist };
  const view = render(
    <AssistantProvider {...props}>
      <AssistantWindow />
    </AssistantProvider>,
  );
  return { ...view, knowledge };
}

const picker = (container: HTMLElement): HTMLInputElement => container.querySelector<HTMLInputElement>("input[type=file]")!;

describe("documents in the chat window", () => {
  it("has no attach button when uploads are off", async () => {
    setup({ uploads: false });
    await screen.findByRole("heading", { name: "Docs" });
    expect(screen.queryByRole("button", { name: "Attach a document" })).toBeNull();
  });

  it("follows the server when uploads are turned on or off", async () => {
    const user = userEvent.setup();
    const { container, knowledge } = setup();
    const button = () => screen.queryByRole("button", { name: "Attach a document" });
    await screen.findByRole("button", { name: "Attach a document" });
    knowledge.setUploadsEnabled(false);
    // The page does not know yet: the server refuses, and the button goes away.
    await user.upload(picker(container), new File(["Hello"], "notes.txt", { type: "text/plain" }));
    await waitFor(() => expect(button()).toBeNull());
    expect(screen.getByText(/turned off/)).toBeTruthy();
    knowledge.setUploadsEnabled(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(button()).not.toBeNull());
  });

  it("attaches a file, holds Send until it is ready, and removes it", async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const user = userEvent.setup();
    const { container } = setup({ gate });
    await screen.findByRole("button", { name: "Attach a document" });
    expect(picker(container).accept).toContain(".pdf");
    await user.upload(picker(container), new File(["Hello there"], "notes.txt", { type: "text/plain" }));
    const list = await screen.findByRole("list", { name: "Attached documents" });
    expect(within(list).getByText("Uploading…")).toBeTruthy();
    const box = screen.getByRole("textbox", { name: "Message" });
    await user.type(box, "hi{Enter}");
    expect((box as HTMLTextAreaElement).value).toBe("hi");
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);

    release();
    await waitFor(() => expect(screen.queryByText("Uploading…")).toBeNull());
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "Remove notes.txt" }));
    await waitFor(() => expect(screen.queryByText("notes.txt")).toBeNull());
    expect(document.activeElement).toBe(box);
  });

  it("explains why a file was refused", async () => {
    const user = userEvent.setup();
    const { container } = setup();
    await screen.findByRole("button", { name: "Attach a document" });
    await user.upload(picker(container), new File(["x".repeat(2_000)], "big.txt"));
    expect((await screen.findByRole("alert")).textContent).toContain("too large");
  });

  it("lists the sources an answer cites", async () => {
    const user = userEvent.setup();
    setup({ responses: [{ toolCalls: [{ name: "search_documents", arguments: { query: "refunds" } }] }, { content: "Ten days [1]." }] });
    await user.type(screen.getByRole("textbox", { name: "Message" }), "How long?{Enter}");
    const sources = await screen.findByRole("list", { name: "Sources" });
    expect(sources.textContent).toContain("[1] faq.md · Refunds");
    expect(sources.textContent).toContain("ten days");
    expect(sources.querySelector("a")?.getAttribute("href")).toBe("/faq");
  });
});

describe("SourceList", () => {
  it.each([
    ["javascript:alert(1)", null],
    ["//evil.example/x", null],
    ["/\\evil.example", null],
    ["mailto:a@b.example", null],
    ["/docs/a", "/docs/a"],
    ["https://docs.example/a", "https://docs.example/a"],
  ])("links %s as %s", (url, expected) => {
    const { container } = render(
      <AssistantProvider endpoint="/api" fetch={() => new Promise(() => undefined)} persistConversation={false}>
        <SourceList sources={[{ number: 1, documentId: "d", title: "T", snippet: "S", url }]} />
      </AssistantProvider>,
    );
    expect(container.querySelector("a")?.getAttribute("href") ?? null).toBe(expected);
  });
});
