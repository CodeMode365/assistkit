import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, Details, EventTag, H2, H3, Learn, NextSteps, PropTable, Step, Steps } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadDemo = () => import("../../playground/ApprovalsDemo");

const TOOL = `
export const cancelOrder = createTool({
  name: "cancel_order",
  description: "Cancel a customer order by its id",
  parameters: z.object({ orderId: z.string() }),
  sideEffects: true,                               // approval is the default for these
  describeCall: ({ orderId }) => \`Cancel order \${orderId}\`, // the question the user sees
  execute: ({ orderId }, ctx) => ctx.services.orders.cancel(orderId),
});
`;

const WIRE = `
event: approval.required
data: {"runId":"run_…","approvals":[{"toolCallId":"call_1","toolName":"cancel_order","description":"Cancel order 7"}]}

POST /api/assistant/conversations/c_123/approvals
{ "decisions": [{ "toolCallId": "call_1", "approved": true }] }
`;

const CUSTOM_UI = `
import { useChat } from "@assistkit/react";

function MyApprovals() {
  const { pendingApprovals, respondToApprovals, isBusy } = useChat();
  if (pendingApprovals.length === 0) return null;
  return pendingApprovals.map((approval) => (
    <div key={approval.toolCallId}>
      <p>{approval.description}</p>
      <button disabled={isBusy} onClick={() => respondToApprovals([{ toolCallId: approval.toolCallId, approved: true }])}>Yes</button>
      <button disabled={isBusy} onClick={() => respondToApprovals([{ toolCallId: approval.toolCallId, approved: false, reason: "Not now" }])}>No</button>
    </div>
  ));
}
`;

const SERVER_RESUME = `
// Without the HTTP handler, for example from a Slack button or an admin screen:
const result = await assistant
  .resumeWithApprovals({
    conversationId,
    principal,                                    // the same user who owns the conversation
    decisions: [{ toolCallId, approved: true }],
  })
  .result();
`;

const HANDLER = `
createAssistant({
  // ...
  approvals: {
    // Decide in code. Throwing counts as "no".
    handler: async ({ toolName, arguments: args, principal, description }) => {
      if (toolName === "refund_order" && args.amount <= 20) return { approved: true };
      return { approved: false, reason: "Refunds over $20 need a person." };
    },
    timeoutMs: 10 * 60_000, // how long a paused run waits for a person (default 15 minutes)
  },
});
`;

export function Approvals(): ReactNode {
  return (
    <>
      <Learn items={["make a tool wait for a yes before it runs", "let a person decide in the chat, or a rule decide in code", "build your own approval buttons"]} />

      <Callout kind="plain">
        Some actions should not happen just because a model asked, such as cancelling an order or sending an email. With approvals, AssistKit stops before
        the action, asks, and only continues after a yes. A no is fine too: the model is told the action did not happen and carries on.
      </Callout>

      <H2 id="try-it">Try it</H2>
      <p>
        Ask the assistant to cancel an order. With “The person in the chat”, it pauses and shows buttons. With “A rule in server code”, your code decides at once
        and nobody is asked.
      </p>
      <Demo load={loadDemo} title="Approvals" hint="Watch the HTTP tab: the answer to the buttons is a separate request." minHeight={700} wide />

      <H2 id="mark-a-tool">Mark a tool</H2>
      <p>
        Tools with <code>sideEffects: true</code> ask for approval unless you say otherwise. Any tool can ask with <code>permission: "approval"</code>, and{" "}
        <code>toolPolicy.permissions</code> can change it per assistant.
      </p>
      <CodeBlock code={TOOL} mark={[5, 6]} />

      <H2 id="person">When a person decides</H2>
      <Steps>
        <Step title="The model asks for the tool">
          <p>
            AssistKit runs all the usual checks first (<Link to="/guides/tools/#pipeline">see the pipeline</Link>), so nobody is asked about a call that would be
            refused anyway.
          </p>
        </Step>
        <Step title="The run pauses">
          <p>
            The pending call is saved with the conversation, the stream sends <EventTag type="approval.required" /> and ends, and the run status is{" "}
            <code>awaiting_approval</code>. Nothing holds a connection open while the person thinks.
          </p>
        </Step>
        <Step title="The chat asks">
          <p>
            The React window shows the <code>describeCall</code> text with Approve and Deny buttons.
          </p>
        </Step>
        <Step title="The answer comes back">
          <p>
            The browser posts the decisions. AssistKit checks the call again, runs it or skips it, and the model continues from where it stopped.
          </p>
        </Step>
      </Steps>
      <CodeBlock title="On the wire" lang="http" code={WIRE} />
      <H3 id="rules">Rules that keep this safe</H3>
      <ul>
        <li>
          Approvals need a saved conversation, because the paused run lives there. A run without a <code>conversationId</code> cannot pause, so it is refused
          with <code>APPROVAL_REQUIRED</code> unless an approval handler decides.
        </li>
        <li>Only the user who owns the conversation can answer. Conversations are looked up by that user's scope, so nobody else can find the pending call.</li>
        <li>
          A pending call expires after <code>approvals.timeoutMs</code> (15 minutes). Answering later counts as a no.
        </li>
        <li>A call with no decision in the answer counts as a no. So does sending a new message instead of answering.</li>
        <li>
          <code>requires</code> and <code>authorize</code> run again when the answer arrives, in case the user's permissions changed in between.
        </li>
      </ul>
      <H3 id="custom-ui">Your own buttons</H3>
      <CodeBlock title="MyApprovals.tsx" lang="tsx" code={CUSTOM_UI} />
      <p>
        Without React, the same works with <code>createChatStore().respondToApprovals()</code> from <Link to="/guides/browser-client/">@assistkit/client</Link>.
        On the server, you can answer from anywhere:
      </p>
      <CodeBlock code={SERVER_RESUME} />

      <H2 id="handler">When code decides</H2>
      <p>
        An approval handler answers every approval on the server, right away. Use it for rules (“small refunds are fine”), for a policy engine, or to send
        requests to a person outside the chat.
      </p>
      <CodeBlock code={HANDLER} />
      <PropTable
        label="What the handler gets"
        rows={[
          { name: "toolName", type: "string", description: "The tool the model wants to call." },
          { name: "arguments", type: "unknown", description: "The arguments, already checked against the tool's schema." },
          { name: "description", type: "string", description: "The describeCall text." },
          { name: "principal, scope", type: "Principal, Scope", description: "Who is asking." },
          { name: "conversationId, runId, toolCallId", type: "string", description: "For logs and audit trails." },
        ]}
      />
      <Callout kind="note">
        With a handler, no person is asked, even in a saved conversation. To mix both, approve or deny clear cases in your own tool code and leave the rest to
        the person, or use two tools with different permissions.
      </Callout>

      <Details summary="Is “please approve” in a message the same as an approval?">
        <p>
          No. Only the approval request (or your handler) counts. A user typing “yes, approved” into the chat is just a message, and the model cannot approve
          anything on its own.
        </p>
      </Details>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/streaming/", title: "Streaming", text: "Every event the browser receives." },
          { to: "/guides/react/", title: "React UI", text: "Style the approval prompt." },
        ]}
      />
    </>
  );
}
