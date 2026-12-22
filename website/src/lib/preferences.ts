import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Small persisted preferences (package manager, framework, theme), shared across every component
 * that reads them. Server rendering uses the fallback; the browser value applies after hydration.
 */
const CHANGE_EVENT = "assistkit-docs:preference";
const PREFIX = "assistkit-docs:";
/** Fallback when localStorage is unavailable. */
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(PREFIX + key, value);
  } catch {
    // Storage disabled (private mode): the choice lasts until the page is closed.
    memory.set(key, value);
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: key }));
}

function subscribe(callback: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CHANGE_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function usePreference<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => {
      const stored = read(key) ?? memory.get(key) ?? null;
      return stored !== null && (allowed as readonly string[]).includes(stored) ? (stored as T) : fallback;
    },
    () => fallback,
  );
  const set = useCallback((next: T) => {
    writePreference(key, next);
  }, [key]);
  return [value, set];
}

/** A persisted list of ids (for example, ticked checklist items). Unknown ids are dropped. */
export function useStoredList(key: string, allowed: readonly string[]): [readonly string[], (next: readonly string[]) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(key) ?? memory.get(key) ?? "", () => "");
  const list = useMemo(() => raw.split(",").filter((id) => allowed.includes(id)), [raw, allowed]);
  const set = useCallback(
    (next: readonly string[]) => {
      writePreference(key, next.join(","));
    },
    [key],
  );
  return [list, set];
}
