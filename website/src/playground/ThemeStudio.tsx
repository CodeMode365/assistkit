import { useId, useState, type ReactNode } from "react";
import type { UiConfig } from "@assistkit/react";
import { CodeBlock } from "../components/CodeBlock";
import { Tabs } from "../components/Tabs";
import { LiveChat } from "./LiveChat";

interface Look {
  readonly title: string;
  readonly subtitle: string;
  readonly primary: string;
  readonly primaryText: string;
  readonly radius: number;
  readonly fontSize: number;
  readonly theme: "auto" | "light" | "dark";
  readonly welcomeMessage: string;
  readonly suggestions: string;
  readonly inputPlaceholder: string;
  readonly showTimestamps: boolean;
}

const PRESETS: readonly { readonly label: string; readonly look: Partial<Look> }[] = [
  { label: "Teal", look: { primary: "#0b7a75", primaryText: "#ffffff", radius: 14 } },
  { label: "Plum", look: { primary: "#6b3fa0", primaryText: "#ffffff", radius: 20 } },
  { label: "Signal orange", look: { primary: "#c2410c", primaryText: "#ffffff", radius: 6 } },
  { label: "Ink", look: { primary: "#1d1a2b", primaryText: "#f5f3ff", radius: 0 } },
];

const INITIAL: Look = {
  title: "Acme help",
  subtitle: "Usually answers in seconds",
  primary: "#0b7a75",
  primaryText: "#ffffff",
  radius: 14,
  fontSize: 15,
  theme: "auto",
  welcomeMessage: "Hi! Ask me about your orders.",
  suggestions: "Where is order 42?\nWhat's the weather in Lisbon?",
  inputPlaceholder: "Ask a question…",
  showTimestamps: false,
};

function uiFor(look: Look): UiConfig {
  const suggestedQuestions = look.suggestions
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 10);
  return {
    title: look.title,
    subtitle: look.subtitle,
    theme: look.theme,
    colors: { primary: look.primary, primaryText: look.primaryText },
    darkColors: { primary: look.primary, primaryText: look.primaryText },
    radius: `${String(look.radius)}px`,
    fontSize: `${String(look.fontSize)}px`,
    welcomeMessage: look.welcomeMessage,
    suggestedQuestions,
    inputPlaceholder: look.inputPlaceholder,
    showTimestamps: look.showTimestamps,
  };
}

/** WCAG relative luminance contrast between two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const value = Number.parseInt(hex.slice(1), 16);
    const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const [r = 0, g = 0, bl = 0] = channels;
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** Changes the chat window's look live and writes the matching settings. */
export default function ThemeStudio(): ReactNode {
  const [look, setLook] = useState<Look>(INITIAL);
  const id = useId();
  const set = (patch: Partial<Look>): void => {
    setLook((current) => ({ ...current, ...patch }));
  };
  const ui = uiFor(look);
  const ratio = contrast(look.primary, look.primaryText);
  // darkColors only mirrors the brand colour for this page; a server config rarely needs it.
  const serverUi = { ...ui, darkColors: undefined };
  const css = `.ak-root {
  --ak-primary: ${look.primary};
  --ak-primary-text: ${look.primaryText};
  --ak-radius: ${String(look.radius)}px;
  --ak-font-size: ${String(look.fontSize)}px;
}`;

  return (
    <div className="lab">
      <form
        className="lab-controls"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="field">
          <span className="field-label">Start from</span>
          <div className="chips">
            {PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="chip"
                onClick={() => {
                  set(preset.look);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <div className="field-row">
          <label className="field" htmlFor={`${id}-title`}>
            <span>title</span>
            <input id={`${id}-title`} type="text" value={look.title} onChange={(event) => { set({ title: event.target.value }); }} />
          </label>
          <label className="field" htmlFor={`${id}-subtitle`}>
            <span>subtitle</span>
            <input id={`${id}-subtitle`} type="text" value={look.subtitle} onChange={(event) => { set({ subtitle: event.target.value }); }} />
          </label>
        </div>
        <div className="field-row">
          <label className="field" htmlFor={`${id}-primary`}>
            <span>colors.primary</span>
            <input id={`${id}-primary`} type="color" value={look.primary} onChange={(event) => { set({ primary: event.target.value }); }} />
          </label>
          <label className="field" htmlFor={`${id}-primary-text`}>
            <span>colors.primaryText</span>
            <input id={`${id}-primary-text`} type="color" value={look.primaryText} onChange={(event) => { set({ primaryText: event.target.value }); }} />
          </label>
          <label className="field" htmlFor={`${id}-theme`}>
            <span>theme</span>
            <select id={`${id}-theme`} value={look.theme} onChange={(event) => { set({ theme: event.target.value as Look["theme"] }); }}>
              <option value="auto">auto</option>
              <option value="light">light</option>
              <option value="dark">dark</option>
            </select>
          </label>
        </div>
        {ratio < 4.5 && (
          <p className="field-warning" role="status">
            Text on your primary colour has a contrast of {ratio.toFixed(1)}:1. Aim for at least 4.5:1 so everyone can read the send button.
          </p>
        )}
        <div className="field-row">
          <label className="field" htmlFor={`${id}-radius`}>
            <span>radius: {look.radius}px</span>
            <input id={`${id}-radius`} type="range" min={0} max={24} value={look.radius} onChange={(event) => { set({ radius: Number(event.target.value) }); }} />
          </label>
          <label className="field" htmlFor={`${id}-size`}>
            <span>fontSize: {look.fontSize}px</span>
            <input id={`${id}-size`} type="range" min={13} max={18} value={look.fontSize} onChange={(event) => { set({ fontSize: Number(event.target.value) }); }} />
          </label>
        </div>
        <label className="field" htmlFor={`${id}-welcome`}>
          <span>welcomeMessage</span>
          <input id={`${id}-welcome`} type="text" value={look.welcomeMessage} onChange={(event) => { set({ welcomeMessage: event.target.value }); }} />
        </label>
        <label className="field" htmlFor={`${id}-suggestions`}>
          <span>suggestedQuestions (one per line, up to 10)</span>
          <textarea id={`${id}-suggestions`} rows={2} value={look.suggestions} onChange={(event) => { set({ suggestions: event.target.value }); }} />
        </label>
        <label className="field" htmlFor={`${id}-placeholder`}>
          <span>inputPlaceholder</span>
          <input id={`${id}-placeholder`} type="text" value={look.inputPlaceholder} onChange={(event) => { set({ inputPlaceholder: event.target.value }); }} />
        </label>
        <label className="check">
          <input type="checkbox" checked={look.showTimestamps} onChange={(event) => { set({ showTimestamps: event.target.checked }); }} />
          showTimestamps
        </label>
      </form>
      <div className="lab-output">
        <LiveChat views={[]} height={440} ui={ui} />
        <Tabs
          label="Where to put these settings"
          items={[
            { id: "server", label: "Server config", content: <CodeBlock title="server.ts" code={`createAssistant({\n  // ...\n  ui: ${JSON.stringify(serverUi, null, 2).replaceAll("\n", "\n  ")},\n});`} /> },
            { id: "prop", label: "React prop", content: <CodeBlock title="App.tsx" lang="tsx" code={`<AssistantProvider endpoint="/api/assistant" ui={{ colors: { primary: "${look.primary}" }, radius: "${String(look.radius)}px" }}>`} /> },
            { id: "css", label: "CSS", content: <CodeBlock title="styles.css" lang="css" code={css} /> },
          ]}
        />
      </div>
    </div>
  );
}
