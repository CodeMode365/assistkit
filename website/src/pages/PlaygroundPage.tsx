import type { ReactNode } from "react";
import { CodeBlock } from "../components/CodeBlock";
import { Callout, EventTag, H2, NextSteps, Table, Term } from "../components/content";
import { Demo } from "../components/Demo";

const loadPlayground = () => import("../playground/PlaygroundFull");

const BRIDGE = `
// A fetch function that hands requests to the handler instead of the network.
const handler = createAssistantHandler(assistant, { basePath: "/api/assistant", anonymous: { secret } });
const inTabFetch = (input, init) => handler(new Request(new URL(input, "https://demo.invalid"), init));

<AssistantProvider endpoint="/api/assistant" fetch={inTabFetch}>
  <AssistantWindow />
</AssistantProvider>
`;

export function PlaygroundPage(): ReactNode {
  return (
    <>
      <p>
        Everything below is the real AssistKit code: the server runtime, the HTTP <Term t="handler">handler</Term>, the browser client and the React chat window.
        Only the model is fake. A <Term t="mock">mock provider</Term> answers from a script, so you need no API key and nothing leaves this tab.
      </p>
      <Demo
        load={loadPlayground}
        title="Playground"
        hint="Chat on the left. On the right, Events shows what the server streams, HTTP shows every request, and State shows what the React hooks see."
        minHeight={640}
        wide
      />

      <H2 id="things-to-try">Things to try</H2>
      <Table
        label="Messages to try in the playground"
        head={["Type or pick", "What you will see"]}
        rows={[
          [<q key="q">Hello</q>, <>A plain answer streamed in pieces: one <EventTag type="run.started" />, many <EventTag type="text.delta" />, one <EventTag type="run.completed" />.</>],
          [<q key="q">What time is it?</q>, <>The model asks for the <code>get_time</code> tool. You see <EventTag type="tool.started" /> and <EventTag type="tool.completed" /> before the answer.</>],
          [<q key="q">Where is order 42?</q>, <>A tool that reads data. Try order 99: the tool throws a <code>ToolUserError</code> and the model explains it.</>],
          [<q key="q">Cancel order 42</q>, <>A tool with side effects. The run pauses with <EventTag type="approval.required" /> until you approve or deny.</>],
          [<q key="q">Tell me a story</q>, <>A long answer. Press Stop halfway: the text you already have stays, marked as stopped.</>],
          [<q key="q">Show me markdown</q>, <>Formatted text. The <code>javascript:</code> link is shown as plain text, never as a link.</>],
          ["Make the next answer fail", <>The provider throws a rate-limit error. The browser gets a safe <EventTag type="error" /> message and a Try again button.</>],
        ]}
      />

      <Callout kind="plain">
        A conversation with an AI assistant is a loop. Your message goes to the model; the model either answers or asks to use a tool; if it asks, your code runs
        the tool and the model tries again. The events on the right are that loop, narrated live.
      </Callout>

      <H2 id="real-or-scripted">What is real and what is scripted</H2>
      <Table
        label="Which parts of the playground are real"
        head={["Part", "In the playground", "In your app"]}
        rows={[
          ["Model", "Scripted replies from createMockProvider()", "OpenAI, Anthropic, Gemini, Ollama, …"],
          ["Assistant runtime", "The real @assistkit/server, in this tab", "The same code, on your Node.js server"],
          ["HTTP API", "The real handler, called through a fetch function", "The same handler, over the network"],
          ["Chat window", "The real @assistkit/react components", "The same components"],
          ["Storage", "In memory, gone when you reload", "In memory, or PostgreSQL, SQLite, Redis, MongoDB"],
        ]}
      />
      <p>
        The trick that makes it work: <code>AssistantProvider</code> accepts a <code>fetch</code> function, and the handler is a plain{" "}
        <code>(Request) =&gt; Promise&lt;Response&gt;</code> function. Connect the two and the browser talks to a server that lives in the same tab.
      </p>
      <CodeBlock title="How the playground is wired (simplified)" lang="tsx" code={BRIDGE} />
      <Callout kind="note">
        This is for demos only. In a real app the assistant must run on your server: it holds your API keys and decides who may see which conversation.
      </Callout>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/quickstart/", title: "Quickstart", text: "Build the same thing in your own project." },
          { to: "/concepts/", title: "Core concepts", text: "What each event means, and why the loop works the way it does." },
          { to: "/guides/http-api/#api-explorer", title: "API explorer", text: "Send raw HTTP requests to the same in-tab server." },
        ]}
      />
    </>
  );
}
