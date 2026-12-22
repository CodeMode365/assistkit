import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, Details, H2, H3, Learn, NextSteps, PropTable, Step, Steps, Table, Term } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadLab = () => import("../../playground/ToolLab");

const FIRST_TOOL = `
import { createTool, ToolUserError } from "@assistkit/server";
import { z } from "zod";

export const getOrder = createTool({
  name: "get_order",
  description: "Look up an order by its number. Use when the user asks about an order.",
  parameters: z.object({
    orderId: z.string().describe("The order number, for example 42"),
  }),
  execute: async ({ orderId }, ctx) => {
    const order = await ctx.services.orders.find(orderId, ctx.scope.tenantId);
    if (!order) throw new ToolUserError(\`There is no order \${orderId}.\`);
    return { id: order.id, status: order.status, item: order.item };
  },
});
`;

const REGISTER = `
const assistant = createAssistant({
  name: "Shop helper",
  provider: { type: "openai", model: "gpt-5-mini", apiKey: process.env.OPENAI_API_KEY },
  tools: [getOrder, cancelOrder],
  services: { orders },   // your database layer, handed to every tool
});
`;

const GUARDED = `
export const cancelOrder = createTool({
  name: "cancel_order",
  description: "Cancel an order that has not shipped yet",
  parameters: z.object({ orderId: z.string() }),
  sideEffects: true,                  // asks for approval by default
  requires: ["orders:write"],         // the user must hold this permission
  authorize: async ({ principal, arguments: { orderId }, services }) =>
    (await services.orders.ownerOf(orderId)) === principal?.userId, // only your own orders
  describeCall: ({ orderId }) => \`Cancel order \${orderId}\`,     // what the approver sees
  execute: ({ orderId }, ctx) => ctx.services.orders.cancel(orderId, { signal: ctx.signal }),
});
`;

const POLICY = `
createAssistant({
  // ...
  toolPolicy: {
    permissions: { cancel_order: "auto", delete_account: "disabled" }, // override per tool
    allowSideEffects: process.env.READ_ONLY !== "true",                // switch off all writes
  },
});
`;

const ERRORS = `
execute: async ({ orderId }) => {
  const order = await db.orders.find(orderId);
  // The model sees this message and can tell the user.
  if (!order) throw new ToolUserError(\`There is no order \${orderId}.\`);
  // Anything else (a database error, a bug) is logged on your server. The model
  // only learns that the tool failed, so internal details never reach the chat.
  return order;
}
`;

const RETRY = `
createTool({
  name: "get_exchange_rate",
  // ...
  idempotent: true,           // calling it twice is harmless, so AssistKit may retry it
  timeoutMs: 5_000,           // per attempt; default limits.toolTimeoutMs (30 s)
  retry: { maxAttempts: 4 },  // default 3 attempts, 200 ms growing to 2 s
  execute: ({ from, to }, ctx) => rates.get(from, to, { signal: ctx.signal }),
});
`;

const RESULTS = `
createTool({
  name: "search_products",
  // ...
  output: z.array(z.object({ id: z.string(), name: z.string(), price: z.number() })),
  // The model reads text. Short, plain text costs fewer tokens than raw JSON.
  formatResult: (products) => products.map((p) => \`\${p.name} (\${p.id}): $\${p.price}\`).join("\\n"),
  execute: ({ query }) => catalog.search(query),
});
`;

export function Tools(): ReactNode {
  return (
    <>
      <Learn
        items={[
          "write a tool the model can call",
          "decide who may use it and when a person must approve it",
          "handle errors, slow services and retries",
          "follow one tool call through every safety check, live",
        ]}
      />

      <Callout kind="plain">
        A <Term t="tool" /> is a function on your server that the model may ask to run, such as “look up order 42”. The model never runs anything itself. It
        only asks. AssistKit checks the request, runs your function, and gives the result back to the model so it can answer.
      </Callout>

      <H2 id="first-tool">Your first tool</H2>
      <Steps>
        <Step title="Describe it">
          <p>
            Give it a <code>name</code> and a <code>description</code>. The model reads the description to decide when to use the tool, so write it for the model:
            what the tool does and when to use it.
          </p>
        </Step>
        <Step title="Say what it needs">
          <p>
            <code>parameters</code> is a <Term t="zod">Zod</Term> schema. AssistKit shows it to the model and checks every call against it, so{" "}
            <code>execute</code> only ever gets valid input.
          </p>
        </Step>
        <Step title="Write the code">
          <p>
            <code>execute</code> gets the checked arguments and a context with the signed-in user, your services and a cancel signal. Whatever it returns goes back
            to the model.
          </p>
        </Step>
      </Steps>
      <CodeBlock title="tools/get-order.ts" code={FIRST_TOOL} />
      <CodeBlock title="server.ts" code={REGISTER} />
      <Callout kind="security">
        Treat arguments as input from a stranger. The model writes them, and a user can talk the model into writing almost anything. The schema checks their
        shape; your code must still check that this user may touch this order. Use <code>ctx.scope</code> or <code>ctx.principal</code> for that, never an id
        the model sent.
      </Callout>

      <H2 id="pipeline">Follow one tool call</H2>
      <p>
        Every call passes the same gates, in this order. Pick a scenario, or change the settings and press the button: the lab runs the real AssistKit tool
        executor in your browser, with a scripted model that calls <code>refund_order</code>.
      </p>
      <Demo load={loadLab} title="Tool call pipeline" hint="Start with “Everything fine”, then try “Refund over 50” and tick “User is a manager”." minHeight={760} wide />
      <p>
        A call that is denied or fails does not stop the run. The model gets a short message instead of a result, and usually tells the user what went wrong or
        tries something else.
      </p>

      <H2 id="permissions">Who may use a tool</H2>
      <Table
        label="Tool permissions"
        head={["permission", "What happens"]}
        rows={[
          [<code key="p">auto</code>, "Runs when the model asks, if the user passes requires and authorize. The default for tools without side effects."],
          [
            <code key="p">approval</code>,
            <>
              Waits for a yes from a person or your approval handler before each call. The default when <code>sideEffects: true</code>.{" "}
              <Link to="/guides/approvals/">Approvals</Link>
            </>,
          ],
          [<code key="p">disabled</code>, "Never offered to the model. If it asks anyway, the call is refused."],
        ]}
      />
      <CodeBlock title="tools/cancel-order.ts" code={GUARDED} mark={[5, 6, 7, 8]} />
      <p>
        <code>requires</code> lists permissions the <Term t="principal">user</Term> must all hold. <code>authorize</code> is your own check, for rules that
        depend on the data, such as “only your own orders”. If it throws, the call is denied. Both run before approval, so nobody is asked to approve a call the
        user may not make.
      </p>
      <H3 id="policy">Turning tools off for a whole assistant</H3>
      <CodeBlock code={POLICY} />
      <p>
        <code>toolPolicy.allowExecution: false</code> switches off every tool, and <code>allowSideEffects: false</code> every tool marked{" "}
        <code>sideEffects</code>. Neither is offered to the model while switched off.
      </p>

      <H2 id="context">What a tool gets</H2>
      <PropTable
        label="Tool context"
        rows={[
          { name: "principal", type: "Principal | undefined", description: <>The signed-in user, from your server. <Link to="/guides/identity-and-security/#principal">Identity</Link></> },
          { name: "scope", type: "{ tenantId, userId }", description: "Whose data this run may touch. Filter every query by it." },
          { name: "services", type: "your services", description: "The services object from the assistant config, such as database clients." },
          { name: "context", type: "AppContext", description: <>Trusted context for this run. <Link to="/guides/identity-and-security/#context">Context</Link></> },
          { name: "signal", type: "AbortSignal", description: "Fires when the run is cancelled or the tool times out. Pass it to fetch and database calls." },
          { name: "state", type: "Map", description: "Working memory shared by the tools of one run." },
          { name: "attempt", type: "number", description: "1 on the first try, higher when an idempotent tool is retried." },
          { name: "logger", type: "Logger", description: "The assistant's logger, with the run id attached." },
          { name: "conversationId, runId, toolCallId", type: "string", description: "Ids for logs and idempotency keys." },
        ]}
      />

      <H2 id="errors">When something goes wrong</H2>
      <CodeBlock code={ERRORS} />
      <Table
        label="What the model is told"
        head={["Your tool", "The model is told", "Code"]}
        rows={[
          [<>throws <code>ToolUserError</code></>, "your message", <code key="c">TOOL_EXECUTION_ERROR</code>],
          ["throws anything else", "that the tool failed, nothing more", <code key="c">TOOL_EXECUTION_ERROR</code>],
          [<>runs longer than <code>timeoutMs</code></>, "that the tool timed out", <code key="c">EXECUTION_TIMEOUT</code>],
          [<>returns something <code>output</code> rejects</>, "that the result was invalid", <code key="c">INVALID_TOOL_OUTPUT</code>],
        ]}
      />
      <p>
        Each call is recorded in <code>result.toolCalls</code> with a <code>status</code>: <code>success</code>; <code>error</code> when the tool was missing, got
        bad arguments, failed or timed out; or <code>denied</code> when a check stopped it before it ran (disabled, permission, policy, approval).
      </p>

      <H2 id="retries">Timeouts and retries</H2>
      <p>
        Each call has a time limit: <code>timeoutMs</code> on the tool, or <code>limits.toolTimeoutMs</code> (30 seconds). Retries happen only for tools marked{" "}
        <code>idempotent</code>, because running a payment twice is worse than failing once.
      </p>
      <CodeBlock code={RETRY} />

      <H2 id="results">Shaping results</H2>
      <p>
        By default the model gets the result as JSON, cut to <code>limits.maxToolResultChars</code> (16,000 characters). <code>output</code> checks the result
        before the model sees it, and <code>formatResult</code> turns it into text.
      </p>
      <CodeBlock code={RESULTS} />

      <H2 id="parallel">Several calls at once</H2>
      <p>
        A model can ask for several tools in one step. AssistKit runs up to <code>limits.maxConcurrentTools</code> (4) at the same time. Mark a tool{" "}
        <code>parallel: false</code> when it must not overlap with others: the whole step then runs one call after another.
      </p>

      <H2 id="options">All tool options</H2>
      <PropTable
        label="createTool options"
        rows={[
          { name: "name", type: "string", description: "1 to 64 letters, digits, _ or -. Unique per assistant." },
          { name: "description", type: "string", description: "When and why to use the tool. Required: the model chooses tools by it." },
          { name: "parameters", type: "z.ZodType", description: "Zod v4 schema for the arguments. Use .describe() on fields to help the model." },
          { name: "execute", type: "(args, ctx) => result", description: "Your code. May be async." },
          { name: "output", type: "z.ZodType", description: "Checks the result before the model sees it." },
          { name: "permission", type: '"auto" | "approval" | "disabled"', defaultValue: "from sideEffects", description: "See who may use a tool." },
          { name: "sideEffects", type: "boolean", defaultValue: "false", description: "The tool changes something outside, such as sending an email. Defaults the permission to approval." },
          { name: "requires", type: "string[]", description: "Permissions the user must all hold." },
          { name: "authorize", type: "(ctx) => boolean", description: "Your own check before every call. Throwing denies the call." },
          { name: "describeCall", type: "(args) => string", description: "What an approver sees, for example “Cancel order 42”." },
          { name: "timeoutMs", type: "number", defaultValue: "30000", description: "Time limit per attempt." },
          { name: "idempotent", type: "boolean", defaultValue: "false", description: "Safe to run twice. Only idempotent tools are retried." },
          { name: "retry", type: "Partial<RetryPolicy>", defaultValue: "3 attempts", description: "maxAttempts, initialDelayMs, maxDelayMs and more, for idempotent tools." },
          { name: "parallel", type: "boolean", defaultValue: "true", description: "false makes the whole step run its calls one at a time." },
          { name: "formatResult", type: "(result) => string", defaultValue: "JSON", description: "The text the model sees." },
        ]}
      />

      <H2 id="good-tools">Writing tools models use well</H2>
      <ul>
        <li>One job per tool. “get_order” and “cancel_order” beat one “manage_order” with a mode argument.</li>
        <li>Say when to use it in the description, not just what it does.</li>
        <li>
          Name fields plainly and add <code>.describe()</code> to anything that is not obvious, such as units or formats.
        </li>
        <li>Return only what the model needs to answer. Less text is cheaper and leaves less room for mistakes.</li>
        <li>
          Use <code>ToolUserError</code> for problems the user can fix, such as a wrong order number, so the model can ask again.
        </li>
      </ul>
      <Details summary="Can the model run code I did not write?">
        <p>
          No. A model's reply is only text. AssistKit runs the <code>execute</code> function of a tool you registered, with arguments that passed your schema.
          Nothing the model writes is ever evaluated as code.
        </p>
      </Details>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/approvals/", title: "Approvals", text: "Let a person say yes before a tool runs." },
          { to: "/guides/identity-and-security/", title: "Identity and security", text: "Where the principal comes from." },
        ]}
      />
    </>
  );
}
