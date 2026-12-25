# @assistkit/react

React components and hooks for AssistKit: a drop-in chat widget, the building blocks it is made of,
hooks for a custom UI, and theming through CSS variables. Works with React 18.2+ and 19, the Next.js App
Router (the bundle is marked `"use client"`) and server rendering.

```sh
npm install @assistkit/react
```

## Quick start

On the server, mount the handler from `@assistkit/server/http` at `/api/assistant` (see "HTTP API" in
the `@assistkit/server` README). In the app:

```tsx
import { AssistantProvider, AssistantWidget } from "@assistkit/react";
import "@assistkit/react/styles.css";

export function App() {
  return (
    <AssistantProvider endpoint="/api/assistant">
      <AssistantWidget />
    </AssistantProvider>
  );
}
```

The widget is a launcher button in a corner of the page that opens a chat window. Title, colours,
welcome message, suggested questions and the rest come from the server's `ui` config, so they can change
without a frontend deploy.

## Provider

`AssistantProvider` creates the client and the chat store and loads the server's public config.

| Prop | Default | Meaning |
| --- | --- | --- |
| `endpoint` | required unless `client` | Where the handler is mounted |
| `client` | none | A client from `createAssistantClient`, instead of `endpoint` |
| `headers` | none | Extra headers or an async function returning them; read on every request, so a new token needs no new provider |
| `credentials`, `fetch`, `anonymous` | see `@assistkit/client` | Passed to the client. `fetch` is read on every request; `anonymous` only when the client is created (changing `endpoint` or `credentials` creates a new client) |
| `ui` | none | Overrides merged over the server's `ui` config |
| `labels` | English | Every user-visible string, for translation |
| `context` | none | Untrusted page hints sent with each message, for example `{ page: location.pathname }` |
| `stream` | server setting | Stream answers |
| `persistConversation` | `true` | Continue the conversation after a reload (`localStorage` when available); `false`, or a storage |
| `conversationId` | none | Open this conversation |

## Components

- `AssistantWidget`: launcher plus floating window. `defaultOpen`, or controlled with `open` and
  `onOpenChange`. Escape closes it and focus returns to the launcher. On narrow screens the window fills
  the screen.
- `AssistantWindow`: the whole chat panel, to place inline on a page (a help page, a sidebar). It fills
  its container, so give the container a height; long conversations then scroll inside the window.
- `ChatMessages`: the message list (`role="log"`). It follows new text while the reader is at the
  bottom and stays put when they scroll up; sending a message brings them back to the bottom. Shows the
  welcome message and suggestions on an empty conversation.
- `ChatInput`: grows with its text. Enter sends, Shift+Enter adds a line, input methods that compose
  characters (Japanese, Chinese, Korean) are respected; a Stop button replaces Send while answering.
- `MessageBubble`, `StreamingResponse`, `TypingIndicator`, `SuggestedQuestions`, `ApprovalPrompt`
  (approve or deny actions the assistant wants to take), `ErrorNotice` (with retry), `Header`.
- `Markdown`: the renderer used for assistant text. It builds React elements and never injects HTML:
  HTML in the text is shown as text, and only absolute `http`, `https` and `mailto` links become links.

Replace any building block, or restyle it:

```tsx
<AssistantWidget
  className="my-widget"
  components={{ MessageBubble: MyBubble, SuggestedQuestions: () => null }}
/>
```

## Hooks

Build your own UI inside an `AssistantProvider`:

```tsx
import { useChat } from "@assistkit/react";

function MiniChat() {
  const { messages, send, stop, isBusy, error } = useChat();
  return (
    <>
      {messages.map((message) => <p key={message.id}>{message.content}</p>)}
      <button onClick={() => void send("What are your opening hours?")} disabled={isBusy}>Ask</button>
      {isBusy && <button onClick={stop}>Stop</button>}
      {error && <p role="alert">{error.message}</p>}
    </>
  );
}
```

- `useChat()`: messages, status, pending approvals, error, and `send`, `stop`, `retry`,
  `respondToApprovals`, `startNew`, `clearError`. With uploads enabled on the server: `documents`, `uploads`,
  `isUploading`, `attach(file)` and `removeDocument(id)`. The attach button follows the server's setting; call
  `useAssistant().refreshConfig()` to check it at once.
- `useConversation()`: the current conversation id and messages, `load(id)` and `startNew()`.
- `useConversations()`: the user's saved conversations with `refresh`, `loadMore` and `remove`.
- `useAssistantStatus()`: `status`, `isBusy`, `isStreaming`, `isAwaitingApproval`, `ready`, errors.
- `useAssistant()`: the client, store, public config, merged `ui` and labels.

## Theming

Every colour and size is a CSS custom property on `.ak-root`:

```css
.ak-root {
  --ak-primary: #0f766e;
  --ak-radius: 8px;
  --ak-font-family: "Inter", sans-serif;
}
```

Or set them through the `ui` config: `theme` (`light`, `dark`, `auto` follows the system), `colors`,
`darkColors`, `fontFamily`, `fontSize`, `radius`, `width`, `height`, `position` (`bottom-right`,
`bottom-left`, `top-right`, `top-left`), `logoUrl`, `avatarUrl`, `userAvatarUrl`, `title`, `subtitle`,
`brandName`, `welcomeMessage`, `suggestedQuestions`, `inputPlaceholder`, `launcherLabel`,
`showTimestamps`. All class names start with `ak-`.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/react>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/react/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/react/LICENSE) © 2026 CodeMode365
