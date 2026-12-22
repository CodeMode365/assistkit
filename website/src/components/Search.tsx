import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { searchEntries, type SearchEntry, type SearchHit } from "../lib/search";
import { BASE, navigate } from "../router";
import { Kbd } from "./content";

let indexRequest: Promise<SearchEntry[]> | undefined;

function loadIndex(): Promise<SearchEntry[]> {
  indexRequest ??= fetch(`${BASE}search-index.json`).then(async (response) => {
    if (!response.ok) throw new Error(`The search index could not be loaded (HTTP ${response.status}).`);
    return (await response.json()) as SearchEntry[];
  });
  indexRequest.catch(() => {
    indexRequest = undefined;
  });
  return indexRequest;
}

const OPEN_EVENT = "assistkit-docs:open-search";

export function openSearch(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function SearchButton(): ReactNode {
  return (
    <button type="button" className="search-button" onClick={openSearch} aria-keyshortcuts="Control+K Meta+K /">
      <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16">
        <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
        <path d="m13 13 4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span>Search the docs</span>
      <Kbd>Ctrl K</Kbd>
    </button>
  );
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** The search dialog: Ctrl/Cmd+K or "/" opens it from anywhere. */
export function SearchDialog(): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<SearchEntry[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [active, setActive] = useState(0);

  useEffect(() => {
    const open = (): void => {
      const element = dialog.current;
      if (!element || element.open) return;
      element.showModal();
      input.current?.select();
      loadIndex().then(
        (loaded) => {
          setEntries(loaded);
          setError(undefined);
        },
        (failure: unknown) => {
          setError(failure instanceof Error ? failure.message : "The search index could not be loaded.");
        },
      );
    };
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const shortcut = (event.key === "k" || event.key === "K") && (event.metaKey || event.ctrlKey);
      if (shortcut || (event.key === "/" && !isTyping(event.target))) {
        event.preventDefault();
        open();
      }
    };
    window.addEventListener(OPEN_EVENT, open);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, open);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const hits: SearchHit[] = entries ? searchEntries(entries, query) : [];

  const go = (hit: SearchHit | undefined): void => {
    if (!hit) return;
    dialog.current?.close();
    navigate(hit.entry.anchor === "" ? hit.entry.path : `${hit.entry.path}#${hit.entry.anchor}`);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (hits.length === 0) return;
      setActive((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(hits[active]);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="search-dialog"
      aria-label="Search the docs"
      onClick={(event) => {
        // A click on the backdrop (the dialog element itself) closes it.
        if (event.target === dialog.current) dialog.current.close();
      }}
    >
      <div className="search-panel">
        <div className="search-field">
          <label htmlFor={`${listId}-input`} className="visually-hidden">
            Search the docs
          </label>
          <input
            ref={input}
            id={`${listId}-input`}
            type="search"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls={listId}
            aria-activedescendant={hits[active] ? `${listId}-${active}` : undefined}
            autoComplete="off"
            placeholder="Search for tools, approvals, streaming…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            className="search-close"
            onClick={() => {
              dialog.current?.close();
            }}
          >
            Close
          </button>
        </div>
        <ul id={listId} role="listbox" className="search-results" aria-label="Results">
          {hits.map((hit, index) => (
            <li
              key={`${hit.entry.path}#${hit.entry.anchor}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseEnter={() => {
                setActive(index);
              }}
              onClick={() => {
                go(hit);
              }}
            >
              <span className="search-hit-page">{hit.entry.page}</span>
              <span className="search-hit-heading">{hit.entry.heading}</span>
              <span className="search-hit-text">{hit.excerpt}</span>
            </li>
          ))}
        </ul>
        <p className="search-status" aria-live="polite">
          {error ?? (entries === undefined ? "Loading the index…" : query.trim() === "" ? "Type a word, for example “approval” or “stream”." : hits.length === 0 ? `Nothing matches “${query.trim()}”. Try a shorter or different word.` : `${hits.length} result${hits.length === 1 ? "" : "s"}. Use the arrow keys and Enter.`)}
        </p>
      </div>
    </dialog>
  );
}
