import { useDeferredValue, useId, useMemo, useState, type ReactNode } from "react";
import { Callout } from "../../components/content";
import { Link } from "../../router";
import API from "../../generated/api-index.json";

type Kind = "function" | "component" | "class" | "interface" | "type" | "constant" | "enum" | "other";

interface ApiEntry {
  readonly name: string;
  readonly entry: string;
  readonly kind: Kind;
  readonly doc: string;
  readonly detail: string;
}

const ENTRIES = API as readonly ApiEntry[];

const KIND_FILTERS = [
  { id: "all", label: "Everything", kinds: [] },
  { id: "functions", label: "Functions", kinds: ["function"] },
  { id: "components", label: "Components", kinds: ["component"] },
  { id: "classes", label: "Classes and errors", kinds: ["class"] },
  { id: "types", label: "Types", kinds: ["interface", "type", "enum"] },
  { id: "constants", label: "Constants", kinds: ["constant"] },
] as const satisfies readonly { id: string; label: string; kinds: readonly Kind[] }[];

type KindFilter = (typeof KIND_FILTERS)[number]["id"];

const PACKAGES = [...new Set(ENTRIES.map((entry) => entry.entry))];

const KIND_LABEL: Record<Kind, string> = {
  function: "function",
  component: "component",
  class: "class",
  interface: "interface",
  type: "type",
  constant: "constant",
  enum: "enum",
  other: "export",
};

/** The guide that explains an export, by package and name. */
function guideFor({ entry, name }: ApiEntry): { readonly to: string; readonly title: string } | undefined {
  const test = (pattern: RegExp) => pattern.test(name);
  switch (entry) {
    case "@assistkit/server/http":
    case "@assistkit/server/node":
      return { to: "/guides/http-api/", title: "HTTP API" };
    case "@assistkit/server/testing":
    case "@assistkit/core/testing":
      return { to: "/guides/testing/", title: "Testing" };
    case "@assistkit/providers":
      return { to: "/guides/providers/", title: "Providers" };
    case "@assistkit/memory":
      return { to: "/guides/memory/", title: "Memory" };
    case "@assistkit/client":
      return { to: "/guides/browser-client/", title: "Browser client" };
    case "@assistkit/react":
      return test(/Markdown/) ? { to: "/guides/react/#markdown", title: "React UI" } : { to: "/guides/react/", title: "React UI" };
    default:
      break;
  }
  if (test(/Error$|^isAssistantError$|^toSafeError$|Retry|^computeBackoff$|^NO_RETRY$|^SafeError$|^ErrorCode$|^ErrorBody$|^isAbortError$/)) {
    return { to: "/guides/errors-and-retries/", title: "Errors and retries" };
  }
  if (test(/Approval/)) return { to: "/guides/approvals/", title: "Approvals" };
  if (test(/Tool/) && entry === "@assistkit/server") return { to: "/guides/tools/", title: "Tools" };
  if (test(/^(SSE|encodeSSE|StreamEvent|AssistantStream|AssistantEvent)/)) return { to: "/guides/streaming/", title: "Streaming" };
  if (test(/Store|Conversation|Memory|Summar|Message(s)?Options|^Page$|^ListOptions$|^NewMessage$|^StoredRole$/)) return { to: "/guides/memory/", title: "Memory" };
  if (test(/Plugin|Hook|Telemetry|Logger|logger|Pricing|Observability/)) return { to: "/guides/plugins-and-hooks/", title: "Plugins and hooks" };
  if (test(/Principal|Scope|scope|TENANT|ANONYMOUS|^Context|AppContext|dataBlock|renderAppContext|SECURITY_POLICY|Instruction|composeSystemPrompt/)) {
    return { to: "/guides/identity-and-security/", title: "Identity and security" };
  }
  if (test(/^(Model|Provider|isModelProvider|Embed|DEFAULT_CAPABILITIES|ToolDefinition|ToolChoice|FinishReason|ResponseFormat$)/)) {
    return { to: "/guides/providers/#custom", title: "Custom providers" };
  }
  if (test(/DTO$|Body$|PROTOCOL_VERSION|SESSION_HEADER/)) return { to: "/guides/http-api/", title: "HTTP API" };
  if (entry === "@assistkit/server") return { to: "/guides/configuration/", title: "Configuration" };
  return undefined;
}

function packageSlug(entry: string): string {
  return entry.replace("@assistkit/", "").replace("/", "-");
}

function slug(entry: ApiEntry): string {
  return `${packageSlug(entry.entry)}-${entry.name}`;
}

function groupId(entry: string): string {
  return `package-${packageSlug(entry)}`;
}

/** Doc comments use `backticks` for code. */
function withCode(text: string): ReactNode {
  return text.split("`").map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part));
}

function matches(entry: ApiEntry, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const haystack = `${entry.name} ${entry.entry} ${entry.doc} ${entry.detail}`.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export function ApiIndex(): ReactNode {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [pkg, setPkg] = useState<string>("all");
  const deferred = useDeferredValue(query);
  const searchId = useId();
  const pkgId = useId();

  const filtered = useMemo(() => {
    const words = deferred.toLowerCase().split(/\s+/).filter(Boolean);
    const kinds: readonly Kind[] = KIND_FILTERS.find((filter) => filter.id === kind)?.kinds ?? [];
    return ENTRIES.filter((entry) => (pkg === "all" || entry.entry === pkg) && (kinds.length === 0 || kinds.includes(entry.kind)) && matches(entry, words));
  }, [deferred, kind, pkg]);

  const groups = PACKAGES.map((name) => ({ name, items: filtered.filter((entry) => entry.entry === name) })).filter((group) => group.items.length > 0);

  return (
    <>
      <Callout kind="plain">
        Every public export of every package, read from the source code when this site was built. Type in the box to filter by name or description. Most apps
        import only <code>createAssistant</code>, <code>createTool</code>, a handler and <code>AssistantProvider</code>.
      </Callout>

      <div className="api-filters" role="search">
        <label className="api-search" htmlFor={searchId}>
          <span className="visually-hidden">Filter exports</span>
          <input
            id={searchId}
            type="search"
            placeholder="Filter, for example “store” or “approval”"
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </label>
        <label className="api-package" htmlFor={pkgId}>
          <span className="visually-hidden">Package</span>
          <select
            id={pkgId}
            value={pkg}
            onChange={(event) => {
              setPkg(event.target.value);
            }}
          >
            <option value="all">All packages</option>
            {PACKAGES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="chips" role="group" aria-label="Kind of export">
          {KIND_FILTERS.map((filter) => (
            <button
              key={filter.id}
              type="button"
              className="chip"
              aria-pressed={kind === filter.id}
              onClick={() => {
                setKind(filter.id);
              }}
            >
              {filter.label}
            </button>
          ))}
        </div>
      </div>

      <p className="api-count" aria-live="polite">
        {filtered.length === ENTRIES.length ? `${String(ENTRIES.length)} exports` : `${String(filtered.length)} of ${String(ENTRIES.length)} exports`}
      </p>

      {groups.length === 0 ? (
        <p className="muted">
          Nothing matches. Try a shorter word, or{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setQuery("");
              setKind("all");
              setPkg("all");
            }}
          >
            clear the filters
          </button>
          .
        </p>
      ) : (
        groups.map((group) => (
          <section key={group.name} className="api-group" aria-labelledby={groupId(group.name)}>
            <h2 id={groupId(group.name)} className="api-group-title">
              <code>{group.name}</code> <span className="api-group-count">{group.items.length}</span>
            </h2>
            <ul className="api-list">
              {group.items.map((entry) => {
                const guide = guideFor(entry);
                return (
                  <li key={`${entry.entry}:${entry.name}`} id={slug(entry)}>
                    <div className="api-name">
                      <code>{entry.name}</code>
                      <span className="api-kind" data-kind={entry.kind}>
                        {KIND_LABEL[entry.kind]}
                      </span>
                    </div>
                    <p className="api-doc">{entry.doc ? withCode(entry.doc) : <code className="api-detail">{entry.detail || "See the guide."}</code>}</p>
                    {guide ? (
                      <Link className="api-guide" to={guide.to}>
                        {guide.title}
                      </Link>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
