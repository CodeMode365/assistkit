import { useEffect, useId, useState, type ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout } from "../../components/content";
import { Link } from "../../router";

interface Question {
  readonly id: string;
  readonly q: string;
  /** Extra words that should find this question in the filter. */
  readonly keywords?: string;
  readonly a: ReactNode;
}

interface Topic {
  readonly title: string;
  readonly questions: readonly Question[];
}

const AUTH_HEADERS = `
<AssistantProvider endpoint="/api/assistant" headers={async () => ({ Authorization: \`Bearer \${await getToken()}\` })}>
`;

const TOPICS: readonly Topic[] = [
  {
    title: "Getting started",
    questions: [
      {
        id: "api-key-to-try",
        q: "Do I need an API key to try AssistKit?",
        keywords: "free mock demo",
        a: (
          <p>
            No. Every demo on this site runs with a <Link to="/guides/testing/">mock provider</Link> that answers from a script, and you can do the same in
            your project. You need a key from your model provider when you want real answers.
          </p>
        ),
      },
      {
        id: "without-react",
        q: "Can I use it without React, for example with Vue, Svelte or plain JavaScript?",
        keywords: "angular vanilla framework",
        a: (
          <p>
            Yes. <code>@assistkit/client</code> has the same chat logic as the React widget, without React. See{" "}
            <Link to="/guides/browser-client/#frameworks">Browser client</Link> for Vue, Svelte and plain JavaScript examples.
          </p>
        ),
      },
      {
        id: "which-model",
        q: "Which model should I use?",
        keywords: "openai anthropic gemini ollama choose",
        a: (
          <p>
            Any model that supports tool calling works well. Start with a small, fast model from the provider you already use, and switch later by changing one
            setting. <Link to="/guides/providers/#picker">Providers</Link> shows the settings for each one.
          </p>
        ),
      },
      {
        id: "node-version",
        q: "Which Node.js version do I need?",
        a: <p>Node.js 22 or newer for the server packages. The browser packages work in any current browser.</p>,
      },
      {
        id: "serverless",
        q: "Does it work on serverless and edge platforms?",
        keywords: "vercel lambda workers cloudflare",
        a: (
          <p>
            The handler uses the standard <code>Request</code> and <code>Response</code>, so it runs on platforms that support them. Instances there do not
            share memory, so use a <Link to="/guides/memory/#stores">database store</Link>, and check that the platform allows streamed responses and runs as
            long as <code>limits.maxDurationMs</code>.
          </p>
        ),
      },
    ],
  },
  {
    title: "Privacy and security",
    questions: [
      {
        id: "key-in-browser",
        q: "Can the browser see my API key?",
        keywords: "secret leak",
        a: (
          <p>
            No. The provider is set up on your server. The browser only gets <code>GET /config</code>, which contains the name, UI settings and features, with
            secrets removed.
          </p>
        ),
      },
      {
        id: "data-to-assistkit",
        q: "Is my data sent to AssistKit?",
        keywords: "telemetry tracking privacy",
        a: (
          <p>
            No. AssistKit is a library that runs inside your app. Conversations go to your model provider and to the store you choose, nowhere else.
          </p>
        ),
      },
      {
        id: "other-users-data",
        q: "Can one user see another user's conversations?",
        keywords: "isolation tenant leak",
        a: (
          <p>
            Not through AssistKit: conversations and memories are stored per tenant and user, and the user comes from your <code>authenticate</code> function,
            never from the request body. Your tools are your code, so check access in them too, with <code>requires</code> or <code>authorize</code>. Try it
            in <Link to="/guides/memory/#isolation">Memory</Link>.
          </p>
        ),
      },
      {
        id: "prompt-injection",
        q: "Can a user talk the model into doing something it should not?",
        keywords: "jailbreak prompt injection",
        a: (
          <p>
            They can try, so AssistKit never relies on the model to enforce rules. Permissions, approvals and budgets are checked in code before a tool runs.
            See <Link to="/guides/identity-and-security/#prompt-injection">Prompt injection</Link>.
          </p>
        ),
      },
      {
        id: "markdown-safe",
        q: "Is it safe to show the model's Markdown?",
        keywords: "xss html script",
        a: (
          <p>
            The widget's Markdown renderer does not render raw HTML and leaves <code>javascript:</code> links as plain text. Try it in{" "}
            <Link to="/guides/react/#markdown">React UI</Link>. If you render messages yourself, use text, not HTML.
          </p>
        ),
      },
    ],
  },
  {
    title: "Fixing problems",
    questions: [
      {
        id: "answer-all-at-once",
        q: "The answer appears all at once instead of word by word.",
        keywords: "streaming buffering nginx proxy",
        a: (
          <p>
            Something between the server and the browser is buffering the stream, usually a reverse proxy or compression middleware. See{" "}
            <Link to="/guides/production/#proxies">Streaming through proxies</Link>.
          </p>
        ),
      },
      {
        id: "unauthorized",
        q: "Every request fails with 401 UNAUTHORIZED.",
        keywords: "401 login authenticate",
        a: (
          <>
            <p>
              Your <code>authenticate</code> function returned <code>null</code>. Check that the browser sends your cookie or token. With a token, pass it to the
              provider:
            </p>
            <CodeBlock lang="tsx" code={AUTH_HEADERS} />
            <p>
              For visitors without an account, turn on <Link to="/guides/identity-and-security/#anonymous-sessions">anonymous sessions</Link>.
            </p>
          </>
        ),
      },
      {
        id: "cors-error",
        q: "The browser console shows a CORS error.",
        keywords: "origin cross domain",
        a: (
          <p>
            The page and the API are on different domains. Add the page's exact origin to the handler's <Link to="/guides/http-api/#cors">cors</Link> option.
            If both are on the same domain, check the <code>endpoint</code> path instead.
          </p>
        ),
      },
      {
        id: "configuration-error",
        q: "The assistant fails at startup with CONFIGURATION_ERROR.",
        keywords: "invalid config settings",
        a: (
          <p>
            A setting is invalid, and the message names it. A common one: tools are registered but the provider does not support tool calling. Try your
            settings in the <Link to="/guides/configuration/#builder">config builder</Link>.
          </p>
        ),
      },
      {
        id: "tool-not-available",
        q: "The model says a tool is not available.",
        keywords: "TOOL_DISABLED disabled side effects",
        a: (
          <p>
            The tool is disabled for this run: it has side effects and <code>toolPolicy.allowSideEffects</code> is false, or a policy sets it to{" "}
            <code>disabled</code>. Disabled tools are not offered to the model at all. See <Link to="/guides/tools/#policy">Tool policy</Link>.
          </p>
        ),
      },
      {
        id: "approval-required",
        q: "A tool call fails with APPROVAL_REQUIRED.",
        keywords: "approval pending conversation",
        a: (
          <p>
            The tool needs approval, but nobody can give it: the run has no <code>conversationId</code> to pause in, and there is no approval handler. Send a
            conversation id (the widget always does), or add <code>approvals.handler</code>. See <Link to="/guides/approvals/#rules">Approvals</Link>.
          </p>
        ),
      },
      {
        id: "invalid-arguments",
        q: "The model keeps calling a tool with wrong arguments.",
        keywords: "INVALID_ARGUMENTS schema zod",
        a: (
          <p>
            The model gets the validation error and usually corrects itself in the next step. To help it, describe each field with{" "}
            <code>.describe()</code> and give the tool a clear description. See <Link to="/guides/tools/#good-tools">Writing good tools</Link>.
          </p>
        ),
      },
      {
        id: "rate-limited",
        q: "Requests fail with 429 RATE_LIMITED.",
        keywords: "too many requests",
        a: (
          <p>
            Either your <code>rateLimit</code> function refused the request, or the model provider did. The response says how long to wait. Provider limits are
            retried automatically. See <Link to="/guides/errors-and-retries/#retries">Retries</Link>.
          </p>
        ),
      },
      {
        id: "forgets",
        q: "The assistant forgets earlier messages.",
        keywords: "memory history conversation id",
        a: (
          <p>
            Each message must carry the same <code>conversationId</code>. The widget and the chat store do this for you. On the server, conversations live in
            memory by default and are lost on restart: use a <Link to="/guides/memory/#stores">database store</Link>.
          </p>
        ),
      },
    ],
  },
  {
    title: "Cost and limits",
    questions: [
      {
        id: "limit-cost",
        q: "How do I keep costs under control?",
        keywords: "budget price tokens bill",
        a: (
          <p>
            Three settings: <code>limits</code> caps each run, the handler's <code>rateLimit</code> caps each user, and <code>observability.pricing</code>{" "}
            estimates the cost of each run so you can watch it. See the <Link to="/guides/production/">production checklist</Link>.
          </p>
        ),
      },
      {
        id: "change-settings-live",
        q: "Can I change settings without restarting?",
        keywords: "updateConfig runtime",
        a: (
          <p>
            Yes, with <code>assistant.updateConfig()</code>. Runs that start afterwards use the new settings. Plugins and stores cannot change at runtime. See{" "}
            <Link to="/guides/configuration/#at-runtime">Configuration</Link>.
          </p>
        ),
      },
    ],
  },
];

export function Faq(): ReactNode {
  const [query, setQuery] = useState("");
  const inputId = useId();

  // A link to #question-id opens that question.
  useEffect(() => {
    const openFromHash = () => {
      const target = document.getElementById(decodeURIComponent(window.location.hash.slice(1)));
      if (target instanceof HTMLDetailsElement) target.open = true;
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => {
      window.removeEventListener("hashchange", openFromHash);
    };
  }, []);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (question: Question) => words.every((word) => `${question.q} ${question.keywords ?? ""}`.toLowerCase().includes(word));
  const topics = TOPICS.map((topic) => ({ ...topic, questions: topic.questions.filter(visible) })).filter((topic) => topic.questions.length > 0);

  return (
    <>
      <Callout kind="tip">
        Seeing an error code? Search for it here, or open <Link to="/guides/errors-and-retries/#codes">the list of error codes</Link>.
      </Callout>

      <div className="glossary-tools">
        <label htmlFor={inputId} className="api-search">
          <span className="visually-hidden">Filter questions</span>
          <input
            id={inputId}
            type="search"
            placeholder="Filter, for example “401” or “streaming”"
            value={query}
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
      </div>

      {topics.length === 0 ? (
        <p className="muted">
          No question matches “{query}”. <a href="https://github.com/CodeMode365/assistkit/issues">Ask on GitHub</a>.
        </p>
      ) : (
        topics.map((topic) => (
          <section key={topic.title} className="faq-topic">
            <h2 className="faq-topic-title">{topic.title}</h2>
            {topic.questions.map((question) => (
              <details key={question.id} id={question.id} className="faq-item" open={words.length > 0 ? true : undefined}>
                <summary>{question.q}</summary>
                <div className="faq-answer">{question.a}</div>
              </details>
            ))}
          </section>
        ))
      )}

      <p className="muted faq-more">
        Not here? <a href="https://github.com/CodeMode365/assistkit/issues">Open an issue on GitHub</a>.
      </p>
    </>
  );
}
