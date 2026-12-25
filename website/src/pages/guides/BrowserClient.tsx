import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { InstallTabs, Tabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadLab = () => import("../../playground/StoreLab");

const VANILLA = `
import { createAssistantClient, createChatStore } from "@assistkit/client";

const client = createAssistantClient({ endpoint: "/api/assistant" });
const chat = createChatStore(client, { persist: true });
void chat.restore(); // reopen the conversation from before the reload

const list = document.querySelector("#messages");
const form = document.querySelector("#chat-form");

chat.subscribe(() => {
  const { messages, status, error } = chat.getState();
  list.replaceChildren(
    ...messages.map((message) => {
      const item = document.createElement("li");
      item.className = message.role;
      item.textContent = message.content; // textContent, never innerHTML
      return item;
    }),
  );
  form.querySelector("button").disabled = status === "submitting" || status === "streaming";
  if (error) showError(error.message);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void chat.send(form.elements.text.value);
  form.reset();
});
`;

const VUE = `
<script setup lang="ts">
import { shallowRef, onUnmounted } from "vue";
import { createAssistantClient, createChatStore } from "@assistkit/client";

const chat = createChatStore(createAssistantClient({ endpoint: "/api/assistant" }));
const state = shallowRef(chat.getState());
const stop = chat.subscribe(() => { state.value = chat.getState(); });
onUnmounted(() => { stop(); chat.destroy(); });
</script>

<template>
  <p v-for="message in state.messages" :key="message.id">{{ message.content }}</p>
  <button :disabled="state.status === 'streaming'" @click="chat.send('Hello')">Send</button>
</template>
`;

const SVELTE = `
<script lang="ts">
  import { readable } from "svelte/store";
  import { createAssistantClient, createChatStore } from "@assistkit/client";

  const chat = createChatStore(createAssistantClient({ endpoint: "/api/assistant" }));
  const state = readable(chat.getState(), (set) => chat.subscribe(() => set(chat.getState())));
</script>

{#each $state.messages as message (message.id)}
  <p>{message.content}</p>
{/each}
<button on:click={() => chat.send("Hello")}>Send</button>
`;

const CLIENT = `
const client = createAssistantClient({
  endpoint: "https://api.example.com/assistant",
  headers: async () => ({ Authorization: \`Bearer \${await getToken()}\` }),
  credentials: "include",  // only for cookies across domains
});

const config = await client.getConfig();                        // GET /config
const answer = await client.sendMessage({ message: "Hi" });      // POST /chat
for await (const event of client.streamMessage({ message: "Hi" })) { /* POST /chat/stream */ }
const { conversations } = await client.conversations.list({ limit: 10 });
`;

export function BrowserClient(): ReactNode {
  return (
    <>
      <Learn items={["use AssistKit from Vue, Svelte, plain JavaScript or any other framework", "follow the chat state as it changes, live", "call the HTTP API with a typed client"]} />

      <Callout kind="plain">
        <code>@assistkit/client</code> is the browser half of AssistKit without React. It has two parts: a client that talks to your server, and a chat store that
        keeps the conversation's state and tells you when it changes. The React components are built on it.
      </Callout>

      <H2 id="install">Install</H2>
      <InstallTabs packages="@assistkit/client" />
      <p>It has no dependencies on Node.js or server code, so it is safe to bundle for the browser.</p>

      <H2 id="store">The chat store</H2>
      <p>
        Send messages and watch the store change. Each change creates a new state object, and <code>subscribe</code> tells you about it. That is all any UI needs.
      </p>
      <Demo load={loadLab} title="createChatStore, live" hint="Send “Tell me a story” and watch status go submitting, streaming, idle." minHeight={540} wide />
      <Table
        label="Chat statuses"
        head={["status", "Means"]}
        rows={[
          [<code key="s">idle</code>, "Nothing is happening. Ready for a message."],
          [<code key="s">submitting</code>, "The message was sent; no answer yet."],
          [<code key="s">streaming</code>, "The answer is arriving."],
          [<code key="s">awaiting_approval</code>, <>The run paused for <Link to="/guides/approvals/">approval</Link>. Call respondToApprovals.</>],
          [<code key="s">error</code>, <>Something failed. <code>state.error</code> has a safe message and whether retrying may help.</>],
        ]}
      />

      <H2 id="frameworks">With your framework</H2>
      <Tabs
        label="Framework"
        items={[
          { id: "vanilla", label: "Plain JavaScript", content: <CodeBlock title="chat.ts" code={VANILLA} /> },
          { id: "vue", label: "Vue", content: <CodeBlock title="Chat.vue" lang="text" code={VUE} /> },
          { id: "svelte", label: "Svelte", content: <CodeBlock title="Chat.svelte" lang="text" code={SVELTE} /> },
        ]}
      />
      <Callout kind="security">
        Messages contain text from users and models. Put them on the page with <code>textContent</code> or your framework's normal text binding, never with{" "}
        <code>innerHTML</code>. For formatted answers, use a Markdown renderer that does not allow raw HTML.
      </Callout>
      <PropTable
        label="Chat store"
        rows={[
          { name: "getState()", type: "ChatState", description: "status, conversationId, messages, pendingApprovals, tools, error, loading, documents." },
          { name: "subscribe(listener)", type: "() => void", description: "Called after every change. Returns an unsubscribe function. Works with React's useSyncExternalStore." },
          { name: "send(text)", type: "Promise<void>", description: "Sends a message. Never rejects: failures go to state.error. Ignored while a run is active or a document uploads." },
          { name: "attach(file, limits?)", type: "Promise<void>", description: "Uploads a file to this conversation. Never rejects: a failure is shown on the entry in state.documents." },
          { name: "removeDocument(id)", type: "Promise<void>", description: "Removes a file, or cancels its upload." },
          { name: "stop()", type: "void", description: "Stops the answer. Text received so far is kept." },
          { name: "retry()", type: "Promise<void>", description: "Sends the last message again after an error." },
          { name: "respondToApprovals(decisions)", type: "Promise<void>", description: "Answers pending approvals; the run continues." },
          { name: "load(id)", type: "Promise<void>", description: "Opens a saved conversation. An unknown id starts a new one instead." },
          { name: "restore()", type: "Promise<void>", description: "Opens the remembered conversation, with persist on." },
          { name: "startNew()", type: "void", description: "Starts a new conversation. The old one stays saved." },
          { name: "clearError(), destroy()", type: "void", description: "Hide the error; stop everything and remove listeners." },
        ]}
      />
      <PropTable
        label="createChatStore options"
        rows={[
          { name: "stream", type: "boolean", defaultValue: "true", description: "Stream answers, or wait for whole answers." },
          { name: "context", type: "() => object", description: "Page hints sent with each message, such as the current path." },
          { name: "conversationId", type: "string", description: "Start in this conversation." },
          { name: "persist", type: "boolean | Storage", defaultValue: "false", description: "Remember the conversation id. Call restore() on start to continue it after a reload." },
          { name: "persistKey", type: "string", description: "The storage key for that id." },
        ]}
      />

      <H2 id="client">The client</H2>
      <p>For full control, call the HTTP API directly. Every method matches one endpoint and takes an optional abort signal.</p>
      <CodeBlock code={CLIENT} />
      <PropTable
        label="createAssistantClient options"
        rows={[
          { name: "endpoint", type: "string", description: "Required. The handler's path or full URL." },
          { name: "headers", type: "HeadersInit | () => HeadersInit", description: "Extra headers, such as Authorization. A function is called per request." },
          { name: "credentials", type: "RequestCredentials", defaultValue: '"same-origin"', description: '"include" for cookie auth across domains.' },
          { name: "anonymous", type: "boolean | { storage, storageKey }", defaultValue: "true", description: "On 401, get a session token from POST /sessions, keep it, and retry once. null storage keeps it in memory only." },
          { name: "fetch", type: "typeof fetch", description: "A custom fetch. The docs' demos use one that never leaves the tab." },
        ]}
      />
      <H3 id="session-storage">Where the session token lives</H3>
      <p>
        By default the anonymous session token is kept in <code>localStorage</code>, so a visitor keeps their conversation across reloads. Pass{" "}
        <code>{"anonymous: { storage: null }"}</code> to keep it in memory only, or your own storage object.
      </p>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/http-api/", title: "HTTP API", text: "The endpoints the client calls." },
          { to: "/guides/testing/", title: "Testing", text: "Test your UI against a mock server." },
        ]}
      />
    </>
  );
}
