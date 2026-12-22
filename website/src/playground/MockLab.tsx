import { useState, type ReactNode } from "react";
import { createMockProvider, type MockResponder, type MockTurn } from "@assistkit/core/testing";
import { toSafeError } from "@assistkit/core";
import { createAssistant, type RunResult } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";
import { getOrder, getTime, getWeather } from "./runtime";

type TurnKind = "text" | "tool" | "error";

interface Turn {
  readonly id: number;
  readonly kind: TurnKind;
  readonly text: string;
  readonly tool: string;
  readonly args: string;
}

interface Preset {
  readonly label: string;
  readonly message: string;
  readonly turns: readonly Omit<Turn, "id">[];
}

const TOOL_NAMES = ["get_order", "get_weather", "get_time", "send_email"] as const;

const blank = { text: "", tool: "get_order", args: "{}" };

const PRESETS: readonly Preset[] = [
  { label: "Plain answer", message: "Hi!", turns: [{ ...blank, kind: "text", text: "Hello! How can I help?" }] },
  {
    label: "Tool, then answer",
    message: "Where is order 42?",
    turns: [
      { ...blank, kind: "tool", args: '{ "orderId": "42" }' },
      { ...blank, kind: "text", text: "Order 42 has shipped." },
    ],
  },
  {
    label: "Bad arguments",
    message: "Where is order abc?",
    turns: [
      { ...blank, kind: "tool", args: '{ "orderId": "abc" }' },
      { ...blank, kind: "text", text: "That does not look like an order number." },
    ],
  },
  {
    label: "Unknown tool",
    message: "Email me the receipt",
    turns: [
      { ...blank, kind: "tool", tool: "send_email", args: '{ "to": "me" }' },
      { ...blank, kind: "text", text: "I cannot send email." },
    ],
  },
  { label: "Model fails", message: "Hello?", turns: [{ ...blank, kind: "error", text: "Model is down" }] },
];

interface Outcome {
  readonly result?: RunResult | undefined;
  readonly failure?: { readonly code: string; readonly message: string } | undefined;
  /** What the model was sent, per request: the role of each message. */
  readonly requests: readonly (readonly string[])[];
}

function toMockTurn(turn: Turn): MockTurn {
  if (turn.kind === "text") return { content: turn.text };
  if (turn.kind === "error") return { error: new Error(turn.text) };
  // Raw text, exactly as a model would send it, so invalid JSON is tested too.
  return { toolCalls: [{ name: turn.tool, arguments: turn.args, id: `call_${String(turn.id)}` }] };
}

async function runScript(message: string, turns: readonly Turn[]): Promise<Outcome> {
  // Snapshot each request when it arrives: the run keeps adding to the same message list afterwards.
  const sent: (readonly string[])[] = [];
  const reply = (turn: MockTurn): MockResponder => (request) => {
    sent.push(request.messages.map((entry) => entry.role));
    return turn;
  };
  const provider = createMockProvider({ responses: turns.map((turn) => reply(toMockTurn(turn))), fallback: reply({ content: "(the script ran out of turns)" }) });
  const assistant = createAssistant({ name: "test", provider, tools: [getOrder, getWeather, getTime] });
  const requests = () => [...sent];
  try {
    const result = await assistant.chat({ message });
    return { result, requests: requests() };
  } catch (error: unknown) {
    const safe = toSafeError(error);
    return { failure: { code: safe.code, message: safe.message }, requests: requests() };
  } finally {
    await assistant.shutdown({ timeoutMs: 500 });
  }
}

function quote(text: string): string {
  return JSON.stringify(text);
}

function turnCode(turn: Turn): string {
  if (turn.kind === "text") return `{ content: ${quote(turn.text)} }`;
  if (turn.kind === "error") return `{ error: new Error(${quote(turn.text)}) }`;
  return `{ toolCalls: [{ name: ${quote(turn.tool)}, arguments: ${quote(turn.args)} }] }`;
}

/** A Vitest file that asserts exactly what this run produced. */
function testCode(message: string, turns: readonly Turn[], outcome: Outcome | undefined): string {
  const lines = [
    'import { expect, it } from "vitest";',
    'import { createAssistant } from "@assistkit/server";',
    'import { createMockProvider } from "@assistkit/core/testing";',
    'import { getOrder, getWeather, getTime } from "../src/tools";',
    "",
    `it(${quote(`answers ${message}`)}, async () => {`,
    "  const model = createMockProvider({",
    "    responses: [",
    ...turns.map((turn) => `      ${turnCode(turn)},`),
    "    ],",
    "  });",
    '  const assistant = createAssistant({ name: "test", provider: model, tools: [getOrder, getWeather, getTime] });',
    "",
  ];
  if (outcome?.failure) {
    lines.push(`  await expect(assistant.chat({ message: ${quote(message)} })).rejects.toMatchObject({ code: ${quote(outcome.failure.code)} });`);
  } else {
    lines.push(`  const result = await assistant.chat({ message: ${quote(message)} });`);
    if (outcome?.result) {
      const { result } = outcome;
      lines.push(`  expect(result.status).toBe(${quote(result.status)});`);
      lines.push(`  expect(result.content).toBe(${quote(result.content)});`);
      result.toolCalls.forEach((call, index) => {
        const error = call.error ? `, error: { code: ${quote(call.error.code)} }` : "";
        lines.push(`  expect(result.toolCalls[${String(index)}]).toMatchObject({ toolName: ${quote(call.toolName)}, status: ${quote(call.status)}${error} });`);
      });
    }
    lines.push(`  expect(model.requests).toHaveLength(${String(outcome?.requests.length ?? 0)});`);
  }
  lines.push("});");
  return lines.join("\n");
}

let nextId = 1;
function withIds(turns: readonly Omit<Turn, "id">[]): Turn[] {
  return turns.map((turn) => ({ ...turn, id: nextId++ }));
}

/** Script a mock model turn by turn, run the real assistant, and get the matching test. */
export default function MockLab(): ReactNode {
  const [message, setMessage] = useState(PRESETS[1]?.message ?? "");
  const [turns, setTurns] = useState<Turn[]>(() => withIds(PRESETS[1]?.turns ?? []));
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const [running, setRunning] = useState(false);

  const edit = (id: number, change: Partial<Turn>) => {
    setTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, ...change } : turn)));
    setOutcome(undefined);
  };

  const choose = (preset: Preset) => {
    setMessage(preset.message);
    setTurns(withIds(preset.turns));
    setOutcome(undefined);
  };

  const run = () => {
    setRunning(true);
    runScript(message, turns).then(
      (value) => {
        setOutcome(value);
        setRunning(false);
      },
      (error: unknown) => {
        const safe = toSafeError(error);
        setOutcome({ failure: { code: safe.code, message: safe.message }, requests: [] });
        setRunning(false);
      },
    );
  };

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <div className="chips" role="group" aria-label="Examples">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="chip"
              onClick={() => {
                choose(preset);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <label className="field">
          <span>The user says</span>
          <input
            value={message}
            maxLength={200}
            onChange={(event) => {
              setMessage(event.target.value);
              setOutcome(undefined);
            }}
          />
        </label>
        <ol className="lab-stack mock-turns">
          {turns.map((turn, index) => (
            <li key={turn.id}>
              <fieldset className="group">
                <legend>Model reply {index + 1}</legend>
                <label className="field">
                  <span>Kind</span>
                  <select
                    value={turn.kind}
                    onChange={(event) => {
                      edit(turn.id, { kind: event.target.value as TurnKind });
                    }}
                  >
                    <option value="text">Answer with text</option>
                    <option value="tool">Call a tool</option>
                    <option value="error">Fail with an error</option>
                  </select>
                </label>
                {turn.kind === "tool" ? (
                  <>
                    <label className="field">
                      <span>Tool</span>
                      <select
                        value={turn.tool}
                        onChange={(event) => {
                          edit(turn.id, { tool: event.target.value });
                        }}
                      >
                        {TOOL_NAMES.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Arguments (JSON, as the model sends them)</span>
                      <input
                        className="mono"
                        value={turn.args}
                        maxLength={300}
                        onChange={(event) => {
                          edit(turn.id, { args: event.target.value });
                        }}
                      />
                    </label>
                  </>
                ) : (
                  <label className="field">
                    <span>{turn.kind === "text" ? "Text" : "Error message"}</span>
                    <input
                      value={turn.text}
                      maxLength={300}
                      onChange={(event) => {
                        edit(turn.id, { text: event.target.value });
                      }}
                    />
                  </label>
                )}
                <button
                  type="button"
                  className="button button-quiet button-small"
                  disabled={turns.length === 1}
                  onClick={() => {
                    setTurns((current) => current.filter((entry) => entry.id !== turn.id));
                    setOutcome(undefined);
                  }}
                >
                  Remove
                </button>
              </fieldset>
            </li>
          ))}
        </ol>
        <div className="lab-buttons">
          <button
            type="button"
            className="button button-quiet"
            disabled={turns.length >= 5}
            onClick={() => {
              setTurns((current) => [...current, ...withIds([{ ...blank, kind: "text", text: "Done." }])]);
              setOutcome(undefined);
            }}
          >
            Add a reply
          </button>
          <button type="submit" className="button" disabled={running}>
            {running ? "Running…" : "Run the test"}
          </button>
        </div>
      </form>
      <div className="lab-output" aria-live="polite">
        {outcome === undefined ? (
          <p className="muted">Press “Run the test”. The real assistant runs against your script; no model, no network.</p>
        ) : (
          <div className="lab-stack">
            {outcome.failure ? (
              <p className="field-warning">
                <code>assistant.chat()</code> rejected with <code>{outcome.failure.code}</code>: {outcome.failure.message}
              </p>
            ) : outcome.result ? (
              <table className="mini-table">
                <tbody>
                  <tr>
                    <th scope="row">status</th>
                    <td>
                      <code>{outcome.result.status}</code>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">content</th>
                    <td>{outcome.result.content || <span className="muted">(empty)</span>}</td>
                  </tr>
                  <tr>
                    <th scope="row">toolCalls</th>
                    <td>
                      {outcome.result.toolCalls.length === 0
                        ? "none"
                        : outcome.result.toolCalls.map((call) => (
                            <span key={call.toolCallId} className="mock-call">
                              <code>{call.toolName}</code> {call.status}
                              {call.error ? (
                                <>
                                  {" "}
                                  <code>{call.error.code}</code>
                                </>
                              ) : null}
                            </span>
                          ))}
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">steps</th>
                    <td>{outcome.result.steps}</td>
                  </tr>
                </tbody>
              </table>
            ) : null}
            <div>
              <p className="lab-summary">What the model was sent ({outcome.requests.length} {outcome.requests.length === 1 ? "request" : "requests"}):</p>
              <ol className="mini-list">
                {outcome.requests.map((roles, index) => (
                  <li key={index}>{roles.join(", ")}</li>
                ))}
              </ol>
            </div>
            <CodeBlock title="assistant.test.ts" code={testCode(message, turns, outcome)} />
          </div>
        )}
      </div>
    </div>
  );
}
