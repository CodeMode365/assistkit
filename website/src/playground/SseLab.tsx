import { useId, useState, type ReactNode } from "react";
import { encodeSSE, SSEParser, type SSEMessage } from "@assistkit/core";

const SAMPLES: readonly { readonly label: string; readonly event: string; readonly data: string }[] = [
  { label: "A piece of text", event: "text.delta", data: '{"type":"text.delta","delta":"Hello"}' },
  { label: "A tool finished", event: "tool.completed", data: '{"type":"tool.completed","toolCallId":"call_1","toolName":"get_time","status":"success","durationMs":3}' },
  { label: "Text with a line break", event: "text.delta", data: "first line\nsecond line" },
];

/** Encodes one event with encodeSSE, then cuts it into chunks and feeds them to SSEParser. */
export default function SseLab(): ReactNode {
  const [event, setEvent] = useState(SAMPLES[0]?.event ?? "");
  const [data, setData] = useState(SAMPLES[0]?.data ?? "");
  const [chunkSize, setChunkSize] = useState(7);
  const id = useId();

  const encoded = encodeSSE({ event, data });
  const chunks: string[] = [];
  for (let index = 0; index < encoded.length; index += chunkSize) chunks.push(encoded.slice(index, index + chunkSize));
  const parser = new SSEParser();
  const steps = chunks.map((chunk) => ({ chunk, messages: parser.push(chunk) }));
  const parsed: SSEMessage[] = steps.flatMap((step) => step.messages);

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(submit) => {
          submit.preventDefault();
        }}
      >
        <div className="field">
          <span className="field-label">Examples</span>
          <div className="chips">
            {SAMPLES.map((sample) => (
              <button
                key={sample.label}
                type="button"
                className="chip"
                onClick={() => {
                  setEvent(sample.event);
                  setData(sample.data);
                }}
              >
                {sample.label}
              </button>
            ))}
          </div>
        </div>
        <label className="field" htmlFor={`${id}-event`}>
          <span>Event name</span>
          <input
            id={`${id}-event`}
            type="text"
            spellCheck={false}
            value={event}
            onChange={(change) => {
              setEvent(change.target.value);
            }}
          />
        </label>
        <label className="field" htmlFor={`${id}-data`}>
          <span>Data</span>
          <textarea
            id={`${id}-data`}
            rows={3}
            spellCheck={false}
            value={data}
            onChange={(change) => {
              setData(change.target.value);
            }}
          />
        </label>
        <label className="field" htmlFor={`${id}-size`}>
          <span>Network chunk size: {chunkSize} characters</span>
          <input
            id={`${id}-size`}
            type="range"
            min={1}
            max={40}
            value={chunkSize}
            onChange={(change) => {
              setChunkSize(Number(change.target.value));
            }}
          />
          <small>The network may cut a stream anywhere. The parser waits for the blank line that ends an event.</small>
        </label>
      </form>
      <div className="lab-output">
        <div>
          <p className="lab-summary">encodeSSE() writes:</p>
          <pre className="sse-raw">{encoded}</pre>
        </div>
        <div>
          <p className="lab-summary">It arrives in {chunks.length} chunks. SSEParser.push() returns an event only when one is complete:</p>
          <ol className="sse-chunks">
            {steps.map((step, index) => (
              <li key={index} data-complete={step.messages.length > 0 ? "true" : undefined}>
                <code>{JSON.stringify(step.chunk)}</code>
                <span>{step.messages.length > 0 ? `→ ${String(step.messages.length)} event` : "→ waiting"}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="result result-ok" role="status" aria-live="polite">
          <p className="result-title">Parsed</p>
          <pre className="sse-raw">{JSON.stringify(parsed, null, 2)}</pre>
        </div>
      </div>
    </div>
  );
}
