import { PayloadTooLargeError } from "@assistkit/server";
import type { ConversationNamespace } from "@assistkit/server";
import type { EvictionListener, KnowledgeNamespace, KnowledgeStore, NewPassage, SearchHit, SearchQuery, SharedNamespace, StoredDocument, StoredPassage, TermQuery } from "./types.js";

export interface InMemoryKnowledgeStoreOptions {
  /**
   * Upper bound on passages from uploads, across all conversations. Above it, the user who holds the most
   * loses the least recently used conversation's documents. Default 20,000. Predefined documents are not limited.
   */
  readonly maxUploadedPassages?: number | undefined;
  /**
   * Upper bound on one user's share of them. Above it, documents of that user's least recently used
   * conversations are dropped, and a conversation that needs more on its own is refused. Default: a quarter
   * of `maxUploadedPassages`.
   */
  readonly maxPassagesPerUser?: number | undefined;
}

interface Entry {
  readonly document: StoredDocument;
  readonly passages: readonly StoredPassage[];
  /** Unit vectors, so similarity is a dot product. */
  readonly vectors: readonly Float32Array[];
}

function keyOf(namespace: KnowledgeNamespace): string {
  return namespace.kind === "shared"
    ? JSON.stringify(["shared", namespace.tenantId ?? null])
    : JSON.stringify(["conversation", namespace.tenantId, namespace.userId, namespace.conversationId]);
}

type Space<N extends KnowledgeNamespace = KnowledgeNamespace> = { readonly namespace: N; readonly documents: Map<string, Entry> };

const ownerOf = (namespace: ConversationNamespace): string => JSON.stringify([namespace.tenantId, namespace.userId]);
const sizeOf = (documents: ReadonlyMap<string, Entry>): number => [...documents.values()].reduce((sum, entry) => sum + entry.passages.length, 0);

function isUpload(entry: [string, Space]): entry is [string, Space<ConversationNamespace>] {
  return entry[1].namespace.kind === "conversation";
}

function unit(vector: readonly number[]): Float32Array {
  const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return Float32Array.from(vector, (value) => value / length);
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += (a[index] ?? 0) * (b[index] ?? 0);
  return sum;
}

/**
 * Bounded in-process store that compares the query with every passage. For development, tests and small
 * sets on one server. Everything is lost on restart, predefined documents are embedded again on start, and
 * with many users the oldest uploads are dropped to stay within the limits.
 */
export class InMemoryKnowledgeStore implements KnowledgeStore {
  readonly #spaces = new Map<string, Space>();
  /** Passages of uploads: in total, and by owner. */
  #uploaded = 0;
  readonly #owned = new Map<string, number>();
  readonly #listeners: EvictionListener[] = [];
  readonly #maxUploaded: number;
  readonly #maxPerUser: number;

  constructor(options: InMemoryKnowledgeStoreOptions = {}) {
    this.#maxUploaded = options.maxUploadedPassages ?? 20_000;
    this.#maxPerUser = Math.min(options.maxPassagesPerUser ?? Math.ceil(this.#maxUploaded / 4), this.#maxUploaded);
  }

  #count(namespace: KnowledgeNamespace, passages: number): void {
    if (namespace.kind !== "conversation") return;
    const owner = ownerOf(namespace);
    const owned = (this.#owned.get(owner) ?? 0) + passages;
    this.#uploaded += passages;
    if (owned > 0) this.#owned.set(owner, owned);
    else this.#owned.delete(owner);
  }

  /** The namespace's documents. Using a conversation makes it the most recently used. */
  #documents(namespace: KnowledgeNamespace): Map<string, Entry> | undefined {
    const key = keyOf(namespace);
    const space = this.#spaces.get(key);
    if (space) {
      this.#spaces.delete(key);
      this.#spaces.set(key, space);
    }
    return space?.documents;
  }

  putDocument(namespace: KnowledgeNamespace, document: StoredDocument, passages: readonly NewPassage[]): Promise<void> {
    let documents = this.#documents(namespace);
    if (namespace.kind === "conversation") {
      const others = documents ? sizeOf(documents) - (documents.get(document.id)?.passages.length ?? 0) : 0;
      if (others + passages.length > this.#maxPerUser) {
        const message = others === 0 ? "The document is too large to store." : "This conversation's documents are too large together. Remove one first.";
        return Promise.reject(new PayloadTooLargeError(message));
      }
    }
    if (!documents) {
      documents = new Map();
      this.#spaces.set(keyOf(namespace), { namespace, documents });
    }
    this.#count(namespace, passages.length - (documents.get(document.id)?.passages.length ?? 0));
    documents.set(document.id, {
      document: { ...document },
      passages: passages.map(({ ordinal, text, location }) => ({ ordinal, text, ...(location !== undefined ? { location } : {}) })),
      vectors: passages.map((passage) => unit(passage.embedding)),
    });
    if (namespace.kind === "conversation") this.#evict(keyOf(namespace), ownerOf(namespace));
    return Promise.resolve();
  }

  onEvict(listener: EvictionListener): void {
    this.#listeners.push(listener);
  }

  /** Makes room, never by dropping the conversation just written. One pass over the store, however much is dropped. */
  #evict(current: string, writer: string): void {
    if (this.#uploaded <= this.#maxUploaded && (this.#owned.get(writer) ?? 0) <= this.#maxPerUser) return;
    interface Owner {
      readonly id: string;
      size: number;
      /** Conversations that may be dropped, least recently used first. */
      readonly spaces: { readonly key: string; readonly size: number }[];
      next: number;
    }
    const owners = new Map<string, Owner>();
    for (const [key, { namespace, documents }] of [...this.#spaces].filter(isUpload)) {
      const id = ownerOf(namespace);
      const owner = owners.get(id) ?? { id, size: 0, spaces: [], next: 0 };
      owners.set(id, owner);
      const size = sizeOf(documents);
      owner.size += size;
      if (key !== current) owner.spaces.push({ key, size });
    }
    /** Drops the owner's oldest conversation. False when there is none left. */
    const drop = (owner: Owner): boolean => {
      const space = owner.spaces[owner.next];
      if (!space) return false;
      owner.next += 1;
      owner.size -= space.size;
      this.#drop(space.key);
      return true;
    };
    const own = owners.get(writer);
    while (own && own.size > this.#maxPerUser && drop(own));
    if (this.#uploaded <= this.#maxUploaded) return;
    // Owners by size. Sizes only shrink from here, so the largest is found by counting down once.
    const bySize = new Map<number, Set<Owner>>();
    const file = (owner: Owner): void => {
      if (owner.next >= owner.spaces.length) return;
      const group = bySize.get(owner.size) ?? new Set();
      bySize.set(owner.size, group.add(owner));
    };
    for (const owner of owners.values()) file(owner);
    for (let size = [...bySize.keys()].reduce((most, value) => Math.max(most, value), 0); size > 0; size -= 1) {
      const group = bySize.get(size) ?? new Set();
      while (group.size > 0) {
        if (this.#uploaded <= this.#maxUploaded) return;
        // The writer comes first among equals, so a new user does not push out others of the same size.
        const largest = own && group.has(own) ? own : group.values().next().value;
        if (!largest) break;
        group.delete(largest);
        drop(largest);
        file(largest);
      }
    }
  }

  #remove(key: string): Space | undefined {
    const space = this.#spaces.get(key);
    if (space) this.#count(space.namespace, -sizeOf(space.documents));
    this.#spaces.delete(key);
    return space;
  }

  #drop(key: string): void {
    const space = this.#remove(key);
    if (space?.namespace.kind !== "conversation") return;
    for (const listener of this.#listeners) listener(space.namespace, [...space.documents.keys()]);
  }

  getDocument(namespace: KnowledgeNamespace, id: string): Promise<StoredDocument | null> {
    return Promise.resolve(this.#documents(namespace)?.get(id)?.document ?? null);
  }

  listDocuments(namespace: KnowledgeNamespace): Promise<StoredDocument[]> {
    const documents = [...(this.#documents(namespace)?.values() ?? [])].map((entry) => entry.document);
    return Promise.resolve(documents.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }

  listShared(): Promise<{ namespace: SharedNamespace; document: StoredDocument }[]> {
    return Promise.resolve(
      [...this.#spaces.values()].flatMap(({ namespace, documents }) => (namespace.kind === "shared" ? [...documents.values()].map(({ document }) => ({ namespace, document })) : [])),
    );
  }

  deleteDocument(namespace: KnowledgeNamespace, id: string): Promise<boolean> {
    const documents = this.#documents(namespace);
    const passages = documents?.get(id)?.passages.length ?? 0;
    const deleted = documents?.delete(id) ?? false;
    this.#count(namespace, -passages);
    if (documents?.size === 0) this.#spaces.delete(keyOf(namespace));
    return Promise.resolve(deleted);
  }

  deleteNamespace(namespace: KnowledgeNamespace): Promise<void> {
    this.#remove(keyOf(namespace));
    return Promise.resolve();
  }

  getPassages(namespace: KnowledgeNamespace, id: string, options: { readonly from: number; readonly limit: number }): Promise<StoredPassage[]> {
    const passages = this.#documents(namespace)?.get(id)?.passages ?? [];
    return Promise.resolve(passages.filter((passage) => passage.ordinal >= options.from).slice(0, options.limit));
  }

  search(query: SearchQuery): Promise<SearchHit[]> {
    return Promise.resolve(this.#ranked(query).slice(0, query.limit));
  }

  searchTerms(query: TermQuery): Promise<SearchHit[]> {
    const terms = query.terms.map((term) => term.toLowerCase());
    const found = this.#ranked(query)
      .map((hit) => {
        const text = hit.text.toLowerCase();
        return { hit, matches: terms.filter((term) => text.includes(term)).length };
      })
      .filter(({ matches }) => matches > 0);
    // The sort is stable, so equal counts stay in order of similarity.
    return Promise.resolve(found.sort((a, b) => b.matches - a.matches).slice(0, query.limit).map(({ hit }) => hit));
  }

  #ranked(query: SearchQuery): SearchHit[] {
    const target = unit(query.embedding);
    const hits: SearchHit[] = [];
    for (const namespace of query.namespaces) {
      for (const { document, passages, vectors } of this.#documents(namespace)?.values() ?? []) {
        if (document.model !== query.model) continue;
        passages.forEach((passage, index) => {
          const vector = vectors[index];
          if (vector?.length === target.length) hits.push({ ...passage, document, score: dot(vector, target) });
        });
      }
    }
    return hits.sort((a, b) => b.score - a.score);
  }
}

export function createInMemoryKnowledgeStore(options?: InMemoryKnowledgeStoreOptions): InMemoryKnowledgeStore {
  return new InMemoryKnowledgeStore(options);
}
