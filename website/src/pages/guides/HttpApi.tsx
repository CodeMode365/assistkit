import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, PropTable, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Tabs } from "../../components/Tabs";
import { Link } from "../../router";

const loadExplorer = () => import("../../playground/ApiExplorer");

const CREATE = `
import { createAssistantHandler } from "@assistkit/server/http";

export const handler = createAssistantHandler(assistant, {
  basePath: "/api/assistant",
  authenticate: async ({ request }) => {
    const user = await getUserFromSession(request); // your auth
    return user ? { userId: user.id, tenantId: user.orgId } : null;
  },
});
`;

const NEXT = `
// app/api/assistant/[...path]/route.ts
import { handler } from "@/lib/assistant";

export { handler as GET, handler as POST, handler as DELETE, handler as OPTIONS };
`;

const EXPRESS = `
import express from "express";
import { createNodeHandler } from "@assistkit/server/node";

const app = express();
// Other paths fall through to next(); a body already parsed by express.json() is fine.
app.use(createNodeHandler(assistant, { basePath: "/api/assistant", authenticate }));
`;

const HONO = `
import { Hono } from "hono";

const app = new Hono();
app.all("/api/assistant/*", (c) => handler(c.req.raw));
`;

const NODE = `
import { createServer } from "node:http";
import { createNodeHandler } from "@assistkit/server/node";

const assistantHandler = createNodeHandler(assistant, { basePath: "/api/assistant", authenticate });
createServer((req, res) => assistantHandler(req, res)).listen(3000);
`;

const FASTIFY = `
import Fastify from "fastify";
import { toNodeHandler } from "@assistkit/server/node";

const app = Fastify();
const nodeHandler = toNodeHandler(handler);

// An encapsulated plugin that leaves the request body unread.
await app.register(async (scope) => {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
  scope.all("/api/assistant/*", (request, reply) => {
    reply.hijack();
    nodeHandler(request.raw, reply.raw);
  });
});
`;

const WORKERS = `
// Bun, Deno and Cloudflare Workers speak Request and Response natively.
export default {
  fetch: (request: Request) => handler(request),
};
`;

const CORS = `
createAssistantHandler(assistant, {
  // ...
  cors: {
    origin: ["https://app.example.com"],  // or a function (origin) => boolean
    credentials: true,                     // allow cookies; "*" is refused with this
    allowHeaders: ["x-request-id"],        // on top of content-type, authorization, x-assistkit-session
  },
});
`;

const RATE_LIMIT = `
createAssistantHandler(assistant, {
  // ...
  rateLimit: async ({ request, route, principal }) => {
    const key = principal?.userId ?? request.headers.get("x-forwarded-for") ?? "unknown";
    const { allowed, retryAfterMs } = await limiter.check(\`\${route}:\${key}\`);
    return allowed ? true : { retryAfterMs }; // 429 with a Retry-After header
  },
});
`;

export function HttpApi(): ReactNode {
  return (
    <>
      <Learn items={["mount AssistKit in Express, Next.js, Hono, Fastify and more", "call every endpoint and read the answers, live", "set up CORS and rate limits"]} />

      <Callout kind="plain">
        Your server and the chat window in the browser talk over HTTP. <code>createAssistantHandler</code> builds that HTTP API for you: a single function that
        takes a request and returns a response. You plug it into your web framework at a path such as <code>/api/assistant</code>.
      </Callout>

      <H2 id="create">Create the handler</H2>
      <CodeBlock title="lib/assistant.ts" code={CREATE} />
      <p>
        It needs <code>authenticate</code>, <code>anonymous</code>, or both, so it never answers a request without knowing whose it is.{" "}
        <Link to="/guides/identity-and-security/">Identity and security</Link>
      </p>

      <H2 id="mount">Mount it in your framework</H2>
      <Tabs
        label="Framework"
        group="framework"
        items={[
          { id: "express", label: "Express", content: <CodeBlock title="server.ts" code={EXPRESS} /> },
          { id: "next", label: "Next.js", content: <CodeBlock title="app/api/assistant/[...path]/route.ts" code={NEXT} /> },
          { id: "hono", label: "Hono", content: <CodeBlock title="server.ts" code={HONO} /> },
          { id: "node", label: "node:http", content: <CodeBlock title="server.ts" code={NODE} /> },
          { id: "fastify", label: "Fastify", content: <CodeBlock title="server.ts" code={FASTIFY} /> },
          { id: "workers", label: "Bun, Deno, Workers", content: <CodeBlock title="worker.ts" code={WORKERS} /> },
        ]}
      />

      <H2 id="api-explorer">Explore the API</H2>
      <p>
        A real handler runs in this tab, with anonymous sessions turned on and the docs' scripted model. Send requests and read the answers exactly as your
        browser would get them.
      </p>
      <Demo load={loadExplorer} title="API explorer" hint="GET /health, then POST /sessions, then POST /chat. Try GET /conversations before and after getting a session." minHeight={620} wide />

      <H2 id="endpoints">Endpoints</H2>
      <Table
        label="Endpoints"
        head={["Request", "What it does", "Answers"]}
        rows={[
          [<code key="r">GET /health</code>, "Is the assistant ready? For load balancers and uptime checks.", <>200 <code>{'{ status: "ok", ready: true }'}</code>, or 503 while starting or shutting down</>],
          [<code key="r">GET /config</code>, "Public settings: name, chat window look, enabled features.", "200"],
          [<code key="r">POST /sessions</code>, "A signed token for a visitor without an account. Only with anonymous sessions on.", <>201 <code>{"{ token, expiresAt }"}</code></>],
          [<code key="r">POST /chat</code>, <>Send <code>{"{ message, conversationId?, context? }"}</code> and wait for the answer.</>, <>200 <code>{"{ runId, conversationId, status, message, finishReason, usage, pendingApprovals? }"}</code></>],
          [<code key="r">POST /chat/stream</code>, <>The same, streamed. Send <code>Accept: text/event-stream</code>.</>, <>200 with events. <Link to="/guides/streaming/">Streaming</Link></>],
          [<code key="r">GET /conversations</code>, <>The caller's conversations, newest first. <code>?limit=</code> (1 to 100) and <code>?cursor=</code>.</>, <>200 <code>{"{ conversations, nextCursor? }"}</code></>],
          [<code key="r">GET /conversations/:id</code>, <>One conversation with its messages (<code>?limit=</code>, up to 500), pending approvals and attached documents.</>, "200, or 404"],
          [<code key="r">DELETE /conversations/:id</code>, "Delete a conversation.", "204, or 404"],
          [<code key="r">POST /conversations/:id/approvals</code>, <>Answer approvals: <code>{"{ decisions: [{ toolCallId, approved, reason? }] }"}</code>. Streams with the Accept header.</>, "200 with the rest of the answer"],
          [<code key="r">POST /conversations/:id/documents</code>, <>Attach a file. The body is the file itself, sent as <code>application/octet-stream</code>, with its URI-encoded name in <code>x-assistkit-filename</code>. Answers 403 while <Link to="/guides/documents/#switch">uploads</Link> are off.</>, <>201 <code>{"{ id, name, format, bytes, createdAt }"}</code> once it can be searched</>],
          [<code key="r">GET /conversations/:id/documents</code>, "The attached files.", <>200 <code>{"{ documents }"}</code></>],
          [<code key="r">DELETE /conversations/:id/documents/:documentId</code>, "Remove a file.", "204, or 404"],
        ]}
      />
      <H3 id="errors">Errors</H3>
      <p>
        Every error has the same shape: <code>{'{ "error": { "code": "…", "message": "…" } }'}</code>. The code is stable, so your code can check it. The
        message is safe to show: internal details stay in your server's logs.
      </p>
      <Table
        label="Common error answers"
        head={["Status", "Code", "When"]}
        rows={[
          ["400", <code key="c">VALIDATION_ERROR</code>, "The body is not valid JSON or does not match the expected shape."],
          ["401", <code key="c">UNAUTHORIZED</code>, "No principal: not signed in and no valid session token."],
          ["404", <code key="c">NOT_FOUND</code>, "Unknown path, or a conversation that is not the caller's."],
          ["405", <code key="c">NOT_FOUND</code>, <>Wrong method. The <code>Allow</code> header lists the right one.</>],
          ["408", <code key="c">EXECUTION_TIMEOUT</code>, <>An upload took longer than <code>uploads.readTimeoutMs</code> to arrive.</>],
          ["409", <code key="c">CONFLICT</code>, "Answering approvals when nothing is waiting."],
          ["413", <code key="c">PAYLOAD_TOO_LARGE</code>, <>The body is larger than <code>maxBodyBytes</code>, or an upload than <code>uploads.maxFileBytes</code>.</>],
          ["415", <code key="c">VALIDATION_ERROR</code>, <>The body is not sent as <code>application/json</code> (uploads: <code>application/octet-stream</code>).</>],
          ["429", <code key="c">RATE_LIMITED</code>, <>Your rate limit said no. <code>Retry-After</code> says when to try again.</>],
          ["503", <code key="c">OVERLOADED</code>, <>Too many runs at once (<code>limits.maxConcurrentRuns</code>).</>],
          ["503", <code key="c">SHUTTING_DOWN</code>, "The server is stopping. Retry against another instance."],
        ]}
      />
      <p>
        Every response has <code>Cache-Control: no-store</code>. Closing the connection stops the run. <Link to="/guides/errors-and-retries/">Errors and retries</Link>
      </p>

      <H2 id="cors">CORS</H2>
      <p>
        If your page and your API are on the same origin, you need nothing here. If the page is on another domain, list the origins that may call the API:
      </p>
      <CodeBlock code={CORS} />
      <Callout kind="note">
        With cookies across domains, also set <code>credentials: "include"</code> on the client (the <code>credentials</code> prop of{" "}
        <code>AssistantProvider</code>), and make the cookie <code>SameSite=None; Secure</code>.
      </Callout>

      <H2 id="rate-limits">Rate limits</H2>
      <p>
        Every message costs a model call, so limit how often each user can send one. <code>rateLimit</code> runs after authentication on every route except{" "}
        <code>/health</code> and <code>/config</code>. It gets the route name, so you can be stricter on <code>chat</code> than on{" "}
        <code>conversations.list</code>.
      </p>
      <CodeBlock code={RATE_LIMIT} />

      <H2 id="options">Handler options</H2>
      <PropTable
        label="Handler options"
        rows={[
          { name: "authenticate", type: "({ request, route }) => Principal | null", description: "Who is asking. null means not signed in." },
          { name: "anonymous", type: "{ secret, ttlSeconds?, tenantId? }", description: "Signed session tokens for visitors. Secret of 32 characters or more; an array rotates." },
          { name: "basePath", type: "string", defaultValue: '""', description: "The path the handler is mounted at." },
          { name: "cors", type: "{ origin, credentials?, allowHeaders?, maxAgeSeconds? }", description: "Cross-origin access. Off by default." },
          { name: "rateLimit", type: "({ request, route, principal }) => decision", description: "Return false or { retryAfterMs } to answer 429." },
          { name: "maxBodyBytes", type: "number", defaultValue: "262144", description: "Larger bodies get 413. 256 KiB." },
          { name: "heartbeatMs", type: "number", defaultValue: "15000", description: "Keep-alive comment interval on streams." },
          { name: "toolEvents", type: "boolean", defaultValue: "true", description: "Send tool.started and tool.completed (names and status only) to the browser." },
          { name: "exposeApprovalArguments", type: "boolean", defaultValue: "false", description: "Include tool arguments in approval requests." },
          { name: "logger", type: "Logger", defaultValue: "the assistant's", description: "Where request failures are logged." },
        ]}
      />

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/react/", title: "React UI", text: "The chat window that talks to this API." },
          { to: "/guides/production/", title: "Production", text: "Proxies, health checks and shutdown." },
        ]}
      />
    </>
  );
}
