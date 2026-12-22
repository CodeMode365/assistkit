import type { ReactNode } from "react";
import { CodeBlock } from "../../components/CodeBlock";
import { Callout, H2, H3, Learn, NextSteps, Table } from "../../components/content";
import { Demo } from "../../components/Demo";
import { Link } from "../../router";

const loadErrors = () => import("../../playground/ErrorsLab");
const loadRetry = () => import("../../playground/RetryLab");

const CATCH = `
import { isAssistantError } from "@assistkit/server";

try {
  const result = await assistant.chat({ message, principal });
} catch (error) {
  if (isAssistantError(error) && error.code === "RATE_LIMITED") {
    return reply.status(429).send({ message: "Busy, try again in a minute." });
  }
  throw error;
}
`;

const THROW = `
import { ForbiddenError, ToolUserError } from "@assistkit/server";

// In a tool: the model reads the message and can explain it to the user.
throw new ToolUserError("Order 42 has already shipped, so it cannot be cancelled.");

// In a hook or your own route: the browser gets 403 with this message.
throw new ForbiddenError("Your plan does not include the assistant.");
`;

const WITH_RETRY = `
import { withRetry, NetworkError } from "@assistkit/core";

const rates = await withRetry(
  async (attempt) => {
    const response = await fetch(RATES_URL);
    if (!response.ok) throw new NetworkError(\`Rates API answered \${response.status}\`);
    return response.json();
  },
  { policy: { maxAttempts: 4 }, onRetry: ({ attempt, delayMs }) => log.warn({ attempt, delayMs }, "retrying") },
);
`;

const CLIENT = `
const { error, retry, clearError } = useChat();

if (error) {
  return (
    <p role="alert">
      {error.message}
      {error.retryable && <button onClick={retry}>Try again</button>}
    </p>
  );
}
`;

export function ErrorsRetries(): ReactNode {
  return (
    <>
      <Learn items={["see what each kind of error shows to users, the model and your logs", "throw errors with messages users can read", "retry failed calls without making things worse"]} />

      <Callout kind="plain">
        Things go wrong: a model provider is busy, a database is down, a user asks for an order that does not exist. AssistKit sorts every error into a kind with
        a stable code, shows users a message that is safe to read, and keeps the technical details in your logs.
      </Callout>

      <H2 id="what-users-see">What users see</H2>
      <p>
        Each AssistKit error has a <code>code</code>, an HTTP <code>status</code>, a <code>retryable</code> flag and an <code>expose</code> flag. Only exposed
        messages reach the browser. Everything else is replaced with a general message, so a database password in an error message never ends up in a chat.
      </p>
      <Demo load={loadErrors} title="Where does an error message go?" hint="Compare new Error() with ToolUserError and ValidationError." minHeight={560} wide />

      <H2 id="codes">Error codes</H2>
      <Table
        label="Error codes"
        head={["Code", "Status", "Means", "Retry?"]}
        rows={[
          [<code key="c">VALIDATION_ERROR</code>, "400", "The input is wrong: request body, client context, ids.", "no"],
          [<code key="c">UNAUTHORIZED</code>, "401", "Nobody is signed in.", "no"],
          [<code key="c">FORBIDDEN</code>, "403", "Signed in, but not allowed.", "no"],
          [<code key="c">NOT_FOUND</code>, "404", "No such thing for this user.", "no"],
          [<code key="c">CONFLICT</code>, "409", "The state does not allow this, such as answering an approval twice.", "no"],
          [<code key="c">PAYLOAD_TOO_LARGE</code>, "413", "The request or message is too large.", "no"],
          [<code key="c">CONTEXT_LIMIT</code>, "413", "The conversation is too long for the model.", "no: start a new one"],
          [<code key="c">RATE_LIMITED</code>, "429", "The provider or your rate limit said slow down.", "yes, after a pause"],
          [<code key="c">BUDGET_EXCEEDED</code>, "429", "A run limit was reached.", "no"],
          [<code key="c">PROVIDER_ERROR</code>, "502", "The model provider failed.", "depends on the cause"],
          [<code key="c">PROVIDER_AUTH_ERROR</code>, "502", "Your API key was rejected. Check your configuration.", "no"],
          [<code key="c">NETWORK_ERROR</code>, "502", "The provider could not be reached.", "yes"],
          [<code key="c">OVERLOADED</code>, "503", "Too many runs at once.", "yes"],
          [<code key="c">SHUTTING_DOWN</code>, "503", "The server is restarting.", "yes"],
          [<code key="c">EXECUTION_TIMEOUT</code>, "504", "A run or tool took too long.", "no"],
          [<code key="c">TOOL_EXECUTION_ERROR</code>, "500", "A tool failed. Usually handled inside the run.", "no"],
          [<code key="c">MEMORY_STORAGE_ERROR</code>, "500", "The conversation store failed.", "no"],
          [<code key="c">CONFIGURATION_ERROR</code>, "500", "The assistant is set up wrong. Shown at startup.", "no"],
          [<code key="c">INTERNAL_ERROR</code>, "500", "Anything else, such as a bug.", "no"],
        ]}
      />
      <H3 id="catching">Catching errors in your code</H3>
      <CodeBlock code={CATCH} />
      <p>
        Use <code>isAssistantError()</code> instead of <code>instanceof</code>: it works even when two copies of the package are loaded.
      </p>
      <H3 id="throwing">Throwing errors users can read</H3>
      <CodeBlock code={THROW} />
      <Callout kind="tip">
        Inside a tool, an error does not end the run. The model is told what happened and answers the user, so <code>ToolUserError</code> is the friendliest
        way to say “that did not work, because…”. <Link to="/guides/tools/#errors">Tool errors</Link>
      </Callout>

      <H2 id="retries">Retries</H2>
      <p>
        AssistKit retries for you where it is safe: provider adapters retry rate limits, timeouts, network errors and 5xx answers, and tools marked{" "}
        <code>idempotent</code> are retried when they fail. Each retry waits longer than the one before, with a random part so many clients do not retry at the
        same moment.
      </p>
      <Demo load={loadRetry} title="Backoff, step by step" hint="Set the operation to fail 5 times with 4 attempts to see it give up." minHeight={560} wide />
      <Table
        label="Default retry policies"
        head={["Where", "Attempts", "Waits"]}
        rows={[
          ["Provider requests", "3", "500 ms, doubling, at most 10 s, with jitter. A Retry-After header sets the wait."],
          [<>Idempotent tools</>, "3", "200 ms, doubling, at most 2 s, with jitter."],
          ["Other tools", "1", "No retries: running a payment twice is worse than failing once."],
          ["The run itself", "1", "Not retried automatically. The chat window offers a Try again button."],
        ]}
      />
      <H3 id="with-retry">Retrying your own calls</H3>
      <CodeBlock code={WITH_RETRY} />
      <p>
        <code>withRetry</code> retries errors marked <code>retryable</code> by default. Pass <code>shouldRetry</code> to decide yourself, and a{" "}
        <code>signal</code> to stop waiting when the run is cancelled.
      </p>

      <H2 id="in-the-browser">In the browser</H2>
      <p>
        The chat window shows the error message and a Try again button. With your own UI, <code>useChat()</code> gives you the same:
      </p>
      <CodeBlock title="ChatError.tsx" lang="tsx" code={CLIENT} />

      <H2 id="next">Next</H2>
      <NextSteps
        links={[
          { to: "/guides/react/", title: "React UI", text: "The chat window and its hooks." },
          { to: "/guides/production/", title: "Production", text: "Logging, limits and monitoring." },
        ]}
      />
    </>
  );
}
