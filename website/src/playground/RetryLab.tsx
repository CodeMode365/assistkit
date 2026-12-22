import { useId, useRef, useState, type ReactNode } from "react";
import { computeBackoff, NetworkError, RateLimitError, withRetry, type RetryPolicy } from "@assistkit/core";

type Failure = "network" | "ratelimit";

interface Entry {
  readonly at: number;
  readonly text: string;
  readonly kind: "fail" | "wait" | "ok" | "give-up";
}

function NumberField({ label, value, onChange, min, max, step = 1 }: { readonly label: string; readonly value: number; readonly onChange: (value: number) => void; readonly min: number; readonly max: number; readonly step?: number }): ReactNode {
  const id = useId();
  return (
    <label className="field" htmlFor={id}>
      <span>
        {label}: <strong>{value}</strong>
      </span>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      />
    </label>
  );
}

/** Runs the real withRetry from @assistkit/core against an operation that fails on purpose. */
export default function RetryLab(): ReactNode {
  const [policy, setPolicy] = useState<RetryPolicy>({ maxAttempts: 4, initialDelayMs: 300, maxDelayMs: 2_000, backoffMultiplier: 2, jitter: true });
  const [failures, setFailures] = useState(2);
  const [failure, setFailure] = useState<Failure>("network");
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [running, setRunning] = useState(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const set = (patch: Partial<RetryPolicy>): void => {
    setPolicy((current) => ({ ...current, ...patch }));
  };

  const run = (): void => {
    const abort = new AbortController();
    controller.current = abort;
    const started = performance.now();
    const at = (): number => Math.round(performance.now() - started);
    const log = (entry: Omit<Entry, "at">): void => {
      setEntries((current) => [...current, { at: at(), ...entry }]);
    };
    setEntries([]);
    setRunning(true);
    withRetry(
      (attempt) => {
        if (attempt <= failures) {
          const error =
            failure === "network" ? new NetworkError("connection reset") : new RateLimitError("429 Too Many Requests", { provider: "demo", retryAfterMs: 800 });
          log({ kind: "fail", text: `Attempt ${String(attempt)} failed: ${error.code}` });
          return Promise.reject(error);
        }
        log({ kind: "ok", text: `Attempt ${String(attempt)} succeeded` });
        return Promise.resolve("done");
      },
      {
        policy,
        signal: abort.signal,
        onRetry: ({ delayMs, error }) => {
          const reason = error instanceof RateLimitError ? "the Retry-After header" : policy.jitter ? "a random part of the backoff" : "the backoff";
          log({ kind: "wait", text: `Waiting ${String(delayMs)} ms (from ${reason})` });
        },
      },
    )
      .catch((error: unknown) => {
        log({ kind: "give-up", text: `Gave up: ${error instanceof Error ? error.message : String(error)}` });
      })
      .finally(() => {
        setRunning(false);
      });
  };

  const caps = Array.from({ length: Math.max(0, policy.maxAttempts - 1) }, (_, index) => computeBackoff(index + 1, { ...policy, jitter: false }));
  const longest = Math.max(1, ...caps);

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <NumberField label="maxAttempts" value={policy.maxAttempts} min={1} max={6} onChange={(value) => { set({ maxAttempts: value }); }} />
        <NumberField label="initialDelayMs" value={policy.initialDelayMs} min={100} max={1000} step={50} onChange={(value) => { set({ initialDelayMs: value }); }} />
        <NumberField label="backoffMultiplier" value={policy.backoffMultiplier} min={1} max={4} step={0.5} onChange={(value) => { set({ backoffMultiplier: value }); }} />
        <NumberField label="maxDelayMs" value={policy.maxDelayMs} min={200} max={4000} step={100} onChange={(value) => { set({ maxDelayMs: value }); }} />
        <label className="check">
          <input
            type="checkbox"
            checked={policy.jitter}
            onChange={(event) => {
              set({ jitter: event.target.checked });
            }}
          />
          jitter (wait a random time up to the backoff)
        </label>
        <fieldset className="group">
          <legend>The operation</legend>
          <NumberField label="Fails this many times first" value={failures} min={0} max={6} onChange={setFailures} />
          <div className="chips" role="group" aria-label="Kind of failure">
            <button type="button" className="chip" aria-pressed={failure === "network"} onClick={() => { setFailure("network"); }}>
              Network error
            </button>
            <button type="button" className="chip" aria-pressed={failure === "ratelimit"} onClick={() => { setFailure("ratelimit"); }}>
              Rate limit, Retry-After 0.8 s
            </button>
          </div>
        </fieldset>
        <div className="lab-buttons">
          <button type="submit" className="button" disabled={running}>
            {running ? "Running…" : "Run withRetry()"}
          </button>
          <button type="button" className="button button-quiet" disabled={!running} onClick={() => controller.current?.abort()}>
            Abort
          </button>
        </div>
      </form>
      <div className="lab-output">
        <div>
          <p className="lab-summary">Longest wait before each retry (without jitter):</p>
          {caps.length === 0 ? (
            <p className="muted">maxAttempts 1 means no retries.</p>
          ) : (
            <ol className="timeline">
              {caps.map((cap, index) => (
                <li key={index}>
                  <span className="timeline-time">retry {index + 1}</span>
                  <span>
                    {cap} ms
                    <span className="bar-track" aria-hidden="true">
                      <span className="bar-fill" style={{ width: `${String((cap / longest) * 100)}%` }} />
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div role="log" aria-live="polite">
          <p className="lab-summary">What happened:</p>
          {entries.length === 0 ? (
            <p className="muted">Press “Run withRetry()”.</p>
          ) : (
            <ol className="timeline">
              {entries.map((entry, index) => (
                <li key={index} data-kind={entry.kind}>
                  <span className="timeline-time">{entry.at} ms</span>
                  <span>{entry.text}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  );
}
