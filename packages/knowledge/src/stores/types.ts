import type { ConversationNamespace, DocumentRecord } from "@assistkit/server";

/** Predefined documents. Without a tenant, every tenant sees them. */
export interface SharedNamespace {
  readonly kind: "shared";
  readonly tenantId?: string | undefined;
}

export type KnowledgeNamespace = SharedNamespace | ConversationNamespace;

export interface StoredDocument extends DocumentRecord {
  /** Embedding model of its passages. Vectors of different models cannot be compared. */
  readonly model: string;
  /** Hash of everything the index depends on (predefined documents only). */
  readonly hash?: string | undefined;
}

export interface StoredPassage {
  readonly ordinal: number;
  readonly text: string;
  readonly location?: string | undefined;
}

export interface NewPassage extends StoredPassage {
  readonly embedding: readonly number[];
}

export interface SearchQuery {
  /** Only these namespaces are searched. */
  readonly namespaces: readonly KnowledgeNamespace[];
  readonly embedding: readonly number[];
  readonly model: string;
  readonly limit: number;
}

export interface TermQuery extends SearchQuery {
  /** Codes and numbers from the question, for example "KX-4471". Text from users: never use it as a pattern. */
  readonly terms: readonly string[];
}

export interface SearchHit extends StoredPassage {
  readonly document: StoredDocument;
  /** Cosine similarity, -1 to 1. */
  readonly score: number;
}

/** Told which documents a store dropped on its own, to stay within its limits. Must not throw. */
export type EvictionListener = (namespace: ConversationNamespace, documentIds: readonly string[]) => void;

/**
 * Storage for documents, passages and vectors. Every method is confined to the namespaces it is given:
 * a document id from another namespace must behave like one that does not exist. Run
 * `knowledgeStoreContract` from `@assistkit/knowledge/testing` against any implementation.
 */
export interface KnowledgeStore {
  /** Prepares storage for vectors of this size. */
  initialize?(options: { readonly dimensions: number }): Promise<void>;
  close?(): Promise<void>;
  /** For stores that drop uploads on their own: calls the listener each time, so that kept files are deleted too. */
  onEvict?(listener: EvictionListener): void;
  /** Adds or replaces a document atomically: readers see the old or the new version, never a mix. */
  putDocument(namespace: KnowledgeNamespace, document: StoredDocument, passages: readonly NewPassage[]): Promise<void>;
  getDocument(namespace: KnowledgeNamespace, id: string): Promise<StoredDocument | null>;
  /** Oldest first. */
  listDocuments(namespace: KnowledgeNamespace): Promise<StoredDocument[]>;
  /** Predefined documents of all tenants, for synchronising. */
  listShared(): Promise<{ readonly namespace: SharedNamespace; readonly document: StoredDocument }[]>;
  deleteDocument(namespace: KnowledgeNamespace, id: string): Promise<boolean>;
  /** Deletes every document in the namespace. */
  deleteNamespace(namespace: KnowledgeNamespace): Promise<void>;
  /** Passages with `ordinal >= from`, in order. */
  getPassages(namespace: KnowledgeNamespace, id: string, options: { readonly from: number; readonly limit: number }): Promise<StoredPassage[]>;
  /** Best matches first. Ignores documents indexed with another model. */
  search(query: SearchQuery): Promise<SearchHit[]>;
  /**
   * Passages that contain at least one of the terms, ignoring case: those with the most different terms
   * first, then by similarity. Optional: without it, exact codes are only found by similarity.
   */
  searchTerms?(query: TermQuery): Promise<SearchHit[]>;
}
