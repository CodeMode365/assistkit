import { useEffect, useRef, useState, type ReactNode } from "react";
import { tokenLines, type Language } from "../lib/highlight";

export function CopyButton({ text, label = "Copy" }: { readonly text: string; readonly label?: string }): ReactNode {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  const copy = (): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setState("copied");
      },
      () => {
        setState("failed");
      },
    );
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setState("idle");
    }, 1800);
  };
  return (
    <button type="button" className="copy-button" onClick={copy} data-state={state}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select and copy" : label}</span>
    </button>
  );
}

export interface CodeBlockProps {
  readonly code: string;
  readonly lang?: Language | undefined;
  /** A file name or short caption shown above the code. */
  readonly title?: string | undefined;
  /** 1-based line numbers to mark, for example the line a paragraph talks about. */
  readonly mark?: readonly number[] | undefined;
  readonly className?: string | undefined;
}

/** Highlighted, copyable code. Rendered as React elements: no HTML strings. */
export function CodeBlock({ code, lang = "ts", title, mark = [], className }: CodeBlockProps): ReactNode {
  const source = code.replace(/^\n+|\s+$/g, "");
  const lines = tokenLines(source, lang);
  const marked = new Set(mark);
  return (
    <figure className={["code-block", className].filter(Boolean).join(" ")} data-lang={lang}>
      <figcaption className="code-bar">
        <span className="code-title">{title ?? languageName(lang)}</span>
        <CopyButton text={source} />
      </figcaption>
      <pre tabIndex={0}>
        <code>
          {lines.map((line, index) => (
            <span key={index} className={marked.has(index + 1) ? "line line-marked" : "line"}>
              {line.map((token, tokenIndex) =>
                token.kind === "plain" ? (
                  token.text
                ) : (
                  <span key={tokenIndex} className={`tok-${token.kind}`}>
                    {token.text}
                  </span>
                ),
              )}
              {"\n"}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}

function languageName(lang: Language): string {
  const names: Record<Language, string> = {
    ts: "TypeScript",
    tsx: "TSX",
    js: "JavaScript",
    json: "JSON",
    sh: "Terminal",
    css: "CSS",
    http: "HTTP",
    text: "Text",
  };
  return names[lang];
}
