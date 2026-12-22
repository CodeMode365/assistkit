import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, EventTag, H2, H3, Learn, NextSteps, Table, Term } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadStreamLab = () => import("../../playground/StreamLab");
const loadSseLab = () => import("../../playground/SseLab");

const SERVER_STREAM = `
const run = assistant.stream({ message: "What's the weather in Paris?", principal });

for await (const event of run) {
  if (event.type === "text.delta") process.stdout.write(event.delta);
  if (event.type === "tool.completed") console.log("\\n[tool]", event.toolName, event.status);
}

const result = await run.result(); // the final answer, tool calls, usage and cost
`;

const ABORT = `
const run = assistant.stream({ message, principal });
setTimeout(() => run.abort(), 10_000); // or: assistant.stream({ ..., signal })

// Breaking out of the loop cancels the run too.
for await (const event of run) {
  if (userClosedTheTab) break;
}
`;

const CLIENT = `
import { createAssistantClient } from "@assistkit/client";

const client = createAssistantClient({ endpoint: "/api/assistant" });
const controller = new AbortController();

for await (const event of client.streamMessage({ message: "Hi" }, { signal: controller.signal })) {
  if (event.type === "text.delta") output.textContent += event.delta;
  if (event.type === "error") showError(event.error.message);
}
`;

export function Streaming(): ReactNode {
  return (
    <>
      <Learn items={["see every event a run produces, on the server and in the browser", "read a stream in your own code", "stop a run early"]} />

      <Callout kind="plain">
        <Term t="streaming">Streaming</Term> means the answer appears word by word while the model writes it, instead of all at once at the end. AssistKit
        sends small messages called events: “a run started”, “here is some text”, “a tool finished”, “done”.
      </Callout>

      <H2 id="two-views">Two views of one run</H2>
      <p>
        Your server code sees every detail, including tool arguments and results. The browser gets a smaller set of events over{" "}
        <Term t="sse">Server-Sent Events</Term>, without anything private. Ask a question and compare.
      </p>
      <Demo load={loadStreamLab} title="Server events and browser events" hint="Try “Tell me a story” and press Stop halfway." minHeight={560} wide />

      <H2 id="server">On the server</H2>
      <p>
        <code>assistant.stream()</code> returns a run you can loop over. <code>assistant.chat()</code> is the same run without the events: it waits and returns
        the result.
      </p>
      <CodeBlock code={SERVER_STREAM} />
      <Table
        label="Server events"
        head={["Event", "When", "Carries"]}
        rows={[
          [<EventTag key="e" type="run.started" />, "The run begins.", "runId, conversationId"],
          [<EventTag key="e" type="step.started" />, "AssistKit asks the model.", "step number"],
          [<EventTag key="e" type="text.delta" />, "A piece of the answer arrives.", "delta (the new text)"],
          [<EventTag key="e" type="tool.started" />, "The model asked for a tool. Checks and the call follow.", "toolName, arguments"],
          [<EventTag key="e" type="tool.completed" />, "A tool call ended.", "status, result or error, durationMs"],
          [<EventTag key="e" type="approval.required" />, "The run paused for a person.", "the calls waiting"],
          [<EventTag key="e" type="step.completed" />, "The model finished one answer.", "finishReason, token usage"],
          [<EventTag key="e" type="run.completed" />, "The run is done.", "the full result"],
          [<EventTag key="e" type="error" />, "The run failed. Always the last event.", "an AssistantError"],
        ]}
      />
      <H3 id="stopping">Stopping a run</H3>
      <CodeBlock code={ABORT} />
      <p>
        Stopping cancels the model request and signals running tools through <code>ctx.signal</code>. When a browser disconnects, the HTTP handler stops the run
        the same way, so nobody pays for an answer nobody reads.
      </p>

      <H2 id="browser">In the browser</H2>
      <p>
        The HTTP handler turns server events into these browser events. <code>step</code> events stay on the server, tool events carry only names and status,
        and errors carry a safe message.
      </p>
      <Table
        label="Browser events"
        head={["Event", "Data"]}
        rows={[
          [<EventTag key="e" type="run.started" />, "runId, conversationId"],
          [<EventTag key="e" type="text.delta" />, "delta"],
          [<EventTag key="e" type="tool.started" />, "toolCallId, toolName"],
          [<EventTag key="e" type="tool.completed" />, "toolCallId, toolName, status, durationMs"],
          [<EventTag key="e" type="approval.required" />, "approvals: toolCallId, toolName, description"],
          [<EventTag key="e" type="run.completed" />, "result: the same body POST /chat returns"],
          [<EventTag key="e" type="error" />, "error: code and a message that is safe to show"],
        ]}
      />
      <ul>
        <li>
          Tool events are sent by default. Set <code>toolEvents: false</code> on the handler to hide even tool names.
        </li>
        <li>
          Approval requests do not include the tool's arguments unless you set <code>exposeApprovalArguments: true</code>. The <code>describeCall</code> text
          is what users see.
        </li>
        <li>
          While a stream is quiet, the handler sends a comment line (<code>: ping</code>) every <code>heartbeatMs</code> (15 seconds) so proxies keep the
          connection open.
        </li>
        <li>
          A request that fails before the run starts, such as a missing session, gets a normal JSON error with its HTTP status. Once streaming has started,
          failures arrive as an <EventTag type="error" /> event.
        </li>
      </ul>
      <H3 id="client">Reading the stream yourself</H3>
      <p>
        The React components do this for you. Without React, <Link to="/guides/browser-client/">@assistkit/client</Link> gives you the events as a loop:
      </p>
      <CodeBlock code={CLIENT} />
      <Callout kind="note">
        Some proxies hold back streamed responses until they are complete, so the answer appears all at once. The handler sends{" "}
        <code>Cache-Control: no-cache, no-transform</code> and <code>X-Accel-Buffering: no</code>, which fixes this for nginx. Others may need their own setting:
        see <Link to="/guides/production/#proxies">production</Link>.
      </Callout>

      <H2 id="wire-format">The wire format</H2>
      <p>
        Each event is a few lines of text: <code>event:</code> with the name, <code>data:</code> with JSON, then a blank line. The network may split this text
        anywhere, so the reader collects pieces until an event is complete. Both sides use the same helpers from <code>@assistkit/core</code>.
      </p>
      <Demo load={loadSseLab} title="Server-Sent Events, piece by piece" hint="Drag the chunk size down to 1 and watch the parser wait." minHeight={520} wide />

      <H2 id="turning-off">Turning streaming off</H2>
      <p>
        <code>streaming: {"{ enabled: false }"}</code> in the assistant config tells the React components to use <code>POST /chat</code> and wait for whole
        answers. Use it when a proxy in front of your app cannot stream. A single page can also decide for itself with the <code>stream</code> prop of{" "}
        <code>AssistantProvider</code>, or the <code>stream</code> option of <code>createChatStore</code>.
      </p>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/http-api/", title: "HTTP API", text: "Every endpoint, with a live explorer." },
          { to: "/guides/memory/", title: "Memory", text: "Where conversations are saved." },
        ]}
      />
    </>
  );
}
