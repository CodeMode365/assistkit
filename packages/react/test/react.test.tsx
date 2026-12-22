import { StrictMode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createMockProvider, type MockProvider } from "@assistkit/core/testing";
import { createAssistant, createTool, type AssistantConfig } from "@assistkit/server";
import { createAssistantHandler } from "@assistkit/server/http";
import type { StorageLike } from "@assistkit/client";
import {
  AssistantProvider,
  AssistantWidget,
  AssistantWindow,
  renderMarkdown,
  useAssistantStatus,
  useChat,
  useConversations,
  type MessageBubbleProps,
} from "@assistkit/react";

const SECRET = "react-test-secret-react-test-secret-0001";

function memory(): StorageLike {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value), removeItem: (key) => void values.delete(key) };
}

/**
 * The real HTTP handler, called in-process. jsdom replaces AbortSignal with its own class, which
 * Node's Request rejects, so the signal is not forwarded here; the client still cancels the
 * response stream on abort.
 */
function setup(config: Partial<AssistantConfig> = {}, provider: MockProvider = createMockProvider()) {
  const assistant = createAssistant({ name: "Acme helper", provider, ...config });
  const handler = createAssistantHandler(assistant, { basePath: "/api/assistant", anonymous: { secret: SECRET } });
  const fetchViaHandler: typeof fetch = (input, init) => {
    const { signal: _signal, ...rest } = init ?? {};
    const url = input instanceof Request ? input.url : input;
    return handler(new Request(new URL(url, "http://app.test"), rest));
  };
  const providerProps = { endpoint: "/api/assistant", fetch: fetchViaHandler, anonymous: { storage: memory() }, persistConversation: memory() };
  return { assistant, provider, providerProps };
}

describe("AssistantWidget", () => {
  it("opens, shows the welcome message, sends and streams an answer", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup({ ui: { title: "Acme help", welcomeMessage: "Hi! How can I help?" } });
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWidget />
      </AssistantProvider>,
    );
    const launcher = screen.getByRole("button", { name: "Open chat" });
    expect(launcher).toHaveProperty("ariaExpanded", "false");
    await user.click(launcher);
    const dialog = await screen.findByRole("dialog", { name: "Acme help" });
    expect(within(dialog).getByText("Hi! How can I help?")).toBeTruthy();

    const input = within(dialog).getByRole("textbox", { name: "Message" });
    expect(document.activeElement).toBe(input);
    await user.type(input, "Where is my order?{Enter}");
    expect(await within(dialog).findByText("Echo: Where is my order?")).toBeTruthy();
    expect(within(dialog).getByText("Where is my order?")).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe("");
  });

  it("closes on Escape and returns focus to the launcher", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup();
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWidget defaultOpen />
      </AssistantProvider>,
    );
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open chat" }));
  });

  it("applies theme, colours and position from server config and props", async () => {
    const { providerProps } = setup({ ui: { theme: "dark", position: "bottom-left", colors: { primary: "#ff5500" }, darkColors: { background: "#000000" } } });
    const { container } = render(
      <AssistantProvider {...providerProps} ui={{ radius: "4px" }}>
        <AssistantWidget />
      </AssistantProvider>,
    );
    await waitFor(() => expect(container.querySelector(".ak-root")?.getAttribute("data-ak-theme")).toBe("dark"));
    const root = container.querySelector<HTMLElement>(".ak-root");
    expect(root?.getAttribute("data-position")).toBe("bottom-left");
    expect(root?.style.getPropertyValue("--ak-primary")).toBe("#ff5500");
    expect(root?.style.getPropertyValue("--ak-background")).toBe("#000000");
    expect(root?.style.getPropertyValue("--ak-radius")).toBe("4px");
  });
});

describe("AssistantWindow", () => {
  it("sends suggested questions", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup({ ui: { suggestedQuestions: ["What are your hours?"] } });
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWindow />
      </AssistantProvider>,
    );
    await user.click(await screen.findByRole("button", { name: "What are your hours?" }));
    expect(await screen.findByText("Echo: What are your hours?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "What are your hours?" })).toBeNull();
  });

  it("asks for approval and continues after it", async () => {
    const user = userEvent.setup();
    const executed: string[] = [];
    const refund = createTool({
      name: "refund",
      description: "Refund an order",
      parameters: z.object({ amount: z.number() }),
      permission: "approval",
      describeCall: ({ amount }) => `Refund $${amount} to your card`,
      execute: ({ amount }) => {
        executed.push(String(amount));
        return "ok";
      },
    });
    const provider = createMockProvider({ responses: [{ toolCalls: [{ name: "refund", arguments: { amount: 30 }, id: "r1" }] }, { content: "Your refund is on its way." }] });
    const { providerProps } = setup({ tools: [refund] }, provider);
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWindow />
      </AssistantProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "Message" }), "refund please{Enter}");
    const group = await screen.findByRole("group", { name: "Approval needed" });
    expect(within(group).getByText("Refund $30 to your card")).toBeTruthy();
    expect(executed).toEqual([]);
    await user.click(within(group).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Your refund is on its way.")).toBeTruthy();
    expect(executed).toEqual(["30"]);
    expect(screen.queryByRole("group", { name: "Approval needed" })).toBeNull();
  });

  it("shows a safe error with retry", async () => {
    const user = userEvent.setup();
    const provider = createMockProvider({ responses: [{ error: new Error("db password=hunter2 leaked") }] });
    const { providerProps } = setup({}, provider);
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWindow />
      </AssistantProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "Message" }), "hello{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Something went wrong");
    expect(document.body.textContent).not.toContain("hunter2");
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Echo: hello")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("lets a custom component replace a building block", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup();
    const Custom = ({ message }: MessageBubbleProps) => <p data-testid="custom">{`${message.role}: ${message.content}`}</p>;
    render(
      <AssistantProvider {...providerProps}>
        <AssistantWindow components={{ MessageBubble: Custom }} />
      </AssistantProvider>,
    );
    await user.type(screen.getByRole("textbox", { name: "Message" }), "hey{Enter}");
    await waitFor(() => expect(screen.getAllByTestId("custom").map((node) => node.textContent)).toEqual(["user: hey", "assistant: Echo: hey"]));
  });

  it("uses translated labels", async () => {
    const { providerProps } = setup();
    render(
      <AssistantProvider {...providerProps} labels={{ messageInput: "Nachricht", send: "Senden" }}>
        <AssistantWindow />
      </AssistantProvider>,
    );
    expect(screen.getByRole("textbox", { name: "Nachricht" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Senden" })).toBeTruthy();
  });

  it("fills its container when placed inline, so long conversations scroll inside it", () => {
    const { providerProps } = setup();
    const { container } = render(
      <div style={{ height: 400 }}>
        <AssistantProvider {...providerProps}>
          <AssistantWindow />
        </AssistantProvider>
      </div>,
    );
    // The wrapper between the sized container and the window must pass the height through.
    const root = container.querySelector(".ak-root");
    expect(root?.classList.contains("ak-window-root")).toBe(true);
    expect(root?.firstElementChild?.classList.contains("ak-window")).toBe(true);
  });

  it("follows new messages, leaves a reader who scrolled up alone, and returns when they send", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup();
    const ui = (
      <AssistantProvider {...providerProps}>
        <AssistantWindow />
      </AssistantProvider>
    );
    const { container, rerender } = render(ui);
    const list = container.querySelector<HTMLElement>(".ak-messages");
    if (!list) throw new Error("no message list");
    // jsdom has no layout: give the list a fixed viewport and content that grows with each child.
    Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(list, "scrollHeight", { configurable: true, get: () => 300 + list.childElementCount * 100 });
    const atBottom = () => list.scrollTop === list.scrollHeight;

    await user.type(screen.getByRole("textbox", { name: "Message" }), "first{Enter}");
    await screen.findByText("Echo: first");
    expect(atBottom()).toBe(true);

    // The reader scrolls up to read something older.
    list.scrollTop = 0;
    list.dispatchEvent(new Event("scroll"));
    // Re-rendering without a new message of theirs leaves them where they are.
    rerender(ui);
    expect(list.scrollTop).toBe(0);

    // Sending a message brings their own message, and the answer, into view.
    await user.type(screen.getByRole("textbox", { name: "Message" }), "second{Enter}");
    await screen.findByText("Echo: second");
    expect(atBottom()).toBe(true);
  });

  it("renders on the server without touching browser APIs", () => {
    const { providerProps } = setup();
    const html = renderToString(
      <AssistantProvider {...providerProps}>
        <AssistantWidget defaultOpen />
      </AssistantProvider>,
    );
    expect(html).toContain("ak-window");
  });
});

describe("AssistantProvider", () => {
  it("works under StrictMode and continues the conversation after a remount", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup();
    const tree = (
      <StrictMode>
        <AssistantProvider {...providerProps}>
          <AssistantWindow />
        </AssistantProvider>
      </StrictMode>
    );
    const first = render(tree);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "remember me{Enter}");
    expect(await screen.findByText("Echo: remember me")).toBeTruthy();
    first.unmount();

    // Same storage (session token and conversation id): the conversation is reloaded from the server.
    render(tree);
    expect(await screen.findByText("Echo: remember me")).toBeTruthy();
    expect(screen.getByText("remember me")).toBeTruthy();
  });
});

describe("AssistantProvider re-renders", () => {
  it("keeps the chat when inline props get new identities", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup();
    const storage = providerProps.anonymous.storage;
    const view = (label: string) => (
      <AssistantProvider
        endpoint="/api/assistant"
        // New objects and functions on every render, as inline props are.
        fetch={(input, init) => providerProps.fetch(input, init)}
        anonymous={{ storage }}
        headers={{ "x-render": label }}
        persistConversation={providerProps.persistConversation}
      >
        <AssistantWindow />
      </AssistantProvider>
    );
    const { rerender } = render(view("1"));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "keep me{Enter}");
    expect(await screen.findByText("Echo: keep me")).toBeTruthy();
    rerender(view("2"));
    expect(screen.getByText("Echo: keep me")).toBeTruthy();
  });
});

describe("hooks", () => {
  it("useChat and useAssistantStatus drive a custom UI", async () => {
    const user = userEvent.setup();
    const { providerProps } = setup({}, createMockProvider({ chunkSize: 2, chunkDelayMs: 5 }));
    const seen = new Set<string>();
    function Custom() {
      const chat = useChat();
      const status = useAssistantStatus();
      seen.add(status.status);
      return (
        <div>
          <button type="button" onClick={() => void chat.send("custom ui")}>
            go
          </button>
          <output>{chat.messages.map((message) => message.content).join(" | ")}</output>
          <span data-testid="ready">{String(status.ready)}</span>
        </div>
      );
    }
    render(
      <AssistantProvider {...providerProps}>
        <Custom />
      </AssistantProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("ready").textContent).toBe("true"));
    await user.click(screen.getByRole("button", { name: "go" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("custom ui | Echo: custom ui"));
    expect([...seen]).toEqual(expect.arrayContaining(["idle", "submitting", "streaming"]));
  });

  it("useConversations lists, and removing the open conversation starts a new one", async () => {
    const { assistant, providerProps } = setup();
    let latest: ReturnType<typeof useConversations> | undefined;
    let chat: ReturnType<typeof useChat> | undefined;
    function List() {
      latest = useConversations();
      chat = useChat();
      return <ul>{latest.conversations.map((conversation) => <li key={conversation.id}>{conversation.title}</li>)}</ul>;
    }
    render(
      <AssistantProvider {...providerProps}>
        <List />
      </AssistantProvider>,
    );
    await act(async () => {
      await chat?.send("first topic");
    });
    await act(async () => {
      await latest?.refresh();
    });
    expect(screen.getByText("first topic")).toBeTruthy();
    const id = chat?.conversationId ?? "";
    await act(async () => {
      await latest?.remove(id);
    });
    expect(screen.queryByText("first topic")).toBeNull();
    expect(chat?.conversationId).toBeUndefined();
    expect(assistant.activeRuns).toBe(0);
  });
});

describe("renderMarkdown", () => {
  function mount(markdown: string): HTMLElement {
    const { container } = render(<div>{renderMarkdown(markdown)}</div>);
    const root = container.firstElementChild;
    if (!(root instanceof HTMLElement)) throw new Error("nothing rendered");
    return root;
  }
  // Serialises what React rendered, to compare structure.
  const html = (markdown: string): string => mount(markdown).innerHTML;

  it("renders common Markdown", () => {
    const output = html("# Title\n\nSome **bold**, *italic*, ~~old~~ and `code`.\n\n- one\n- two\n\n3. three\n4. four\n\n> quoted\n\n```js\nlet a = 1;\n```\n\n---");
    expect(output).toContain("<h3>Title</h3>");
    expect(output).toContain("<strong>bold</strong>");
    expect(output).toContain("<em>italic</em>");
    expect(output).toContain("<del>old</del>");
    expect(output).toContain("<code>code</code>");
    expect(output).toContain("<ul><li>one</li><li>two</li></ul>");
    expect(output).toContain('<ol start="3"><li>three</li><li>four</li></ol>');
    expect(output).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(output).toContain('<pre><code data-language="js">let a = 1;</code></pre>');
    expect(output).toContain("<hr>");
  });

  it("never produces executable HTML or unsafe links", () => {
    const container = mount(
      '<img src=x onerror="alert(1)"> <script>alert(2)</script> [click](javascript:alert(3)) [data](data:text/html,hi) [ok](https://shop.example/a?b=1) mail [me](mailto:help@shop.example) and https://docs.example/page.',
    );
    expect(container.querySelector("img, script")).toBeNull();
    const links = Array.from(container.querySelectorAll("a"), (anchor) => [anchor.getAttribute("href"), anchor.getAttribute("rel")]);
    expect(links).toEqual([
      ["https://shop.example/a?b=1", "noopener noreferrer nofollow"],
      ["mailto:help@shop.example", null],
      ["https://docs.example/page", "noopener noreferrer nofollow"],
    ]);
    expect(container.textContent).toContain("click");
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("handles an unfinished code block while streaming", () => {
    expect(html("Here:\n```\npartial")).toContain("<pre><code>partial</code></pre>");
  });
});
