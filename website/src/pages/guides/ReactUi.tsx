import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { InstallTabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadStudio = () => import("../../playground/ThemeStudio");
const loadMarkdown = () => import("../../playground/MarkdownLab");

const WIDGET = `
import { AssistantProvider, AssistantWidget } from "@assistkit/react";
import "@assistkit/react/styles.css";

export function App() {
  return (
    <AssistantProvider endpoint="/api/assistant">
      <YourApp />
      <AssistantWidget />   {/* a button in the corner that opens the chat */}
    </AssistantProvider>
  );
}
`;

const INLINE = `
import { AssistantProvider, AssistantWindow } from "@assistkit/react";

export function HelpPage() {
  return (
    <AssistantProvider endpoint="/api/assistant" context={{ page: "/help" }}>
      <div style={{ height: 600 }}>
        <AssistantWindow />   {/* the chat panel, placed in your page */}
      </div>
    </AssistantProvider>
  );
}
`;

const AUTH = `
<AssistantProvider
  endpoint="https://api.example.com/assistant"
  headers={async () => ({ Authorization: \`Bearer \${await auth.getToken()}\` })} // called per request
  anonymous={false}                                                          // signed-in users only
>
`;

const HOOKS = `
import { useChat, useAssistantStatus } from "@assistkit/react";

function MyChat() {
  const { messages, send, stop, isBusy, error, retry } = useChat();
  return (
    <>
      {messages.map((message) => <p key={message.id}><b>{message.role}:</b> {message.content}</p>)}
      <form onSubmit={(event) => { event.preventDefault(); void send(event.currentTarget.text.value); }}>
        <input name="text" disabled={isBusy} />
        {isBusy ? <button type="button" onClick={stop}>Stop</button> : <button>Send</button>}
      </form>
      {error && <p role="alert">{error.message} <button onClick={retry}>Try again</button></p>}
    </>
  );
}

function HeaderBadge() {
  const { isBusy, isAwaitingApproval } = useAssistantStatus();
  return isAwaitingApproval ? <span>Needs your OK</span> : isBusy ? <span>Thinking…</span> : null;
}
`;

const COMPONENTS = `
import { AssistantWindow, MessageBubble, type MessageBubbleProps } from "@assistkit/react";

function MyBubble(props: MessageBubbleProps) {
  return (
    <div className="my-bubble">
      <MessageBubble {...props} />
      {props.message.role === "assistant" && <FeedbackButtons messageId={props.message.id} />}
    </div>
  );
}

<AssistantWindow components={{ MessageBubble: MyBubble }} />
`;

const LABELS = `
<AssistantProvider
  endpoint="/api/assistant"
  labels={{ send: "Senden", placeholder: "Frag mich etwas…", approve: "Ja", deny: "Nein" }}
>
`;

export function ReactUi(): ReactNode {
  return (
    <>
      <Learn items={["add a chat window to a React app", "make it match your brand, live", "build your own chat UI with hooks"]} />

      <Callout kind="plain">
        <code>@assistkit/react</code> is the part your users see: a chat window that sends messages to your server and shows the answers as they stream in. Use it
        as it is, restyle it, or use its hooks to build your own.
      </Callout>

      <H2 id="install">Install</H2>
      <InstallTabs packages="@assistkit/react" />

      <H2 id="provider">Add it to your app</H2>
      <p>
        <code>AssistantProvider</code> connects to your server. Put it around the part of your app that needs the assistant, then add a chat window inside it.
      </p>
      <CodeBlock title="App.tsx" lang="tsx" code={WIDGET} />
      <p>Or place the chat panel inside a page instead of floating it:</p>
      <CodeBlock title="HelpPage.tsx" lang="tsx" code={INLINE} />
      <H3 id="auth">Signed-in users</H3>
      <p>
        Cookies on the same site are sent without any setup. For tokens, or an API on another domain, pass headers:
      </p>
      <CodeBlock lang="tsx" code={AUTH} />
      <PropTable
        label="AssistantProvider props"
        rows={[
          { name: "endpoint", type: "string", description: "Where the handler is mounted, such as /api/assistant, or a full URL." },
          { name: "headers", type: "HeadersInit | () => HeadersInit", description: "Extra headers on every request. A function is called per request." },
          { name: "credentials", type: "RequestCredentials", defaultValue: '"same-origin"', description: '"include" for cookies across domains.' },
          { name: "anonymous", type: "boolean | { storage, storageKey }", defaultValue: "true", description: "Ask for an anonymous session when the server answers 401." },
          { name: "ui", type: "UiConfig", description: "Overrides the server's ui settings, field by field." },
          { name: "labels", type: "Partial<AssistantLabels>", description: "Every text in the window, for translations." },
          { name: "context", type: "object", description: "Page hints sent with each message. Untrusted: checked by the server's clientSchema." },
          { name: "stream", type: "boolean", defaultValue: "server setting", description: "Stream answers, or wait for whole answers." },
          { name: "persistConversation", type: "boolean | Storage", defaultValue: "true", description: "Continue the conversation after a page reload." },
          { name: "conversationId", type: "string", description: "Open a specific saved conversation." },
          { name: "client", type: "AssistantClient", description: "A client you created yourself, instead of endpoint and friends." },
          { name: "fetch", type: "typeof fetch", description: "A custom fetch, for tests or proxies." },
        ]}
      />

      <H2 id="theming">Make it yours</H2>
      <p>
        Change the settings and watch the window. The look comes from the <code>ui</code> settings, which you can set on the server (all pages get them), as a
        React prop (one page), or as CSS variables.
      </p>
      <Demo load={loadStudio} title="Theme studio" hint="Pick a pale primary colour to see the contrast warning." minHeight={760} wide />
      <PropTable
        label="ui settings"
        rows={[
          { name: "title, subtitle", type: "string", description: "Shown in the window's header." },
          { name: "theme", type: '"light" | "dark" | "auto"', defaultValue: '"auto"', description: "auto follows the visitor's system setting." },
          { name: "colors, darkColors", type: "UiColors", description: "primary, primaryText, background, surface, text, mutedText, border, userBubble, userBubbleText, assistantBubble, assistantBubbleText." },
          { name: "fontFamily, fontSize, radius", type: "string", description: "Any CSS value, such as 15px." },
          { name: "position", type: '"bottom-right" | …', defaultValue: '"bottom-right"', description: "Where the widget's button sits." },
          { name: "width, height", type: "string", description: "Size of the floating window." },
          { name: "logoUrl, avatarUrl, userAvatarUrl", type: "string", description: "https://, a path starting with /, or a data:image URL. Other schemes are rejected." },
          { name: "brandName", type: "string", description: "Shown in the header when there is no title." },
          { name: "welcomeMessage", type: "string", description: "Shown in an empty conversation." },
          { name: "suggestedQuestions", type: "string[]", description: "Up to 10 buttons in an empty conversation." },
          { name: "inputPlaceholder, launcherLabel", type: "string", description: "Texts of the input and the widget button." },
          { name: "showTimestamps", type: "boolean", defaultValue: "false", description: "Show the time under each message." },
        ]}
      />
      <Callout kind="security">
        The <code>ui</code> settings are sent to every visitor through <code>GET /config</code>. Never put secrets in them.
      </Callout>
      <p>
        Every colour, font and size is also a CSS variable on <code>.ak-root</code>, such as <code>--ak-primary</code> and <code>--ak-radius</code>, and every
        class starts with <code>ak-</code>, so your own styles do not collide with the window's.
      </p>

      <H2 id="markdown">Formatted answers</H2>
      <p>
        Models often answer in Markdown. The window renders it without ever inserting HTML: raw HTML is shown as text, and only <code>http</code>,{" "}
        <code>https</code> and <code>mailto</code> links become links.
      </p>
      <Demo load={loadMarkdown} title="Markdown renderer" hint="Type a javascript: link or an HTML tag: neither becomes active." minHeight={460} wide />

      <H2 id="hooks">Build your own UI with hooks</H2>
      <CodeBlock title="MyChat.tsx" lang="tsx" code={HOOKS} />
      <Table
        label="Hooks"
        head={["Hook", "Gives you"]}
        rows={[
          [<code key="h">useChat()</code>, "messages, status, isBusy, error, pendingApprovals, tools, documents, uploads, isUploading, send, stop, retry, respondToApprovals, startNew, clearError, attach, removeDocument"],
          [<code key="h">useAssistantStatus()</code>, "status, isBusy, isStreaming, isAwaitingApproval, error, ready, configError"],
          [<code key="h">useConversation()</code>, "conversationId, messages, pendingApprovals, loading, load, startNew"],
          [<code key="h">useConversations()</code>, "the user's saved conversations: conversations, loading, hasMore, refresh, loadMore, remove"],
          [<code key="h">useAssistant()</code>, "the client, store, server config, merged ui, labels, and refreshConfig() to load the config again"],
        ]}
      />

      <H2 id="components">Components</H2>
      <Table
        label="Components"
        head={["Component", "What it is"]}
        rows={[
          [<code key="c">AssistantWidget</code>, "A launcher button with a floating window. The quickest way to add the assistant."],
          [<code key="c">AssistantWindow</code>, "The whole chat panel, to place in a page."],
          [<code key="c">ChatMessages</code>, "The message list, with welcome message and suggestions when empty."],
          [<code key="c">MessageBubble</code>, "One message."],
          [<code key="c">StreamingResponse</code>, "An answer that is still arriving, with a caret."],
          [<code key="c">ChatInput</code>, <>The text box with send and stop, and an attach button when <Link to="/guides/documents/#uploads">uploads</Link> are on.</>],
          [<code key="c">DocumentList</code>, "The files attached to the conversation. ChatInput shows it."],
          [<code key="c">SourceList</code>, "The passages an answer cites. MessageBubble shows it."],
          [<code key="c">SuggestedQuestions</code>, "The suggestion buttons."],
          [<code key="c">ApprovalPrompt</code>, <>Approve and Deny buttons for <Link to="/guides/approvals/">approvals</Link>.</>],
          [<code key="c">ErrorNotice</code>, "The error line with Try again."],
          [<code key="c">TypingIndicator, Header</code>, "The dots while waiting, and the window's title bar."],
          [<code key="c">Markdown</code>, "The safe Markdown renderer on its own."],
        ]}
      />
      <H3 id="replace-parts">Replace one part</H3>
      <p>
        Pass your own component for any part through <code>components</code>. It gets the same props as the original, so you can wrap the original instead of
        rewriting it.
      </p>
      <CodeBlock lang="tsx" code={COMPONENTS} />
      <H3 id="labels">Translate the texts</H3>
      <CodeBlock lang="tsx" code={LABELS} />

      <H2 id="accessibility">Accessibility</H2>
      <ul>
        <li>The window is a labelled region (or a dialog when floating) that closes with Escape and gives focus back to the launcher.</li>
        <li>The message list is a polite live region, so screen readers announce new messages. Errors use an alert.</li>
        <li>Every button has a text label, and focus is always visible.</li>
        <li>Animations stop when the visitor asks for reduced motion.</li>
      </ul>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/browser-client/", title: "Browser client", text: "The same, without React." },
          { to: "/guides/approvals/", title: "Approvals", text: "Buttons that let users say yes." },
        ]}
      />
    </>
  );
}
