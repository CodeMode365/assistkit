# @assistkit/client

Browser-safe client for an AssistKit server: HTTP and Server-Sent Events, anonymous sessions, and a
framework-free chat store. It has no Node.js built-ins and no server code, so it is safe to bundle for the
browser. It also runs in Node.js 22+ (for scripts and tests).

Use `@assistkit/react` for a ready-made React UI. Use this package directly for another framework, a
custom UI, or a script.

```sh
npm install @assistkit/client
```

## Client

```ts
import { createAssistantClient } from "@assistkit/client";

const client = createAssistantClient({ endpoint: "/api/assistant" });

const config = await client.getConfig(); // name, ui settings, enabled features. Never secrets.

for await (const event of client.streamMessage({ message: "Where is my order?", conversationId })) {
  if (event.type === "text.delta") output.textContent += event.delta;
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `endpoint` | required | Where the server handler is mounted, relative or absolute |
| `headers` | none | Extra headers, or an async function returning them (for example a fresh `Authorization` token) |
| `credentials` | `"same-origin"` | Passed to `fetch`; use `"include"` for cookie auth across origins |
| `fetch` | global `fetch` | Custom fetch implementation |
| `anonymous` | `true` | Use anonymous sessions when the server allows them. `{ storage, storageKey }` chooses where the token is kept; `false` turns them off |

Methods: `getConfig`, `health`, `createSession`, `sendMessage` (JSON answer), `streamMessage` (async
iterable of stream events), `respondToApprovals`, `streamApprovals`, `conversations.list`, `.get`,
`.delete`, and `documents.upload`, `.list`, `.delete` for files attached to a conversation. Each accepts `{ signal }` to cancel.

Failures are thrown as `AssistantError` with a `code` (`UNAUTHORIZED`, `VALIDATION_ERROR`,
`RATE_LIMITED`, `NETWORK_ERROR`, ...), a message that is safe to show, `retryable`, and `retryAfterMs`
when the server sent `Retry-After`. A stream that ends before its final event is a `NETWORK_ERROR`.

### Identity

The client never decides who the user is. The server's `authenticate` hook does. To send your app's
credentials, use cookies (`credentials`) or `headers`:

```ts
createAssistantClient({ endpoint: "/api/assistant", headers: async () => ({ authorization: `Bearer ${await getToken()}` }) });
```

With anonymous sessions, the client asks the server for a signed session token on first use, keeps it in
`localStorage` when available (otherwise in memory), shares one session request between parallel calls,
and gets a new token once if the server rejects the old one. The token gives access to that visitor's
conversations; anything that can run script on your page can read it.

## Chat store

`createChatStore(client, options)` keeps the state of one conversation and works with any UI framework.
`subscribe` and `getState` match React's `useSyncExternalStore`, and every member is a plain function
that can be passed around unbound.

```ts
import { createAssistantClient, createChatStore } from "@assistkit/client";

const store = createChatStore(createAssistantClient({ endpoint: "/api/assistant" }), { persist: true });
store.subscribe(() => render(store.getState()));
await store.restore(); // continue the remembered conversation, if any
await store.send("Hello"); // never rejects: failures land in state.error
```

State: `status` (`idle`, `submitting`, `streaming`, `awaiting_approval`, `error`), `conversationId`,
`messages` (each `complete`, `streaming`, `stopped` or `error`), `pendingApprovals`, running `tools`,
`error`, `loading` and attached `documents`. Answers from documents carry `message.sources`.

Actions: `send`, `stop` (keeps the partial answer), `retry`, `respondToApprovals`, `attach(file)`, `removeDocument(id)`,
`load`, `restore`, `startNew`, `clearError`, `destroy`.

| Option | Default | Meaning |
| --- | --- | --- |
| `stream` | `true` | Stream answers; `false` waits for the whole answer |
| `context` | none | Function returning page hints (`{ page: "/pricing" }`) sent with each message. The server treats them as untrusted and validates them |
| `conversationId` | none | Start in this conversation |
| `persist` | off | `true` or a storage: remember the conversation id so a reload continues it |
| `persistKey` | `"assistkit:conversation:<endpoint>"` | Storage key |

A remembered id that the server does not know, or that belongs to someone else, starts a new conversation.

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/client>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/client/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/client/LICENSE) © 2026 CodeMode365
