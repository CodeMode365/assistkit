import { createContext, useContext, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import type { UiColors, UiConfig } from "@assistkit/client";
import { useAssistant } from "./context.js";

const COLOR_VARIABLES: readonly (readonly [keyof UiColors, string])[] = [
  ["primary", "--ak-primary"],
  ["primaryText", "--ak-primary-text"],
  ["background", "--ak-background"],
  ["surface", "--ak-surface"],
  ["text", "--ak-text"],
  ["mutedText", "--ak-muted-text"],
  ["border", "--ak-border"],
  ["userBubble", "--ak-user-bubble"],
  ["userBubbleText", "--ak-user-bubble-text"],
  ["assistantBubble", "--ak-assistant-bubble"],
  ["assistantBubbleText", "--ak-assistant-bubble-text"],
];

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribeDark(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", callback);
  return () => {
    query.removeEventListener("change", callback);
  };
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

/** Follows the operating system's colour scheme. Server rendering assumes light. */
export function usePrefersDark(): boolean {
  return useSyncExternalStore(subscribeDark, prefersDark, () => false);
}

/** CSS custom properties for a UI config. In dark mode `darkColors` apply, and brand colours carry over. */
export function themeStyle(ui: UiConfig, dark: boolean): CSSProperties & Record<string, string> {
  const colors: UiColors = dark ? { primary: ui.colors?.primary, primaryText: ui.colors?.primaryText, ...stripUndefined(ui.darkColors ?? {}) } : (ui.colors ?? {});
  const style: Record<string, string> = {};
  for (const [key, variable] of COLOR_VARIABLES) {
    const value = colors[key];
    if (value !== undefined) style[variable] = value;
  }
  if (ui.fontFamily !== undefined) style["--ak-font-family"] = ui.fontFamily;
  if (ui.fontSize !== undefined) style["--ak-font-size"] = ui.fontSize;
  if (ui.radius !== undefined) style["--ak-radius"] = ui.radius;
  if (ui.width !== undefined) style["--ak-width"] = ui.width;
  if (ui.height !== undefined) style["--ak-height"] = ui.height;
  return style;
}

function stripUndefined(colors: UiColors): UiColors {
  return Object.fromEntries(Object.entries(colors).filter(([, value]) => value !== undefined));
}

const ThemeRootContext = createContext(false);

export interface ThemeRootProps {
  readonly className?: string | undefined;
  readonly children?: ReactNode;
  readonly extra?: Record<string, string | undefined>;
}

/**
 * Applies theme attributes and variables once. Nested roots (a window inside a widget) render
 * without a second wrapper.
 */
export function ThemeRoot({ className, children, extra }: ThemeRootProps): ReactNode {
  const nested = useContext(ThemeRootContext);
  const { ui } = useAssistant();
  const systemDark = usePrefersDark();
  if (nested) return children;
  const mode = ui.theme ?? "auto";
  const dark = mode === "dark" || (mode === "auto" && systemDark);
  return (
    <ThemeRootContext.Provider value={true}>
      <div className={["ak-root", className].filter(Boolean).join(" ")} data-ak-theme={dark ? "dark" : "light"} style={themeStyle(ui, dark)} {...extra}>
        {children}
      </div>
    </ThemeRootContext.Provider>
  );
}
