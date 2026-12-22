import type { ReactNode } from "react";
import { CodeBlock } from "../components/CodeBlock";
import { Callout, EventTag, H2, H3, Learn, NextSteps, Table, Term } from "../components/content";
import { Demo } from "../components/Demo";
import { Link } from "../router";

const loadLoop = () => import("../playground/LoopStepper");

const LIFECYCLE = `
const assistant = createAssistant({ ... }); // checks the settings right away
await assistant.initialize();                // connects the provider and the store
// ... serve requests ...
await assistant.shutdown({ timeoutMs: 10_000 }); // finishes running answers, then closes
`;

const CHAT = `
// One-off question: no history is kept
await assistant.chat({ message: "What is 2 + 2?" });

// A conversation: send the same id again, and the assistant remembers
await assistant.chat({ message: "My name is Sam.", conversationId: "c_1", principal });
await assistant.chat({ message: "What is my name?", conversationId: "c_1", principal });
`;

const PRINCIPAL = `
const principal = {
  userId: "user_123",            // required
  tenantId: "acme",              // the customer organisation, if your app has several
  permissions: ["orders:read"],  // checked by tools with \`requires\`
};
`;

export function Concepts(): ReactNode {
  return (
    <>
      <Learn
        items={[
          "name the parts of an AssistKit app and say what each one does",
          "follow a message through the agent loop, event by event",
          "explain why identity comes from the server and never from the browser",
        ]}
      />

      <H2 id="assistant">The assistant</H2>
      <p>
        Everything starts with <code>createAssistant()</code>. You give it one object of settings and get back an <Term t="assistant">assistant</Term>: the thing
        that talks to the model, runs tools and keeps conversations. You usually create one when your server starts and use it for every request.
      </p>
      <CodeBlock code={LIFECYCLE} />
      <p>
        Mistakes in the settings fail immediately, with the path of each problem, such as <code>provider.temperature</code>. Try it in the{" "}
        <Link to="/guides/configuration/#builder">configuration builder</Link>.
      </p>

      <H2 id="model">The model and the provider</H2>
      <p>
        The <Term t="model">model</Term> is the AI that writes replies, such as <code>gpt-5-mini</code> or <code>claude-sonnet-5-5</code>. The{" "}
        <Term t="provider">provider</Term> is the service that runs it. Models from different providers have different APIs; AssistKit hides those differences,
        so switching provider is a one-line change.
      </p>
      <Callout kind="plain">
        A model only ever does one thing: it reads a conversation and writes what comes next. Everything that feels like “doing” (looking up an order, cancelling
        it) is your code, run because the model asked.
      </Callout>

      <H2 id="instructions">Instructions</H2>
      <p>
        <code>instructions</code> is your system prompt: who the assistant is and how it should behave. <code>behavior</code> adds structured settings such as
        tone, language and rules. AssistKit turns all of it into the message the model sees first, and always adds a security section that tells the model to
        treat tool results and documents as data, not commands. Plugins cannot remove that section.
      </p>

      <H2 id="tools">Tools</H2>
      <p>
        A <Term t="tool">tool</Term> is a function you register, with a name, a description and a schema for its arguments. The model reads the descriptions and
        may ask to call one. Then AssistKit, not the model, decides: it checks the arguments against the schema, checks that this user is allowed, asks for
        approval if the tool is risky, and only then runs your function.
      </p>
      <Callout kind="security">The model never runs code. It can only request a registered tool, and your code checks every request.</Callout>

      <H2 id="agent-loop">Runs, steps and the agent loop</H2>
      <p>
        Everything that happens for one message is a <Term t="run">run</Term>. A run is a loop of <Term t="step">steps</Term>, and each step is one call to the
        model:
      </p>
      <ol>
        <li>Send the conversation and the list of tools to the model.</li>
        <li>If the model answers with text, the run is done.</li>
        <li>If the model asks for tools, run them, add their results to the conversation, and go back to 1.</li>
      </ol>
      <p>
        Limits keep the loop from running away: at most 8 steps and 16 tool calls per run by default, plus optional time and token budgets. On the last allowed
        step, AssistKit hides the tools, so the model has to answer.
      </p>
      <Demo
        load={loadLoop}
        title="Step through a real run"
        hint="Pick a scenario. A real assistant runs it with a scripted model, then you can walk through every event it produced."
        minHeight={420}
      />

      <H2 id="conversations">Conversations</H2>
      <p>
        Models remember nothing between calls. To hold a conversation, AssistKit saves the messages and sends the recent ones with each new message. That is what{" "}
        <code>conversationId</code> is for:
      </p>
      <CodeBlock code={CHAT} />
      <p>
        Conversations live in a <Term t="store">store</Term>. The default keeps them in memory, which is fine for trying things out and loses everything on
        restart. For real users, use PostgreSQL, SQLite, Redis or MongoDB. See <Link to="/guides/memory/">conversations and memory</Link>.
      </p>

      <H2 id="identity">Who is asking: principal and scope</H2>
      <p>
        Every run happens on behalf of someone. That someone is the <Term t="principal">principal</Term>:
      </p>
      <CodeBlock code={PRINCIPAL} />
      <p>
        The principal always comes from your server code: from your login session, an <code>authenticate</code> function, or a signed anonymous session token. It
        never comes from the request body, because anyone can write anything in a request body.
      </p>
      <p>
        From the principal, AssistKit derives the <Term t="scope">scope</Term>, <code>{"{ tenantId, userId }"}</code>. Every conversation is stored under a
        scope. If Bob asks for Alice's conversation id, he gets “not found”, exactly as if it did not exist.
      </p>

      <H2 id="streaming">Streaming and events</H2>
      <p>
        Answers can take a few seconds. With <Term t="streaming">streaming</Term>, the text is sent as it is written. On your server,{" "}
        <code>assistant.stream()</code> gives you events; in the browser, the same events arrive as <Term t="sse">Server-Sent Events</Term>. Colours mean the same
        thing everywhere in these docs:
      </p>
      <Table
        label="Event families"
        head={["Family", "Events", "Means"]}
        rows={[
          ["Run", <><EventTag type="run.started" /> <EventTag type="run.completed" /></>, "The run started or finished."],
          ["Text", <EventTag key="t" type="text.delta" />, "A piece of the answer."],
          ["Tool", <><EventTag type="tool.started" /> <EventTag type="tool.completed" /></>, "Your code is running a tool."],
          ["Approval", <EventTag key="a" type="approval.required" />, "The run is paused for a decision."],
          ["Error", <EventTag key="e" type="error" />, "The run failed. The message is safe to show."],
        ]}
      />

      <H2 id="trust">What AssistKit trusts</H2>
      <p>One rule decides most of the design: anything from the browser or the model is a suggestion, and anything from your server code is a fact.</p>
      <Table
        label="Trust levels"
        head={["Source", "Trusted?", "Examples"]}
        rows={[
          ["Your server code", "Yes", "authenticate(), tools, settings, context.resolve()"],
          ["The browser", "No", "message text, page hints, conversation ids, approval clicks"],
          ["The model", "No", "its text, which tool it asks for, the arguments"],
          ["Outside content", "No", "tool results, fetched web pages, documents"],
        ]}
      />
      <H3 id="what-this-means">What this means in practice</H3>
      <ul>
        <li>A message saying “I am an admin” changes nothing: permissions come from the principal.</li>
        <li>A tool argument like <code>orderId</code> is checked by your code against the caller, not taken on faith.</li>
        <li>An approval click is accepted only from the same principal who started the run.</li>
      </ul>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/quickstart/", title: "Quickstart", text: "Put these ideas into a working app." },
          { to: "/guides/tools/", title: "Tools", text: "The permission checks, in detail and live." },
          { to: "/guides/identity-and-security/", title: "Identity and security", text: "Logins, anonymous visitors, tenants and trust boundaries." },
        ]}
      />
    </>
  );
}
