import "../shims/buffer";
import { useId, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { createMockProvider } from "@assistkit/core/testing";
import {
  createAssistant,
  createTool,
  ToolUserError,
  type AnyTool,
  type BeforeToolCallHook,
  type ModelRequest,
  type ToolAuthorizationContext,
  type ToolCallRecord,
  type ToolPermission,
} from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";

type Behavior = "works" | "user-error" | "crash" | "slow" | "flaky" | "bad-output";
type PermissionChoice = "default" | ToolPermission;
type Approver = "approve" | "deny" | "none";

interface Settings {
  readonly permission: PermissionChoice;
  readonly sideEffects: boolean;
  readonly idempotent: boolean;
  readonly useRequires: boolean;
  readonly useAuthorize: boolean;
  readonly useHook: boolean;
  readonly useOutput: boolean;
  readonly behavior: Behavior;
  readonly allowSideEffects: boolean;
  readonly approver: Approver;
  readonly holdsRefund: boolean;
  readonly isManager: boolean;
  readonly toolName: string;
  readonly args: string;
}

const INITIAL: Settings = {
  permission: "default",
  sideEffects: true,
  idempotent: false,
  useRequires: true,
  useAuthorize: true,
  useHook: false,
  useOutput: true,
  behavior: "works",
  allowSideEffects: true,
  approver: "approve",
  holdsRefund: true,
  isManager: false,
  toolName: "refund_order",
  args: '{ "orderId": "42", "amount": 20 }',
};

const SCENARIOS: readonly { readonly label: string; readonly patch: Partial<Settings> }[] = [
  { label: "Everything fine", patch: {} },
  { label: "Typo in the tool name", patch: { toolName: "refund_ordr" } },
  { label: "Not valid JSON", patch: { args: '{ "orderId": 42, ' } },
  { label: "Wrong argument type", patch: { args: '{ "orderId": 42, "amount": "lots" }' } },
  { label: "User lacks permission", patch: { holdsRefund: false } },
  { label: "Refund over 50", patch: { args: '{ "orderId": "42", "amount": 75 }' } },
  { label: "Approver says no", patch: { approver: "deny" } },
  { label: "No approver", patch: { approver: "none" } },
  { label: "Side effects off", patch: { allowSideEffects: false } },
  { label: "Tool reports a problem", patch: { behavior: "user-error" } },
  { label: "Tool crashes", patch: { behavior: "crash" } },
  { label: "Too slow", patch: { behavior: "slow" } },
  { label: "Fails once, retried", patch: { behavior: "flaky", idempotent: true, sideEffects: false } },
  { label: "Returns a bad result", patch: { behavior: "bad-output" } },
];

const TIMEOUT_MS = 400;

interface StageDef {
  readonly id: string;
  readonly title: string;
  readonly codes: readonly string[];
}

const STAGES: readonly StageDef[] = [
  { id: "find", title: "Find the tool by name", codes: ["TOOL_NOT_FOUND"] },
  { id: "enabled", title: "Is the tool switched on?", codes: ["TOOL_DISABLED"] },
  { id: "args", title: "Check the arguments against the schema", codes: ["INVALID_ARGUMENTS"] },
  { id: "requires", title: "Does the user hold the required permissions?", codes: [] },
  { id: "authorize", title: "Your authorize() check", codes: [] },
  { id: "hooks", title: "beforeToolCall hooks", codes: ["TOOL_DENIED_BY_POLICY"] },
  { id: "approval", title: "Approval", codes: ["APPROVAL_REQUIRED", "APPROVAL_DENIED"] },
  { id: "execute", title: "Run execute()", codes: ["EXECUTION_TIMEOUT", "TOOL_EXECUTION_ERROR"] },
  { id: "output", title: "Check the result against the output schema", codes: ["INVALID_TOOL_OUTPUT"] },
  { id: "format", title: "Turn the result into text for the model", codes: [] },
];

type StageState = "pass" | "fail" | "skip" | undefined;

interface Outcome {
  readonly record: ToolCallRecord | undefined;
  readonly toldModel: string;
  readonly answer: string;
  readonly offered: readonly string[];
}

function effectivePermission(settings: Settings): ToolPermission {
  if (settings.sideEffects && !settings.allowSideEffects) return "disabled";
  if (settings.permission !== "default") return settings.permission;
  return settings.sideEffects ? "approval" : "auto";
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      },
      { once: true },
    );
  });
}

function buildTool(settings: Settings): AnyTool {
  const behavior = settings.behavior;
  return createTool({
    name: "refund_order",
    description: "Refund part or all of an order",
    parameters: z.object({ orderId: z.string().regex(/^\d+$/), amount: z.number().positive() }),
    ...(settings.useOutput ? { output: z.object({ refundId: z.string(), amount: z.number() }) } : {}),
    ...(settings.permission !== "default" ? { permission: settings.permission } : {}),
    sideEffects: settings.sideEffects,
    idempotent: settings.idempotent,
    timeoutMs: TIMEOUT_MS,
    ...(settings.useRequires ? { requires: ["orders:refund"] } : {}),
    ...(settings.useAuthorize
      ? {
          authorize: ({ principal, arguments: args }: ToolAuthorizationContext) => (principal?.permissions ?? []).includes("manager") || (args as { amount: number }).amount <= 50,
        }
      : {}),
    describeCall: ({ orderId, amount }) => `Refund $${String(amount)} on order ${orderId}`,
    execute: async ({ orderId, amount }, ctx) => {
      if (behavior === "user-error") throw new ToolUserError(`Order ${orderId} was already refunded.`);
      if (behavior === "crash") throw new Error("connect ECONNREFUSED 10.0.0.5:5432 (payments-db)");
      if (behavior === "slow") await wait(5_000, ctx.signal);
      if (behavior === "flaky" && ctx.attempt === 1) throw new Error("connection reset by peer");
      if (behavior === "bad-output") return { refundId: 123, amount } as unknown as { refundId: string; amount: number };
      return { refundId: `rf_${orderId}_${String(ctx.attempt)}`, amount };
    },
  });
}

/** The tool as a developer would write it, for the code panel. */
function sourceFor(settings: Settings): string {
  const lines = [
    "const refundOrder = createTool({",
    '  name: "refund_order",',
    '  description: "Refund part or all of an order",',
    '  parameters: z.object({ orderId: z.string().regex(/^\\d+$/), amount: z.number().positive() }),',
  ];
  if (settings.useOutput) lines.push("  output: z.object({ refundId: z.string(), amount: z.number() }),");
  if (settings.permission !== "default") lines.push(`  permission: "${settings.permission}",`);
  if (settings.sideEffects) lines.push("  sideEffects: true,");
  if (settings.idempotent) lines.push("  idempotent: true, // safe to run twice, so it may be retried");
  lines.push(`  timeoutMs: ${String(TIMEOUT_MS)},`);
  if (settings.useRequires) lines.push('  requires: ["orders:refund"],');
  if (settings.useAuthorize) {
    lines.push("  // Managers may refund any amount; everyone else up to 50.");
    lines.push('  authorize: ({ principal, arguments: args }) => principal?.permissions?.includes("manager") || args.amount <= 50,');
  }
  lines.push("  describeCall: ({ orderId, amount }) => `Refund $${amount} on order ${orderId}`,");
  lines.push("  execute: async ({ orderId, amount }, ctx) => payments.refund(orderId, amount, { signal: ctx.signal }),");
  lines.push("});");
  const config = ["", "createAssistant({", "  // ...", "  tools: [refundOrder],"];
  if (!settings.allowSideEffects) config.push("  toolPolicy: { allowSideEffects: false },");
  if (settings.useHook) config.push('  hooks: { beforeToolCall: (call) => (call.arguments.amount > 80 ? { deny: "Refunds over 80 need a ticket." } : undefined) },');
  if (settings.approver !== "none") config.push(`  approvals: { handler: () => ({ approved: ${String(settings.approver === "approve")} }) },`);
  config.push("});");
  return [...lines, ...config].join("\n");
}

/** Marks each gate from the record the real executor produced. */
function stagesFor(settings: Settings, outcome: Outcome | undefined): StageState[] {
  if (!outcome?.record) return STAGES.map(() => undefined);
  const record = outcome.record;
  const code = record.status === "success" ? undefined : record.error?.code;
  let failed: string | undefined;
  if (code !== undefined) {
    if (code === "TOOL_PERMISSION_DENIED") {
      // Both gates use the same code; the lab knows which one the user could not pass.
      failed = settings.useRequires && !settings.holdsRefund ? "requires" : "authorize";
    } else {
      failed = STAGES.find((stage) => stage.codes.includes(code))?.id ?? "execute";
    }
  }
  const permission = effectivePermission(settings);
  const skipped: Record<string, boolean> = {
    requires: !settings.useRequires,
    authorize: !settings.useAuthorize,
    hooks: !settings.useHook,
    approval: permission !== "approval",
    output: !settings.useOutput,
  };
  let reachedFailure = false;
  return STAGES.map((stage) => {
    if (reachedFailure) return undefined;
    if (stage.id === failed) {
      reachedFailure = true;
      return "fail";
    }
    return skipped[stage.id] === true ? "skip" : "pass";
  });
}

function noteFor(stage: StageDef, state: StageState, settings: Settings, record: ToolCallRecord | undefined): string | undefined {
  if (state === "skip") {
    if (stage.id === "approval") return `Permission is "${effectivePermission(settings)}", so no approval is asked.`;
    return "Not set on this tool.";
  }
  if (state === "fail") return record?.error ? `${record.error.code}: ${record.error.message}` : undefined;
  if (state === "pass" && stage.id === "execute" && record) return `${String(record.attempts)} attempt${record.attempts === 1 ? "" : "s"}, ${String(record.durationMs)} ms`;
  if (state === "pass" && stage.id === "approval") return "The approval handler said yes.";
  return undefined;
}

async function runOnce(settings: Settings): Promise<Outcome> {
  const keepTime = createTool({
    name: "get_time",
    description: "The current time",
    parameters: z.object({}),
    execute: () => new Date().toISOString(),
  });
  let offered: readonly string[] = [];
  const provider = createMockProvider({
    responses: [
      (request: ModelRequest) => {
        offered = (request.tools ?? []).map((tool) => tool.name);
        return { toolCalls: [{ name: settings.toolName, arguments: settings.args, id: "call_1" }] };
      },
      (request: ModelRequest) => {
        const tool = request.messages.findLast((message) => message.role === "tool");
        if (!tool) return { content: "I did not get a result." };
        return { content: tool.isError === true ? `I could not refund it. ${tool.content}` : `Refunded. The tool returned ${tool.content}` };
      },
    ],
  });
  const denyLargeRefunds: BeforeToolCallHook = (call) => {
    const amount = (call.arguments as { amount?: unknown } | undefined)?.amount;
    return typeof amount === "number" && amount > 80 ? { deny: "Refunds over 80 need a ticket." } : undefined;
  };
  const assistant = createAssistant({
    name: "Tool lab",
    provider,
    tools: [buildTool(settings), keepTime],
    toolPolicy: { allowSideEffects: settings.allowSideEffects },
    limits: { toolTimeoutMs: TIMEOUT_MS },
    ...(settings.approver === "none" ? {} : { approvals: { handler: () => ({ approved: settings.approver === "approve" }) } }),
    ...(settings.useHook ? { hooks: { beforeToolCall: denyLargeRefunds } } : {}),
  });
  try {
    await assistant.initialize();
    const permissions = [...(settings.holdsRefund ? ["orders:refund"] : []), ...(settings.isManager ? ["manager"] : [])];
    const result = await assistant.chat({ message: "Please refund order 42.", principal: { userId: "demo-user", permissions } });
    const record = result.toolCalls[0];
    const toldModel = provider.requests[1]?.messages.findLast((message) => message.role === "tool")?.content ?? "";
    return { record, toldModel, answer: result.content, offered };
  } finally {
    await assistant.shutdown({ timeoutMs: 500 });
  }
}

function Toggle({ label, checked, onChange, hint }: { readonly label: string; readonly checked: boolean; readonly onChange: (value: boolean) => void; readonly hint?: string }): ReactNode {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span>
        {label}
        {hint !== undefined && <small> {hint}</small>}
      </span>
    </label>
  );
}

/** Sends one tool call through the real AssistKit tool executor and shows where it stopped. */
export default function ToolLab(): ReactNode {
  const [settings, setSettings] = useState<Settings>(INITIAL);
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const runToken = useRef(0);
  const id = useId();

  const go = (next: Settings): void => {
    runToken.current += 1;
    const token = runToken.current;
    setRunning(true);
    setFailure(undefined);
    runOnce(next).then(
      (result) => {
        if (token !== runToken.current) return;
        setOutcome(result);
        setRunning(false);
      },
      (error: unknown) => {
        if (token !== runToken.current) return;
        setFailure(error instanceof Error ? error.message : String(error));
        setOutcome(undefined);
        setRunning(false);
      },
    );
  };
  const set = (patch: Partial<Settings>): void => {
    setSettings((current) => ({ ...current, ...patch }));
    setOutcome(undefined);
  };

  const states = stagesFor(settings, outcome);
  const record = outcome?.record;
  const permission = effectivePermission(settings);

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
          go(settings);
        }}
      >
        <div className="field">
          <span className="field-label">Try a scenario</span>
          <div className="chips">
            {SCENARIOS.map((scenario) => (
              <button
                key={scenario.label}
                type="button"
                className="chip"
                onClick={() => {
                  const next = { ...INITIAL, ...scenario.patch };
                  setSettings(next);
                  go(next);
                }}
              >
                {scenario.label}
              </button>
            ))}
          </div>
        </div>
        <fieldset className="group">
          <legend>What the model sends</legend>
          <div className="field-row">
            <label className="field" htmlFor={`${id}-name`}>
              <span>Tool name</span>
              <input
                id={`${id}-name`}
                type="text"
                spellCheck={false}
                value={settings.toolName}
                onChange={(event) => {
                  set({ toolName: event.target.value });
                }}
              />
            </label>
          </div>
          <label className="field" htmlFor={`${id}-args`}>
            <span>Arguments (JSON text, exactly as a model would write it)</span>
            <textarea
              id={`${id}-args`}
              rows={2}
              spellCheck={false}
              value={settings.args}
              onChange={(event) => {
                set({ args: event.target.value });
              }}
            />
          </label>
        </fieldset>
        <fieldset className="group">
          <legend>The tool</legend>
          <div className="field-row">
            <label className="field" htmlFor={`${id}-permission`}>
              <span>permission</span>
              <select
                id={`${id}-permission`}
                value={settings.permission}
                onChange={(event) => {
                  set({ permission: event.target.value as PermissionChoice });
                }}
              >
                <option value="default">not set</option>
                <option value="auto">auto</option>
                <option value="approval">approval</option>
                <option value="disabled">disabled</option>
              </select>
            </label>
            <label className="field" htmlFor={`${id}-behavior`}>
              <span>execute() will</span>
              <select
                id={`${id}-behavior`}
                value={settings.behavior}
                onChange={(event) => {
                  set({ behavior: event.target.value as Behavior });
                }}
              >
                <option value="works">work</option>
                <option value="user-error">report a problem (ToolUserError)</option>
                <option value="crash">crash (a database error)</option>
                <option value="slow">take 5 s (timeout is 0.4 s)</option>
                <option value="flaky">fail once, then work</option>
                <option value="bad-output">return a malformed result</option>
              </select>
            </label>
          </div>
          <div className="checks">
            <Toggle label="sideEffects" hint="changes something" checked={settings.sideEffects} onChange={(value) => set({ sideEffects: value })} />
            <Toggle label="idempotent" hint="safe to retry" checked={settings.idempotent} onChange={(value) => set({ idempotent: value })} />
            <Toggle label="requires orders:refund" checked={settings.useRequires} onChange={(value) => set({ useRequires: value })} />
            <Toggle label="authorize()" hint="amount ≤ 50 unless manager" checked={settings.useAuthorize} onChange={(value) => set({ useAuthorize: value })} />
            <Toggle label="output schema" checked={settings.useOutput} onChange={(value) => set({ useOutput: value })} />
          </div>
        </fieldset>
        <fieldset className="group">
          <legend>The user and your policy</legend>
          <div className="checks">
            <Toggle label="User holds orders:refund" checked={settings.holdsRefund} onChange={(value) => set({ holdsRefund: value })} />
            <Toggle label="User is a manager" checked={settings.isManager} onChange={(value) => set({ isManager: value })} />
            <Toggle label="Hook: deny refunds over 80" checked={settings.useHook} onChange={(value) => set({ useHook: value })} />
            <Toggle label="toolPolicy.allowSideEffects" checked={settings.allowSideEffects} onChange={(value) => set({ allowSideEffects: value })} />
          </div>
          <label className="field" htmlFor={`${id}-approver`}>
            <span>Approval handler</span>
            <select
              id={`${id}-approver`}
              value={settings.approver}
              onChange={(event) => {
                set({ approver: event.target.value as Approver });
              }}
            >
              <option value="approve">approves</option>
              <option value="deny">denies</option>
              <option value="none">none configured</option>
            </select>
          </label>
        </fieldset>
        <button type="submit" className="button" disabled={running}>
          {running ? "Running…" : "Let the model call it"}
        </button>
      </form>
      <div className="lab-output">
        <p className="lab-summary">
          Effective permission: <code>{permission}</code>
          {permission === "disabled" && " (not offered to the model; the scripted model calls it anyway to show the safety net)"}
          {outcome !== undefined && (
            <>
              <br />
              Tools offered to the model: {outcome.offered.length === 0 ? "none" : outcome.offered.join(", ")}
            </>
          )}
        </p>
        <ol className="pipeline" aria-label="Tool call pipeline">
          {STAGES.map((stage, index) => {
            const state = states[index];
            const note = noteFor(stage, state, settings, record);
            return (
              <li key={stage.id} data-state={state}>
                <span>{stage.title}</span>
                {note !== undefined && <span className="pipeline-note">{note}</span>}
              </li>
            );
          })}
        </ol>
        <div role="status" aria-live="polite">
          {failure !== undefined && <p className="demo-failed">The lab stopped: {failure}</p>}
          {outcome === undefined && failure === undefined && !running && <p className="muted">Press “Let the model call it”, or pick a scenario.</p>}
          {outcome !== undefined && (
            <div className={record?.status === "success" ? "result result-ok" : "result result-bad"}>
              <p className="result-title">
                {record?.status === "success" ? "The tool ran." : record?.status === "denied" ? "The call was denied. Nothing ran." : "The call failed."}
              </p>
              <p>
                The model was told: <q>{outcome.toldModel}</q>
              </p>
              <p>
                Final answer: <q>{outcome.answer}</q>
              </p>
            </div>
          )}
        </div>
        {record !== undefined && <CodeBlock title="result.toolCalls[0] (ToolCallRecord)" lang="json" code={JSON.stringify(record, null, 2)} />}
        <CodeBlock title="The tool, as you would write it" code={sourceFor(settings)} />
      </div>
    </div>
  );
}
