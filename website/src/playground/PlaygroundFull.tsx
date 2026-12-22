import { useState, type ReactNode } from "react";
import { RateLimitError } from "@assistkit/core";
import type { ApprovalHandler, AssistantConfig } from "@assistkit/server";
import { LiveChat } from "./LiveChat";
import type { DemoServerOptions } from "./runtime";

type Speed = "fast" | "normal" | "slow";
type ApprovalMode = "ask" | "approve" | "deny";

interface Settings {
  readonly speed: Speed;
  readonly streaming: boolean;
  readonly toolEvents: boolean;
  readonly approvals: ApprovalMode;
  readonly sideEffects: boolean;
  readonly oneStep: boolean;
}

const DELAY: Record<Speed, number> = { fast: 6, normal: 24, slow: 70 };

const approveAll: ApprovalHandler = () => ({ approved: true });
const denyAll: ApprovalHandler = () => ({ approved: false, reason: "a rule in the server code said no" });

function optionsFor(settings: Settings): Omit<DemoServerOptions, "onWire"> {
  const config: Partial<AssistantConfig> = {
    streaming: { enabled: settings.streaming },
    toolPolicy: { allowSideEffects: settings.sideEffects },
    ...(settings.approvals === "ask" ? {} : { approvals: { handler: settings.approvals === "approve" ? approveAll : denyAll } }),
    ...(settings.oneStep ? { limits: { maxSteps: 1 } } : {}),
  };
  return { config, handler: { toolEvents: settings.toolEvents }, chunkDelayMs: DELAY[settings.speed] };
}

/** The playground page: every server setting that changes what the browser sees, in one place. */
export default function PlaygroundFull(): ReactNode {
  const [settings, setSettings] = useState<Settings>({ speed: "normal", streaming: true, toolEvents: true, approvals: "ask", sideEffects: true, oneStep: false });
  const [failNext, setFailNext] = useState(false);
  const update = (patch: Partial<Settings>): void => {
    setSettings((current) => ({ ...current, ...patch }));
  };

  return (
    <div>
      <div className="playground-settings">
        <label className="field">
          <span>Answer speed</span>
          <select
            value={settings.speed}
            onChange={(event) => {
              update({ speed: event.target.value as Speed });
            }}
          >
            <option value="fast">Fast</option>
            <option value="normal">Normal</option>
            <option value="slow">Slow (easier to watch)</option>
          </select>
        </label>
        <label className="field">
          <span>Approvals</span>
          <select
            value={settings.approvals}
            onChange={(event) => {
              update({ approvals: event.target.value as ApprovalMode });
            }}
          >
            <option value="ask">Ask the person in the chat</option>
            <option value="approve">Approve in server code</option>
            <option value="deny">Deny in server code</option>
          </select>
        </label>
        <fieldset className="group">
          <legend>Server settings</legend>
          <div className="checks">
            <label className="check">
              <input
                type="checkbox"
                checked={settings.streaming}
                onChange={(event) => {
                  update({ streaming: event.target.checked });
                }}
              />
              Stream answers
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.toolEvents}
                onChange={(event) => {
                  update({ toolEvents: event.target.checked });
                }}
              />
              Send tool events
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.sideEffects}
                onChange={(event) => {
                  update({ sideEffects: event.target.checked });
                }}
              />
              Allow tools with side effects
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={settings.oneStep}
                onChange={(event) => {
                  update({ oneStep: event.target.checked });
                }}
              />
              Limit runs to one step
            </label>
          </div>
        </fieldset>
      </div>
      <p className="playground-note" aria-live="polite">
        {describe(settings)} Changing a setting restarts the server, so the conversation starts over.
      </p>
      <LiveChat
        options={optionsFor(settings)}
        restartKey={JSON.stringify(settings)}
        height={520}
        actions={(server) => (
          <button
            type="button"
            className="button button-quiet button-small"
            aria-pressed={failNext}
            onClick={() => {
              server.provider.enqueue({ error: new RateLimitError("The mock provider is rate limited.", { provider: "mock", retryAfterMs: 2_000 }) });
              setFailNext(true);
              setTimeout(() => {
                setFailNext(false);
              }, 2_500);
            }}
          >
            {failNext ? "The next answer will fail" : "Make the next answer fail"}
          </button>
        )}
      />
    </div>
  );
}

function describe(settings: Settings): string {
  const parts: string[] = [];
  if (!settings.streaming) parts.push("Answers arrive whole, through POST /chat instead of /chat/stream.");
  if (!settings.toolEvents) parts.push("The browser is not told which tools run.");
  if (settings.approvals === "approve") parts.push("Cancelling an order runs without asking you.");
  if (settings.approvals === "deny") parts.push("Cancelling an order is always refused.");
  if (!settings.sideEffects) parts.push("cancel_order is switched off, so the model cannot use it.");
  if (settings.oneStep) parts.push("With one step, the model must answer at once and cannot use tools.");
  return parts.length === 0 ? "Default settings." : parts.join(" ");
}
