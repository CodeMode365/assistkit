import { useId, useState, type ReactNode } from "react";
import {
  AssistantError,
  AuthenticationError,
  ContextLimitError,
  ExecutionTimeoutError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  OverloadedError,
  ProviderAuthenticationError,
  ProviderError,
  RateLimitError,
  toSafeError,
  ToolUserError,
  ValidationError,
} from "@assistkit/core";
import { CodeBlock } from "../components/CodeBlock";

interface Choice {
  readonly id: string;
  readonly label: string;
  readonly code: string;
  readonly make: (message: string) => unknown;
}

const CHOICES: readonly Choice[] = [
  { id: "plain", label: "new Error()", code: "throw new Error(message)", make: (message) => new Error(message) },
  { id: "tooluser", label: "ToolUserError", code: "throw new ToolUserError(message)", make: (message) => new ToolUserError(message) },
  { id: "validation", label: "ValidationError", code: "throw new ValidationError(message)", make: (message) => new ValidationError(message) },
  { id: "notfound", label: "NotFoundError", code: "throw new NotFoundError(message)", make: (message) => new NotFoundError(message) },
  { id: "forbidden", label: "ForbiddenError", code: "throw new ForbiddenError(message)", make: (message) => new ForbiddenError(message) },
  { id: "auth", label: "AuthenticationError", code: "throw new AuthenticationError(message)", make: (message) => new AuthenticationError(message) },
  {
    id: "ratelimit",
    label: "RateLimitError",
    code: 'throw new RateLimitError(message, { provider: "openai", retryAfterMs: 2000 })',
    make: (message) => new RateLimitError(message, { provider: "openai", retryAfterMs: 2000 }),
  },
  {
    id: "provider",
    label: "ProviderError",
    code: 'throw new ProviderError(message, { provider: "openai", statusCode: 500 })',
    make: (message) => new ProviderError(message, { provider: "openai", statusCode: 500 }),
  },
  {
    id: "providerauth",
    label: "ProviderAuthenticationError",
    code: 'throw new ProviderAuthenticationError(message, { provider: "openai" })',
    make: (message) => new ProviderAuthenticationError(message, { provider: "openai" }),
  },
  { id: "context", label: "ContextLimitError", code: 'throw new ContextLimitError(message, { provider: "openai" })', make: (message) => new ContextLimitError(message, { provider: "openai" }) },
  { id: "timeout", label: "ExecutionTimeoutError", code: "throw new ExecutionTimeoutError(message, { timeoutMs: 30000 })", make: (message) => new ExecutionTimeoutError(message, { timeoutMs: 30_000 }) },
  { id: "network", label: "NetworkError", code: "throw new NetworkError(message)", make: (message) => new NetworkError(message) },
  { id: "overloaded", label: "OverloadedError", code: "throw new OverloadedError(message)", make: (message) => new OverloadedError(message) },
  {
    id: "custom",
    label: "AssistantError, exposed",
    code: 'throw new AssistantError(message, { code: "CONFLICT", status: 409, expose: true })',
    make: (message) => new AssistantError(message, { code: "CONFLICT", status: 409, expose: true }),
  },
];

const FIRST = CHOICES[0] as Choice;

/** Shows how AssistKit classifies a thrown error and what each audience gets to see. */
export default function ErrorsLab(): ReactNode {
  const [choice, setChoice] = useState<Choice>(FIRST);
  const [message, setMessage] = useState("connect ECONNREFUSED 10.0.0.5:5432 (orders-db, user=admin)");
  const id = useId();
  const error = choice.make(message);
  const safe = toSafeError(error);
  const known = error instanceof AssistantError ? error : undefined;
  const status = safe.status === 499 ? 400 : safe.status;
  const httpBody = JSON.stringify({ error: { code: safe.code, message: safe.message } }, null, 2);

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="field">
          <span className="field-label">Your code throws</span>
          <div className="chips">
            {CHOICES.map((item) => (
              <button
                key={item.id}
                type="button"
                className="chip"
                aria-pressed={item.id === choice.id}
                onClick={() => {
                  setChoice(item);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <label className="field" htmlFor={`${id}-message`}>
          <span>With the message</span>
          <textarea
            id={`${id}-message`}
            rows={2}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
            }}
          />
        </label>
        <CodeBlock code={choice.code} />
      </form>
      <div className="lab-output">
        <table className="mini-table">
          <tbody>
            <tr>
              <th scope="row">code</th>
              <td>
                <code>{known?.code ?? "(none: not an AssistKit error)"}</code>
              </td>
            </tr>
            <tr>
              <th scope="row">status</th>
              <td>
                <code>{known ? String(known.status) : "500"}</code>
              </td>
            </tr>
            <tr>
              <th scope="row">retryable</th>
              <td>
                <code>{String(known?.retryable ?? false)}</code>
              </td>
            </tr>
            <tr>
              <th scope="row">expose</th>
              <td>
                <code>{String(known?.expose ?? false)}</code> {known?.expose === true ? "the message is safe to show" : "the message stays on the server"}
              </td>
            </tr>
          </tbody>
        </table>
        <div className={known?.expose === true ? "result result-ok" : "result result-wait"} role="status" aria-live="polite">
          <p className="result-title">The browser sees: HTTP {status}</p>
          <p>{safe.message}</p>
        </div>
        <CodeBlock title="Response body (toSafeError)" lang="json" code={httpBody} />
        <p className="lab-summary">
          Your logs get the full error, with the original message and stack. {safe.retryable ? "The client marks it as worth retrying." : ""}
        </p>
      </div>
    </div>
  );
}
