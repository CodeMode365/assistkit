import { useId, type ReactNode } from "react";
import { useStoredList } from "../lib/preferences";

export interface ChecklistItem {
  readonly id: string;
  readonly title: string;
  /** Why it matters and how to do it. */
  readonly body: ReactNode;
  /** Link to the guide that explains it. */
  readonly more?: ReactNode;
}

export interface ChecklistGroup {
  readonly title: string;
  readonly items: readonly ChecklistItem[];
}

/** A checklist whose ticks are kept in this browser, with a progress bar. */
export function Checklist({ storageKey, groups, allIds }: { readonly storageKey: string; readonly groups: readonly ChecklistGroup[]; readonly allIds: readonly string[] }): ReactNode {
  const [done, setDone] = useStoredList(storageKey, allIds);
  const progressId = useId();
  const total = allIds.length;
  const percent = total === 0 ? 0 : Math.round((done.length / total) * 100);

  const toggle = (id: string, checked: boolean) => {
    setDone(checked ? [...done.filter((entry) => entry !== id), id] : done.filter((entry) => entry !== id));
  };

  return (
    <div className="checklist">
      <div className="checklist-progress">
        <span id={progressId}>
          {done.length} of {total} done
        </span>
        <progress value={done.length} max={total} aria-labelledby={progressId}>
          {percent}%
        </progress>
        <button
          type="button"
          className="button button-quiet button-small"
          disabled={done.length === 0}
          onClick={() => {
            setDone([]);
          }}
        >
          Clear ticks
        </button>
      </div>
      {groups.map((group) => (
        <section key={group.title} className="checklist-group" aria-label={group.title}>
          <h3 className="checklist-heading">{group.title}</h3>
          <ul>
            {group.items.map((item) => {
              const checked = done.includes(item.id);
              return (
                <li key={item.id} id={`check-${item.id}`} data-done={checked}>
                  <label className="checklist-title">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(event) => {
                        toggle(item.id, event.target.checked);
                      }}
                    />
                    <span>{item.title}</span>
                  </label>
                  <div className="checklist-body">
                    {item.body}
                    {item.more ? <p className="checklist-more">{item.more}</p> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <p className="muted checklist-note">Your ticks are saved in this browser only.</p>
    </div>
  );
}
