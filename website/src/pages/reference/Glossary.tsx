import { useId, useState, type ReactNode } from "react";
import { Callout } from "../../components/content";
import { GLOSSARY, type GlossaryEntry } from "../../lib/glossary";
import { Link } from "../../router";

const TERMS: readonly (GlossaryEntry & { readonly id: string })[] = Object.entries(GLOSSARY)
  .map(([id, entry]: [string, GlossaryEntry]) => ({ id, ...entry }))
  .sort((a, b) => a.term.localeCompare(b.term));

const LETTERS = [...new Set(TERMS.map((entry) => entry.term.charAt(0).toUpperCase()))];

function anchor(id: string): string {
  return `term-${id.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;
}

export function Glossary(): ReactNode {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = TERMS.filter((entry) => words.every((word) => `${entry.term} ${entry.short}`.toLowerCase().includes(word)));

  return (
    <>
      <Callout kind="tip">
        You do not need to read this page from top to bottom. Underlined words across the docs show these definitions when you hover over them or move to
        them with the keyboard.
      </Callout>

      <div className="glossary-tools">
        <label htmlFor={inputId} className="api-search">
          <span className="visually-hidden">Filter terms</span>
          <input
            id={inputId}
            type="search"
            placeholder="Filter terms"
            value={query}
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
        <nav aria-label="Jump to letter" className="glossary-letters">
          {LETTERS.map((letter) => {
            const first = TERMS.find((entry) => entry.term.toUpperCase().startsWith(letter));
            return first ? (
              <a key={letter} href={`#${anchor(first.id)}`}>
                {letter}
              </a>
            ) : null;
          })}
        </nav>
      </div>

      {shown.length === 0 ? (
        <p className="muted">No term matches “{query}”.</p>
      ) : (
        <dl className="glossary">
          {shown.map((entry) => (
            <div key={entry.id} id={anchor(entry.id)} className="glossary-entry">
              <dt>{entry.term}</dt>
              <dd>
                {entry.short}
                {entry.link ? (
                  <>
                    {" "}
                    <Link to={entry.link}>{entry.link.startsWith("http") ? "Website" : "Read more"}</Link>
                  </>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
