import { ConflictError, createId, NotFoundError } from "@assistkit/core";
import type { Scope } from "../scope.js";
import type {
  ConversationRecord,
  ConversationStore,
  CreateConversationInput,
  GetMessagesOptions,
  ListOptions,
  MemoryFact,
  MemoryStore,
  MessageUpdate,
  NewMessage,
  Page,
  StoredMessage,
  UpdateConversationPatch,
} from "./types.js";

export interface InMemoryStoreOptions {
  /** Upper bound on conversations across all scopes; least recently updated are evicted. Default 10,000. */
  readonly maxConversations?: number | undefined;
  /** Oldest messages beyond this count are dropped from a conversation. Default 500. */
  readonly maxMessagesPerConversation?: number | undefined;
  /** Conversations not updated for this long are treated as deleted. Default: no expiry. */
  readonly ttlMs?: number | undefined;
  /** Upper bound on facts per scope; oldest are dropped. Default 200. */
  readonly maxFactsPerScope?: number | undefined;
  /** Upper bound on scopes holding facts; least recently written are evicted. Default 10,000. */
  readonly maxFactScopes?: number | undefined;
  /** Injected clock for tests. */
  readonly now?: (() => number) | undefined;
}

interface Entry {
  record: ConversationRecord;
  messages: StoredMessage[];
}

const SEP = "\u0000";

function scopeKey(scope: Scope): string {
  return `${scope.tenantId}${SEP}${scope.userId}`;
}

function conversationKey(scope: Scope, id: string): string {
  return `${scopeKey(scope)}${SEP}${id}`;
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const value = Number(Buffer.from(cursor, "base64url").toString("utf8"));
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

/**
 * Bounded in-process store for conversations and long-term facts. Suitable for development,
 * tests and single-instance deployments; state is lost on restart and not shared between
 * instances. Expiry is evaluated lazily on access, so no timers run in the background.
 */
export class InMemoryStore implements ConversationStore, MemoryStore {
  readonly #conversations = new Map<string, Entry>();
  readonly #facts = new Map<string, MemoryFact[]>();
  readonly #maxConversations: number;
  readonly #maxMessages: number;
  readonly #ttlMs: number | undefined;
  readonly #maxFacts: number;
  readonly #maxFactScopes: number;
  readonly #now: () => number;

  constructor(options: InMemoryStoreOptions = {}) {
    this.#maxConversations = options.maxConversations ?? 10_000;
    this.#maxMessages = options.maxMessagesPerConversation ?? 500;
    this.#ttlMs = options.ttlMs;
    this.#maxFacts = options.maxFactsPerScope ?? 200;
    this.#maxFactScopes = options.maxFactScopes ?? 10_000;
    this.#now = options.now ?? Date.now;
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  #live(key: string): Entry | undefined {
    const entry = this.#conversations.get(key);
    if (!entry) return undefined;
    if (this.#ttlMs !== undefined && this.#now() - Date.parse(entry.record.updatedAt) > this.#ttlMs) {
      this.#conversations.delete(key);
      return undefined;
    }
    return entry;
  }

  #touch(key: string, entry: Entry): void {
    // Map preserves insertion order; re-inserting moves the entry to the most-recent end.
    this.#conversations.delete(key);
    this.#conversations.set(key, entry);
    while (this.#conversations.size > this.#maxConversations) {
      const oldest = this.#conversations.keys().next();
      if (oldest.done === true) break;
      this.#conversations.delete(oldest.value);
    }
  }

  createConversation(scope: Scope, input: CreateConversationInput = {}): Promise<ConversationRecord> {
    const id = input.id ?? createId("conv");
    const key = conversationKey(scope, id);
    if (this.#live(key)) return Promise.reject(new ConflictError(`Conversation ${id} already exists.`));
    const now = this.#iso();
    const record: ConversationRecord = {
      id,
      tenantId: scope.tenantId,
      userId: scope.userId,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.metadata !== undefined ? { metadata: clone(input.metadata) } : {}),
      createdAt: now,
      updatedAt: now,
      lastSeq: 0,
    };
    this.#touch(key, { record, messages: [] });
    return Promise.resolve(clone(record));
  }

  getConversation(scope: Scope, id: string): Promise<ConversationRecord | null> {
    const entry = this.#live(conversationKey(scope, id));
    return Promise.resolve(entry ? clone(entry.record) : null);
  }

  listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>> {
    const prefix = `${scopeKey(scope)}${SEP}`;
    const records: ConversationRecord[] = [];
    for (const key of [...this.#conversations.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const entry = this.#live(key);
      if (entry) records.push(entry.record);
    }
    records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    const offset = decodeCursor(options.cursor);
    const items = records.slice(offset, offset + options.limit).map(clone);
    const nextOffset = offset + items.length;
    return Promise.resolve(nextOffset < records.length ? { items, nextCursor: encodeCursor(nextOffset) } : { items });
  }

  updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null> {
    const key = conversationKey(scope, id);
    const entry = this.#live(key);
    if (!entry) return Promise.resolve(null);
    const { summary, pending, ...rest } = entry.record;
    const next: ConversationRecord = {
      ...rest,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.metadata !== undefined ? { metadata: clone(patch.metadata) } : {}),
      ...(patch.summary === undefined ? (summary ? { summary } : {}) : patch.summary === null ? {} : { summary: clone(patch.summary) }),
      ...(patch.pending === undefined ? (pending ? { pending } : {}) : patch.pending === null ? {} : { pending: clone(patch.pending) }),
      updatedAt: this.#iso(),
    };
    entry.record = next;
    this.#touch(key, entry);
    return Promise.resolve(clone(next));
  }

  deleteConversation(scope: Scope, id: string): Promise<boolean> {
    const key = conversationKey(scope, id);
    const existed = this.#live(key) !== undefined;
    this.#conversations.delete(key);
    return Promise.resolve(existed);
  }

  appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]> {
    const key = conversationKey(scope, id);
    const entry = this.#live(key);
    if (!entry) return Promise.reject(new NotFoundError(`Conversation ${id} was not found.`));
    let seq = entry.record.lastSeq;
    const now = this.#iso();
    const stored = messages.map((message): StoredMessage => {
      seq += 1;
      return { ...clone(message), id: message.id ?? createId("msg"), createdAt: message.createdAt ?? now, seq };
    });
    entry.messages.push(...stored);
    if (entry.messages.length > this.#maxMessages) entry.messages.splice(0, entry.messages.length - this.#maxMessages);
    entry.record = { ...entry.record, lastSeq: seq, updatedAt: now };
    this.#touch(key, entry);
    return Promise.resolve(stored.map(clone));
  }

  getMessages(scope: Scope, id: string, options: GetMessagesOptions = {}): Promise<StoredMessage[]> {
    const entry = this.#live(conversationKey(scope, id));
    if (!entry) return Promise.resolve([]);
    const afterSeq = options.afterSeq ?? 0;
    const filtered = entry.messages.filter((message) => message.seq > afterSeq);
    const limited = options.limit !== undefined ? filtered.slice(Math.max(0, filtered.length - options.limit)) : filtered;
    return Promise.resolve(limited.map(clone));
  }

  updateMessages(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void> {
    const entry = this.#live(conversationKey(scope, id));
    if (entry) {
      const bySeq = new Map(updates.map((update) => [update.seq, update]));
      entry.messages = entry.messages.map((message) => {
        const update = bySeq.get(message.seq);
        if (!update) return message;
        const { metadata: _previous, ...rest } = message;
        return { ...rest, content: update.content, ...(update.metadata !== undefined ? { metadata: clone(update.metadata) } : {}) };
      });
    }
    return Promise.resolve();
  }

  clearMessages(scope: Scope, id: string): Promise<void> {
    const key = conversationKey(scope, id);
    const entry = this.#live(key);
    if (entry) {
      entry.messages = [];
      const { summary: _summary, pending: _pending, ...rest } = entry.record;
      entry.record = { ...rest, updatedAt: this.#iso() };
    }
    return Promise.resolve();
  }

  addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact> {
    const key = scopeKey(scope);
    const facts = this.#facts.get(key) ?? [];
    const stored: MemoryFact = {
      id: createId("fact"),
      content: fact.content,
      createdAt: this.#iso(),
      ...(fact.metadata !== undefined ? { metadata: clone(fact.metadata) } : {}),
    };
    facts.push(stored);
    if (facts.length > this.#maxFacts) facts.splice(0, facts.length - this.#maxFacts);
    this.#facts.delete(key);
    this.#facts.set(key, facts);
    while (this.#facts.size > this.#maxFactScopes) {
      const oldest = this.#facts.keys().next();
      if (oldest.done === true) break;
      this.#facts.delete(oldest.value);
    }
    return Promise.resolve(clone(stored));
  }

  listFacts(scope: Scope, options: { readonly limit?: number | undefined } = {}): Promise<MemoryFact[]> {
    const facts = [...(this.#facts.get(scopeKey(scope)) ?? [])].reverse();
    return Promise.resolve((options.limit !== undefined ? facts.slice(0, options.limit) : facts).map(clone));
  }

  deleteFact(scope: Scope, id: string): Promise<boolean> {
    const facts = this.#facts.get(scopeKey(scope));
    if (!facts) return Promise.resolve(false);
    const index = facts.findIndex((fact) => fact.id === id);
    if (index === -1) return Promise.resolve(false);
    facts.splice(index, 1);
    return Promise.resolve(true);
  }

  clearFacts(scope: Scope): Promise<void> {
    this.#facts.delete(scopeKey(scope));
    return Promise.resolve();
  }
}

export function createInMemoryStore(options?: InMemoryStoreOptions): InMemoryStore {
  return new InMemoryStore(options);
}
