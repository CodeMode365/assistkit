import "../shims/buffer";
import { useEffect, useId, useState, type ReactNode } from "react";
import { createMockProvider, type MockProvider } from "@assistkit/core/testing";
import { createAssistant, type Assistant, type ConversationRecord, type MemoryFact, type ModelRequest, type Principal } from "@assistkit/server";
import { CodeBlock } from "../components/CodeBlock";

interface Person {
  readonly id: string;
  readonly label: string;
  readonly principal: Principal;
}

const PEOPLE: readonly Person[] = [
  { id: "alice", label: "Alice at Acme", principal: { userId: "alice", tenantId: "acme" } },
  { id: "bob", label: "Bob at Acme", principal: { userId: "bob", tenantId: "acme" } },
  { id: "alice-globex", label: "Alice at Globex", principal: { userId: "alice", tenantId: "globex" } },
];

const FIRST = PEOPLE[0] as Person;

interface View {
  readonly conversations: readonly ConversationRecord[];
  readonly facts: readonly MemoryFact[];
  readonly counts: Readonly<Record<string, number>>;
}

const EMPTY: View = { conversations: [], facts: [], counts: {} };

function reply(request: ModelRequest): { content: string } {
  const lastUser = request.messages.findLast((message) => message.role === "user")?.content ?? "";
  const earlier = request.messages.filter((message) => message.role === "user").length - 1;
  return { content: `Got it: “${lastUser}”. I can see ${String(earlier)} earlier message${earlier === 1 ? "" : "s"} in this conversation.` };
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

/** One assistant, one store, three people: what each of them can see. */
export default function MemoryLab(): ReactNode {
  const [setup, setSetup] = useState<{ assistant: Assistant; provider: MockProvider } | undefined>(undefined);
  const [person, setPerson] = useState<Person>(FIRST);
  const [active, setActive] = useState<Record<string, string | undefined>>({});
  const [view, setView] = useState<View>(EMPTY);
  const [message, setMessage] = useState("My favourite colour is green");
  const [fact, setFact] = useState("Prefers short answers");
  const [probe, setProbe] = useState("");
  const [note, setNote] = useState<string | undefined>(undefined);
  const [systemPrompt, setSystemPrompt] = useState<string | undefined>(undefined);
  const [tick, setTick] = useState(0);
  const id = useId();

  useEffect(() => {
    const provider = createMockProvider({ fallback: reply });
    const assistant = createAssistant({ name: "Memory lab", provider, memory: { longTerm: { enabled: true, tool: false } } });
    let cancelled = false;
    assistant.initialize().then(
      () => {
        if (!cancelled) setSetup({ assistant, provider });
      },
      (error: unknown) => {
        setNote(`The lab did not start: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
    return () => {
      cancelled = true;
      void assistant.shutdown({ timeoutMs: 200 });
    };
  }, []);

  useEffect(() => {
    if (!setup) return;
    let cancelled = false;
    const load = async (): Promise<View> => {
      const page = await setup.assistant.conversations.list(person.principal);
      const counts: Record<string, number> = {};
      for (const conversation of page.items) counts[conversation.id] = (await setup.assistant.conversations.messages(person.principal, conversation.id)).length;
      const facts = await setup.assistant.memory.list(person.principal);
      return { conversations: page.items, facts, counts };
    };
    load().then(
      (next) => {
        if (!cancelled) setView(next);
      },
      (error: unknown) => {
        if (!cancelled) setNote(error instanceof Error ? error.message : String(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [setup, person, tick]);

  const refresh = (): void => {
    setTick((value) => value + 1);
  };

  const act = (work: (assistant: Assistant) => Promise<string | undefined>): void => {
    if (!setup) return;
    setNote(undefined);
    work(setup.assistant).then(
      (result) => {
        setNote(result);
        refresh();
      },
      (error: unknown) => {
        setNote(error instanceof Error ? `${error.name}: ${error.message}` : String(error));
      },
    );
  };

  const conversationId = active[person.id];

  const send = (): void => {
    act(async (assistant) => {
      const id = conversationId ?? crypto.randomUUID();
      const result = await assistant.chat({ message, conversationId: id, principal: person.principal });
      setActive((current) => ({ ...current, [person.id]: id }));
      const system = setup?.provider.requests.at(-1)?.messages.find((item) => item.role === "system")?.content;
      setSystemPrompt(system);
      return `Assistant: ${result.content}`;
    });
  };

  const open = (): void => {
    const target = probe.trim();
    act(async (assistant) => {
      const found = await assistant.conversations.get(person.principal, target);
      return found
        ? `Found “${found.title ?? shortId(found.id)}”. It belongs to ${person.label}.`
        : `conversations.get() returned null. For ${person.label}, this id does not exist, whether or not someone else has it.`;
    });
  };

  return (
    <div className="lab">
      <div className="lab-controls">
        <fieldset className="field">
          <legend className="field-label">Signed in as</legend>
          <div className="chips">
            {PEOPLE.map((item) => (
              <button
                key={item.id}
                type="button"
                className="chip"
                aria-pressed={item.id === person.id}
                onClick={() => {
                  setPerson(item);
                  setNote(undefined);
                  setSystemPrompt(undefined);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <small>
            Scope: <code>{JSON.stringify({ tenantId: person.principal.tenantId, userId: person.principal.userId })}</code>
          </small>
        </fieldset>
        <form
          className="group"
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <label className="field" htmlFor={`${id}-message`}>
            <span>Message</span>
            <input
              id={`${id}-message`}
              type="text"
              value={message}
              onChange={(event) => {
                setMessage(event.target.value);
              }}
            />
          </label>
          <div className="lab-buttons">
            <button type="submit" className="button button-small" disabled={!setup || message.trim() === ""}>
              {conversationId ? "Send in this conversation" : "Start a conversation"}
            </button>
            {conversationId && (
              <button
                type="button"
                className="button button-quiet button-small"
                onClick={() => {
                  setActive((current) => ({ ...current, [person.id]: undefined }));
                }}
              >
                New conversation
              </button>
            )}
          </div>
        </form>
        <form
          className="group"
          onSubmit={(event) => {
            event.preventDefault();
            act(async (assistant) => {
              await assistant.memory.remember(person.principal, fact);
              return `Saved a fact for ${person.label}.`;
            });
          }}
        >
          <label className="field" htmlFor={`${id}-fact`}>
            <span>Long-term fact</span>
            <input
              id={`${id}-fact`}
              type="text"
              value={fact}
              onChange={(event) => {
                setFact(event.target.value);
              }}
            />
          </label>
          <button type="submit" className="button button-small" disabled={!setup || fact.trim() === ""}>
            Remember it
          </button>
        </form>
        <form
          className="group"
          onSubmit={(event) => {
            event.preventDefault();
            open();
          }}
        >
          <label className="field" htmlFor={`${id}-probe`}>
            <span>Open a conversation by id</span>
            <input
              id={`${id}-probe`}
              type="text"
              spellCheck={false}
              placeholder="Paste an id from another person"
              value={probe}
              onChange={(event) => {
                setProbe(event.target.value);
              }}
            />
          </label>
          <button type="submit" className="button button-small" disabled={!setup || probe.trim() === ""}>
            Try to open it
          </button>
        </form>
      </div>
      <div className="lab-output">
        <div className="result result-wait" role="status" aria-live="polite">
          <p className="result-title">{person.label}</p>
          <p>{note ?? "Send a message, then switch person."}</p>
        </div>
        <div>
          <p className="lab-summary">conversations.list() for {person.label}</p>
          {view.conversations.length === 0 ? (
            <p className="muted">No conversations.</p>
          ) : (
            <ul className="mini-list">
              {view.conversations.map((conversation) => (
                <li key={conversation.id}>
                  <span>{conversation.title ?? "Untitled"}</span>
                  <span className="muted">{view.counts[conversation.id] ?? 0} messages</span>
                  <button
                    type="button"
                    className="button button-quiet button-small"
                    onClick={() => {
                      setProbe(conversation.id);
                    }}
                  >
                    Use id {shortId(conversation.id)}…
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className="lab-summary">memory.list() for {person.label}</p>
          {view.facts.length === 0 ? (
            <p className="muted">No facts.</p>
          ) : (
            <ul className="mini-list">
              {view.facts.map((item) => (
                <li key={item.id}>{item.content}</li>
              ))}
            </ul>
          )}
        </div>
        {systemPrompt !== undefined && (
          <details className="details">
            <summary>What the model received as instructions</summary>
            <div className="details-body">
              <CodeBlock title="system message" lang="text" code={systemPrompt} />
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
