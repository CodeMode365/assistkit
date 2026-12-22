import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { usePreference } from "../lib/preferences";
import { CodeBlock } from "./CodeBlock";

export interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly content: ReactNode;
}

export interface TabsProps {
  readonly items: readonly TabItem[];
  /**
   * Tabs with the same group stay in sync across the site and remember the reader's choice,
   * for example the package manager or web framework.
   */
  readonly group?: string | undefined;
  readonly label: string;
}

function TabList({ items, selected, onSelect, label }: { readonly items: readonly TabItem[]; readonly selected: string; readonly onSelect: (id: string) => void; readonly label: string }): ReactNode {
  const baseId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = items.findIndex((item) => item.id === selected);
    const moves: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1 };
    const target = moves[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = (target + items.length) % items.length;
    const item = items[next];
    if (!item) return;
    onSelect(item.id);
    refs.current[next]?.focus();
  };
  return (
    <>
      <div className="tab-list" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              refs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${item.id}`}
            aria-selected={item.id === selected}
            aria-controls={`${baseId}-panel-${item.id}`}
            tabIndex={item.id === selected ? 0 : -1}
            onClick={() => {
              onSelect(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          role="tabpanel"
          id={`${baseId}-panel-${item.id}`}
          aria-labelledby={`${baseId}-tab-${item.id}`}
          hidden={item.id !== selected}
          className="tab-panel"
        >
          {item.content}
        </div>
      ))}
    </>
  );
}

function LocalTabs({ items, label }: TabsProps): ReactNode {
  const [selected, setSelected] = useState(items[0]?.id ?? "");
  return (
    <div className="tabs">
      <TabList items={items} selected={selected} onSelect={setSelected} label={label} />
    </div>
  );
}

function SyncedTabs({ items, group, label }: TabsProps & { readonly group: string }): ReactNode {
  const ids = items.map((item) => item.id);
  const [selected, setSelected] = usePreference(`tabs:${group}`, ids[0] ?? "", ids);
  return (
    <div className="tabs">
      <TabList items={items} selected={selected} onSelect={setSelected} label={label} />
    </div>
  );
}

export function Tabs(props: TabsProps): ReactNode {
  return props.group === undefined ? <LocalTabs {...props} /> : <SyncedTabs {...props} group={props.group} />;
}

const MANAGERS = [
  { id: "npm", add: "npm install", dev: "npm install --save-dev" },
  { id: "pnpm", add: "pnpm add", dev: "pnpm add --save-dev" },
  { id: "yarn", add: "yarn add", dev: "yarn add --dev" },
  { id: "bun", add: "bun add", dev: "bun add --dev" },
] as const;

/** Install commands for every package manager, synced with the reader's choice. */
export function InstallTabs({ packages, dev = false, comment }: { readonly packages: string; readonly dev?: boolean; readonly comment?: string }): ReactNode {
  return (
    <Tabs
      group="package-manager"
      label="Package manager"
      items={MANAGERS.map((manager) => ({
        id: manager.id,
        label: manager.id,
        content: <CodeBlock lang="sh" code={`${dev ? manager.dev : manager.add} ${packages}${comment ? `   # ${comment}` : ""}`} />,
      }))}
    />
  );
}
