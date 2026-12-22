import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Step, Steps, Table, Term } from "../../components/content";
import { Demo } from "../../components/Demo";
import { InstallTabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadLab = () => import("../../playground/MockLab");

const FIRST_TEST = `
import { expect, it } from "vitest";
import { createAssistant } from "@assistkit/server";
import { createMockProvider } from "@assistkit/core/testing";
import { getOrder } from "../src/tools";

it("looks up the order before answering", async () => {
  const model = createMockProvider({
    responses: [
      { toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] },
      { content: "Order 42 has shipped." },
    ],
  });
  const assistant = createAssistant({ name: "test", provider: model, tools: [getOrder] });

  const result = await assistant.chat({ message: "Where is order 42?" });

  expect(result.toolCalls[0]).toMatchObject({ toolName: "get_order", status: "success" });
  expect(result.content).toBe("Order 42 has shipped.");
});
`;

const RESPONDER = `
const model = createMockProvider({
  // Called for every request once "responses" runs out.
  fallback: (request, callIndex) => {
    const last = request.messages.at(-1);
    if (last?.role === "tool") return { content: \`The tool said: \${last.content}\` };
    return { toolCalls: [{ name: "get_order", arguments: { orderId: "42" } }] };
  },
});
`;

const INSPECT = `
await assistant.chat({ message: "Hi", principal: { userId: "u1" } });

const sent = model.requests[0];
expect(sent.messages[0].content).toContain("You are the Acme help desk");
expect(sent.tools?.map((tool) => tool.name)).toEqual(["get_order"]);
`;

const PERMISSIONS = `
it("will not refund without permission", async () => {
  const model = createMockProvider({
    responses: [{ toolCalls: [{ name: "refund_order", arguments: { orderId: "42", amount: 10 } }] }, { content: "ok" }],
  });
  const assistant = createAssistant({ name: "test", provider: model, tools: [refundOrder] });

  const result = await assistant.chat({ message: "Refund 42", principal: { userId: "u1", permissions: [] } });

  expect(result.toolCalls[0]).toMatchObject({ status: "denied", error: { code: "TOOL_PERMISSION_DENIED" } });
});
`;

const STREAM = `
it("streams and can be stopped", async () => {
  const model = createMockProvider({ responses: [{ content: "A long answer ".repeat(50) }], chunkDelayMs: 5 });
  const assistant = createAssistant({ name: "test", provider: model });

  const run = assistant.stream({ message: "Tell me everything" });
  const types: string[] = [];
  for await (const event of run) {
    types.push(event.type);
    if (types.filter((type) => type === "text.delta").length === 3) run.abort();
  }

  await expect(run.result()).rejects.toMatchObject({ code: "ABORTED" });
});
`;

const HTTP = `
import { createAssistantHandler } from "@assistkit/server/http";

const handler = createAssistantHandler(assistant, {
  basePath: "/api/assistant",
  authenticate: ({ request }) =>
    request.headers.get("authorization") === "Bearer test-user" ? { userId: "test-user" } : null,
});

it("rejects requests without a user", async () => {
  const response = await handler(new Request("http://test/api/assistant/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "Hi" }),
  }));
  expect(response.status).toBe(401);
});
`;

const CLIENT = `
import { createAssistantClient, createChatStore } from "@assistkit/client";

// The client and the handler talk without a network or a port.
const client = createAssistantClient({
  endpoint: "/api/assistant",
  fetch: (input, init) => handler(new Request(new URL(String(input), "http://test"), init)),
  headers: { authorization: "Bearer test-user" },
});

it("shows the answer", async () => {
  const chat = createChatStore(client);
  await chat.send("Hi");
  expect(chat.getState().messages.at(-1)?.content).toBe("Echo: Hi");
});
`;

const CONTRACT = `
import { describe, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";
import { myStore } from "../src/my-store";

conversationStoreContract("my store", { describe, it }, () => myStore({ url: process.env.TEST_DATABASE_URL }));
memoryStoreContract("my store", { describe, it }, () => myStore({ url: process.env.TEST_DATABASE_URL }));
`;

export function Testing(): ReactNode {
  return (
    <>
      <Learn items={["test an assistant without a model, an API key or a network", "check tools, permissions and approvals with exact results", "test your HTTP routes and your interface", "prove a custom store behaves correctly"]} />

      <Callout kind="plain">
        A real model answers differently every time, costs money and needs a network. In tests you replace it with a <Term t="mock">mock provider</Term>: a fake
        model that replies with a script you write. Everything else (tools, permissions, memory, the HTTP handler) is the real code.
      </Callout>

      <H2 id="setup">Set up</H2>
      <p>
        <code>createMockProvider</code> ships in <code>@assistkit/core</code>, which the server package already uses. Add it to your own dev dependencies so
        your tests can import it:
      </p>
      <InstallTabs packages="@assistkit/core vitest" dev />
      <p>
        These examples use <a href="https://vitest.dev/">Vitest</a>. Jest and <code>node:test</code> work the same way.
      </p>

      <H2 id="first-test">Your first test</H2>
      <Steps>
        <Step title="Write the script">Each entry in <code>responses</code> is one reply from the model, used in order.</Step>
        <Step title="Run the assistant">Pass the mock as <code>provider</code>, with the same tools as your app.</Step>
        <Step title="Check the result">The result lists every tool call with its status and error code.</Step>
      </Steps>
      <CodeBlock title="assistant.test.ts" code={FIRST_TEST} mark={[8, 9, 10, 11]} />

      <H2 id="try-it">Try it: script a model</H2>
      <p>
        Build a script, run it against the real assistant, and copy the test it produces. Try a tool call with bad arguments, or a tool that does not exist,
        and see what your test should expect.
      </p>
      <Demo load={loadLab} title="Mock model test builder" hint="Pick “Bad arguments” and run it. The model gets the error and can answer." minHeight={560} wide />

      <H2 id="mock-provider">The mock provider</H2>
      <PropTable
        label="createMockProvider options"
        rows={[
          { name: "responses", type: "MockResponder[]", description: "Replies used in order: { content }, { toolCalls }, { error }, or a function." },
          { name: "fallback", type: "MockResponder", defaultValue: "echo", description: "Used when responses run out. By default it answers “Echo: ” and the last user message." },
          { name: "model", type: "string", defaultValue: '"mock-model"', description: "The model name it reports." },
          { name: "capabilities", type: "Partial<ProviderCapabilities>", description: "Pretend not to support tools or streaming, to test those paths." },
          { name: "chunkSize", type: "number", defaultValue: "8", description: "Characters per streamed text chunk." },
          { name: "chunkDelayMs", type: "number", defaultValue: "0", description: "Wait before each chunk, to test stopping mid-answer." },
          { name: "embeddingDimensions", type: "number", defaultValue: "16", description: "Size of its repeatable fake embeddings." },
        ]}
      />
      <Table
        label="What the mock gives back"
        head={["Member", "Use it to"]}
        rows={[
          [<code key="m">requests</code>, "See every request the model received: messages, tools, settings."],
          [<code key="m">enqueue(...replies)</code>, "Add replies during a test."],
          [<code key="m">reset()</code>, "Restore the original script and forget past requests."],
        ]}
      />
      <H3 id="responders">Replies that depend on the request</H3>
      <p>A reply can be a function. It receives the request and its position, so the fake model can react to what it was sent.</p>
      <CodeBlock code={RESPONDER} />
      <H3 id="inspect">Check what the model was sent</H3>
      <p>Use <code>requests</code> to check your instructions, the tools offered to this user, and what earlier tool calls returned.</p>
      <CodeBlock code={INSPECT} />
      <Callout kind="note">
        A run keeps adding to one message list, so after the run every entry in <code>requests</code> shows the full conversation. To check what the model
        saw at a particular step, record it in a reply function: <code>{"(request) => { seen.push([...request.messages]); return { content: \"ok\" }; }"}</code>.
      </Callout>

      <H2 id="what-to-test">What to test</H2>
      <Table
        label="Worth a test"
        head={["Test", "Why"]}
        rows={[
          ["Each tool with valid and invalid arguments", "Models make mistakes. Your schema should catch them."],
          ["Each permission and authorize rule", "These protect your users' data. Test the “no” case."],
          ["Tools with side effects", <>They should wait for <Link key="a" to="/guides/approvals/">approval</Link>, or fail without it.</>],
          ["A model error", "Your app should show a safe message, not crash."],
          ["Two users", <>One user must never see another user's conversations. See <Link key="s" to="/guides/identity-and-security/">Identity and security</Link>.</>],
        ]}
      />
      <CodeBlock title="permissions.test.ts" code={PERMISSIONS} />

      <H2 id="streaming">Streaming and stopping</H2>
      <p>
        Set <code>chunkDelayMs</code> so the answer arrives slowly, then stop it partway. The run ends with an <code>ABORTED</code> error.
      </p>
      <CodeBlock code={STREAM} />

      <H2 id="http">Your HTTP routes</H2>
      <p>
        The handler takes a standard <code>Request</code> and returns a <code>Response</code>, so you can call it directly. No server, no port.
      </p>
      <CodeBlock code={HTTP} />

      <H2 id="interface">Your interface</H2>
      <p>
        Give <code>@assistkit/client</code> a <code>fetch</code> that calls the handler. The same trick runs every demo on this site: the server is in your
        browser tab.
      </p>
      <CodeBlock code={CLIENT} />

      <H2 id="contract-tests">Contract tests for your own store</H2>
      <p>
        If you <Link to="/guides/memory/#own-store">write your own store</Link>, the contract suites check it behaves the way AssistKit expects: scoping,
        ordering, pending approvals, deletion. They work with any test runner that has <code>describe</code> and <code>it</code>.
      </p>
      <CodeBlock title="my-store.test.ts" code={CONTRACT} />
      <Callout kind="note">
        Each test uses a new random tenant, so the suites can share a test database with other data. If your store drops old messages past a limit, pass{" "}
        <code>{"{ trimsMessages: true }"}</code> as the fourth argument; the limit must be at least 20.
      </Callout>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/production/", title: "Production checklist", text: "What to check before real users arrive." },
          { to: "/guides/errors-and-retries/", title: "Errors and retries", text: "The error codes your tests will see." },
        ]}
      />
    </>
  );
}
