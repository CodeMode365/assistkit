import type { ReactNode } from "react";
import { Checklist, type ChecklistGroup } from "../../components/Checklist";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, Table } from "../../components/content";
import { Tabs } from "../../components/Tabs";
import { Link } from "../../router";

const GROUPS: readonly ChecklistGroup[] = [
  {
    title: "Who is asking",
    items: [
      {
        id: "authenticate",
        title: "Every request is authenticated",
        body: (
          <p>
            Give the handler an <code>authenticate</code> function that reads your session or token. Never take the user id from the request body.
          </p>
        ),
        more: <Link to="/guides/identity-and-security/#authenticate">How to authenticate</Link>,
      },
      {
        id: "anonymous-secret",
        title: "The anonymous session secret is long, random and secret",
        body: (
          <p>
            Only if you allow visitors without an account. Load the secret from an environment variable, 32 characters or more. To change it without logging
            everyone out, pass an array: the first secret signs, all of them verify.
          </p>
        ),
        more: <Link to="/guides/identity-and-security/#anonymous-sessions">Anonymous sessions</Link>,
      },
      {
        id: "tenant",
        title: "Each organisation has its own tenant",
        body: (
          <p>
            If you serve several companies, set <code>tenantId</code> on the principal. Conversations and memories are stored per tenant and per user.
          </p>
        ),
        more: <Link to="/guides/identity-and-security/#scope">Scope</Link>,
      },
    ],
  },
  {
    title: "Data",
    items: [
      {
        id: "store",
        title: "Conversations are stored in a database",
        body: (
          <p>
            The default store keeps everything in memory: it is lost on restart and not shared between servers. Pending approvals live there too. Use a store
            from <code>@assistkit/memory</code>.
          </p>
        ),
        more: <Link to="/guides/memory/#stores">Choose a store</Link>,
      },
      {
        id: "log-content",
        title: "Message text stays out of logs",
        body: (
          <p>
            Leave <code>observability.logContent</code> off (the default). Logs and events then carry ids, names, timings and token counts, not what people
            wrote.
          </p>
        ),
        more: <Link to="/guides/plugins-and-hooks/#logging">Logging</Link>,
      },
      {
        id: "secrets",
        title: "API keys come from the environment",
        body: (
          <p>
            Use <code>{"${OPENAI_API_KEY}"}</code> placeholders or <code>ASSISTKIT_</code> variables. Never put a key in a config file you commit, or in code
            that reaches the browser.
          </p>
        ),
        more: <Link to="/guides/configuration/#placeholders">Placeholders</Link>,
      },
    ],
  },
  {
    title: "Tools",
    items: [
      {
        id: "tool-permissions",
        title: "Every tool that reads private data checks the user",
        body: (
          <p>
            Use <code>requires</code> for fixed permissions and <code>authorize</code> for rules that depend on the data, such as “only your own orders”.
          </p>
        ),
        more: <Link to="/guides/tools/#permissions">Tool permissions</Link>,
      },
      {
        id: "side-effects",
        title: "Tools that change things wait for approval",
        body: (
          <p>
            Mark them <code>sideEffects: true</code>. A person approves each call, or your approval handler decides.
          </p>
        ),
        more: <Link to="/guides/approvals/">Approvals</Link>,
      },
      {
        id: "tool-errors",
        title: "Tool errors tell the model only what it should know",
        body: (
          <p>
            Throw <code>ToolUserError</code> for messages meant for the user. Any other error reaches the model only as “the tool failed”.
          </p>
        ),
        more: <Link to="/guides/tools/#errors">Tool errors</Link>,
      },
    ],
  },
  {
    title: "Cost and abuse",
    items: [
      {
        id: "rate-limit",
        title: "Each user has a rate limit",
        body: (
          <p>
            Every message costs a model call. Pass <code>rateLimit</code> to the handler and keep counters in a shared store such as Redis.
          </p>
        ),
        more: <Link to="/guides/http-api/#rate-limits">Rate limits</Link>,
      },
      {
        id: "budgets",
        title: "Runs have budgets",
        body: (
          <p>
            <code>limits</code> caps steps (8), tool calls (16), tokens and time (2 minutes) per run, and runs at once per server (100). Lower them to fit your
            use.
          </p>
        ),
        more: <Link to="/guides/configuration/#limits">Limits</Link>,
      },
      {
        id: "pricing",
        title: "You can see what it costs",
        body: (
          <p>
            Add <code>observability.pricing</code> for your models. <code>run.completed</code> events then include an estimated cost.
          </p>
        ),
        more: <Link to="/guides/plugins-and-hooks/#events">Events</Link>,
      },
    ],
  },
  {
    title: "Network",
    items: [
      {
        id: "https",
        title: "The site is served over HTTPS",
        body: <p>Session tokens and cookies travel with every request.</p>,
      },
      {
        id: "cors",
        title: "CORS is off, or lists exact origins",
        body: (
          <p>
            Only needed when the widget is on another domain. List each origin; do not use <code>*</code> with credentials.
          </p>
        ),
        more: <Link to="/guides/http-api/#cors">CORS</Link>,
      },
      {
        id: "proxies",
        title: "Streaming works through your proxy",
        body: (
          <p>
            Test a long answer in production. If the text appears all at once at the end, a proxy is buffering it. See <a href="#proxies">below</a>.
          </p>
        ),
      },
    ],
  },
  {
    title: "Running it",
    items: [
      {
        id: "health",
        title: "The load balancer checks /health",
        body: (
          <p>
            <code>GET /health</code> needs no sign-in and answers <code>{'{ "status": "ok", "ready": true }'}</code>.
          </p>
        ),
      },
      {
        id: "shutdown",
        title: "Deploys do not cut answers off",
        body: (
          <p>
            Call <code>assistant.shutdown()</code> on <code>SIGTERM</code>. New requests get 503 <code>SHUTTING_DOWN</code>; running answers get time to
            finish. See <a href="#shutdown">below</a>.
          </p>
        ),
      },
      {
        id: "monitoring",
        title: "Failures reach your monitoring",
        body: (
          <p>
            Listen for <code>run.failed</code>, <code>provider.error</code> and failed <code>tool.completed</code> events, and pass a logger.
          </p>
        ),
        more: <Link to="/guides/plugins-and-hooks/#events">Events</Link>,
      },
    ],
  },
];

const ALL_IDS: readonly string[] = GROUPS.flatMap((group) => group.items.map((item) => item.id));

const SHUTDOWN = `
const server = app.listen(3000);

process.on("SIGTERM", () => {
  server.close();                                         // stop taking new connections
  void assistant.shutdown({ timeoutMs: 10_000 }).finally(() => process.exit(0));
});
`;

const NGINX = `
location /api/assistant/ {
  proxy_pass http://app:3000;
  proxy_http_version 1.1;
  proxy_set_header Connection "";
  proxy_buffering off;       # AssistKit also sends X-Accel-Buffering: no
  proxy_read_timeout 180s;   # longer than limits.maxDurationMs (120 s)
}
`;

const CADDY = `
example.com {
  reverse_proxy /api/assistant/* app:3000 {
    flush_interval -1        # send each chunk at once
  }
}
`;

const MONITOR = `
assistant.on("run.failed", (event) => alerts.notify("assistant run failed", { code: event.code }));
assistant.on("run.completed", (event) => metrics.histogram("assistant.duration_ms", event.durationMs));
`;

export function Production(): ReactNode {
  return (
    <>
      <Learn items={["check your setup before real users arrive", "keep answers streaming through proxies and load balancers", "deploy without cutting answers off"]} />

      <Callout kind="plain">
        Tick each item as you check it. Ticks are saved in your browser, so you can come back later. Each item links to the guide that explains it.
      </Callout>

      <Checklist storageKey="production-checklist" groups={GROUPS} allIds={ALL_IDS} />

      <H2 id="proxies">Streaming through proxies</H2>
      <p>
        Streamed answers are one long HTTP response that arrives in small pieces. Some proxies wait for the whole response before passing it on, so the
        answer appears all at once at the end. AssistKit sends headers that ask proxies not to do this, and a keep-alive comment every 15 seconds so idle
        connections are not closed. Most setups need one more line:
      </p>
      <Tabs
        label="Proxy"
        items={[
          { id: "nginx", label: "nginx", content: <CodeBlock title="nginx.conf" lang="text" code={NGINX} /> },
          { id: "caddy", label: "Caddy", content: <CodeBlock title="Caddyfile" lang="text" code={CADDY} /> },
        ]}
      />
      <Table
        label="Common causes of a stream that arrives all at once"
        head={["Where", "What to check"]}
        rows={[
          ["Reverse proxy", "Response buffering is off for the assistant path."],
          ["Compression middleware", <>It skips <code key="c">text/event-stream</code> responses, or flushes after each write.</>],
          ["Serverless platforms", "The function may stream its response, and its time limit is longer than limits.maxDurationMs."],
          ["Load balancer", "Its idle timeout is longer than the 15 second heartbeat."],
        ]}
      />
      <p>
        Still stuck? Set <code>streaming.enabled</code> to <code>false</code> in the config. The widget then waits for whole answers, which works everywhere.
        See <Link to="/guides/streaming/#turning-off">Turning streaming off</Link>.
      </p>

      <H2 id="shutdown">Deploying without cutting answers off</H2>
      <p>
        When your platform stops a server, it sends <code>SIGTERM</code> and waits a little. <code>shutdown()</code> stops new runs, lets running ones finish
        until <code>timeoutMs</code> (10 seconds by default), then stops the rest and closes your stores.
      </p>
      <CodeBlock code={SHUTDOWN} />
      <H3 id="monitoring">Monitoring</H3>
      <CodeBlock code={MONITOR} />

      <Callout kind="security">
        This checklist covers AssistKit's part. Your app still needs the usual care: patched dependencies, secure cookies, security headers, and a review of
        what each tool can reach.
      </Callout>

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/reference/faq/", title: "FAQ and troubleshooting", text: "Fixes for common problems." },
          { to: "/guides/identity-and-security/", title: "Identity and security", text: "The trust model in detail." },
        ]}
      />
    </>
  );
}
