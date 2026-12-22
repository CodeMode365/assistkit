import { useId, useState, type ReactNode } from "react";
import { GLOSSARY, type GlossaryKey } from "../lib/glossary";
import { Link } from "../router";

function Anchor({ id }: { readonly id: string }): ReactNode {
  return (
    <a className="heading-anchor" href={`#${id}`} aria-label="Link to this section">
      #
    </a>
  );
}

export function H2({ id, children }: { readonly id: string; readonly children: ReactNode }): ReactNode {
  return (
    <h2 id={id}>
      {children}
      <Anchor id={id} />
    </h2>
  );
}

export function H3({ id, children }: { readonly id: string; readonly children: ReactNode }): ReactNode {
  return (
    <h3 id={id}>
      {children}
      <Anchor id={id} />
    </h3>
  );
}

export type CalloutKind = "plain" | "tip" | "note" | "warning" | "security";

const CALLOUT_TITLES: Record<CalloutKind, string> = {
  plain: "In plain words",
  tip: "Tip",
  note: "Good to know",
  warning: "Watch out",
  security: "Security",
};

/**
 * `plain` is the beginner explanation of the section it sits in; the others are asides.
 */
export function Callout({ kind = "note", title, children }: { readonly kind?: CalloutKind; readonly title?: string; readonly children: ReactNode }): ReactNode {
  return (
    <aside className={`callout callout-${kind}`} aria-label={title ?? CALLOUT_TITLES[kind]}>
      <p className="callout-title">{title ?? CALLOUT_TITLES[kind]}</p>
      <div className="callout-body">{children}</div>
    </aside>
  );
}

/** A numbered sequence. Use only for things that happen in order. */
export function Steps({ children }: { readonly children: ReactNode }): ReactNode {
  return <ol className="steps">{children}</ol>;
}

export function Step({ title, children }: { readonly title: string; readonly children: ReactNode }): ReactNode {
  return (
    <li className="step">
      <h3 className="step-title">{title}</h3>
      <div className="step-body">{children}</div>
    </li>
  );
}

/** A word with its glossary definition on hover and keyboard focus. */
export function Term({ t, children }: { readonly t: GlossaryKey; readonly children?: ReactNode }): ReactNode {
  const id = useId();
  const entry = GLOSSARY[t];
  return (
    <span className="term" tabIndex={0} aria-describedby={id}>
      {children ?? entry.term.toLowerCase()}
      <span className="term-tip" role="tooltip" id={id}>
        <strong>{entry.term}.</strong> {entry.short}
      </span>
    </span>
  );
}

export type Level = "Beginner" | "Intermediate" | "Advanced";

export function LevelBadge({ level }: { readonly level: Level }): ReactNode {
  return (
    <span className={`level level-${level.toLowerCase()}`} title="How much AssistKit this page assumes you know">
      {level}
    </span>
  );
}

export function Kbd({ children }: { readonly children: ReactNode }): ReactNode {
  return <kbd className="kbd">{children}</kbd>;
}

const EVENT_FAMILY: Record<string, string> = {
  "run.started": "run",
  "run.completed": "run",
  "run.failed": "error",
  "step.started": "run",
  "step.completed": "run",
  "text.delta": "text",
  "tool.started": "tool",
  "tool.completed": "tool",
  "tool.failed": "error",
  "approval.required": "approval",
  error: "error",
  "provider.request": "run",
  "provider.response": "run",
  "provider.error": "error",
};

export function eventFamily(type: string): string {
  return EVENT_FAMILY[type] ?? "run";
}

/** An event name, coloured by family the same way in every demo and table. */
export function EventTag({ type }: { readonly type: string }): ReactNode {
  return <code className={`event-tag event-${eventFamily(type)}`}>{type}</code>;
}

export interface PropRow {
  readonly name: string;
  readonly type?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly description: ReactNode;
}

/** A reference table of options. Long tables get a filter box. */
export function PropTable({ rows, label, showType = true }: { readonly rows: readonly PropRow[]; readonly label: string; readonly showType?: boolean }): ReactNode {
  const [filter, setFilter] = useState("");
  const inputId = useId();
  const query = filter.trim().toLowerCase();
  const visible = query === "" ? rows : rows.filter((row) => `${row.name} ${row.type ?? ""}`.toLowerCase().includes(query) || textOf(row.description).toLowerCase().includes(query));
  return (
    <div className="prop-table">
      {rows.length > 7 && (
        <div className="prop-filter">
          <label htmlFor={inputId}>Filter {label.toLowerCase()}</label>
          <input
            id={inputId}
            type="search"
            value={filter}
            placeholder="Type an option name"
            onChange={(event) => {
              setFilter(event.target.value);
            }}
          />
        </div>
      )}
      <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
        <table>
          <thead>
            <tr>
              <th scope="col">Option</th>
              {showType && <th scope="col">Type</th>}
              <th scope="col">Default</th>
              <th scope="col">What it does</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.name}>
                <th scope="row">
                  <code>{row.name}</code>
                </th>
                {showType && <td>{row.type !== undefined && <code className="type">{row.type}</code>}</td>}
                <td>{row.defaultValue === undefined ? <span className="muted">none</span> : <code>{row.defaultValue}</code>}</td>
                <td>{row.description}</td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={showType ? 4 : 3} className="muted">
                  No option matches “{filter}”.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((child: ReactNode) => textOf(child)).join(" ");
  if (node !== null && typeof node === "object" && "props" in node) {
    const props = node.props as { children?: ReactNode };
    return textOf(props.children);
  }
  return "";
}

/** A simple table for short, fixed data. */
export function Table({ head, rows, label }: { readonly head: readonly string[]; readonly rows: readonly (readonly ReactNode[])[]; readonly label: string }): ReactNode {
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell} scope="col">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) => (cellIndex === 0 ? <th key={cellIndex} scope="row">{cell}</th> : <td key={cellIndex}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A question with a hidden answer, for FAQs and "why?" asides. */
export function Details({ summary, children, open = false }: { readonly summary: ReactNode; readonly children: ReactNode; readonly open?: boolean }): ReactNode {
  return (
    <details className="details" open={open}>
      <summary>{summary}</summary>
      <div className="details-body">{children}</div>
    </details>
  );
}

export interface NextLink {
  readonly to: string;
  readonly title: string;
  readonly text: string;
}

/** Where to go after this page. */
export function NextSteps({ links }: { readonly links: readonly NextLink[] }): ReactNode {
  return (
    <ul className="next-steps">
      {links.map((link) => (
        <li key={link.to}>
          <Link to={link.to}>{link.title}</Link>
          <span>{link.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** What the reader will be able to do after the page. */
export function Learn({ items }: { readonly items: readonly string[] }): ReactNode {
  return (
    <div className="learn">
      <p className="learn-title">On this page you will learn how to</p>
      <ul>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
