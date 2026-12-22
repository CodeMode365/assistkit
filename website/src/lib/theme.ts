import { useSyncExternalStore } from "react";

/**
 * The docs theme lives on <html data-theme>. An inline script in index.html sets it before the first
 * paint (from the saved choice or the system setting), so pages never flash the wrong colours.
 */
export type DocsTheme = "light" | "dark";
export const THEME_STORAGE_KEY = "assistkit-docs:theme";

function subscribe(callback: () => void): () => void {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    observer.disconnect();
  };
}

function current(): DocsTheme {
  return document.documentElement.dataset["theme"] === "dark" ? "dark" : "light";
}

export function useDocsTheme(): DocsTheme {
  return useSyncExternalStore(subscribe, current, () => "light");
}

export function setDocsTheme(theme: DocsTheme): void {
  document.documentElement.dataset["theme"] = theme;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Not saved; the choice lasts for this page.
  }
}
