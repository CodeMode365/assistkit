import type { Logger } from "../logger.js";
import type { Principal } from "../scope.js";

/** Documents one user attached to one conversation. Never visible to anyone else. */
export interface ConversationNamespace {
  readonly kind: "conversation";
  readonly tenantId: string;
  readonly userId: string;
  readonly conversationId: string;
}

/** Whose documents a query may see: shared documents of the tenant, plus one conversation's uploads. */
export interface KnowledgeScope {
  readonly tenantId: string;
  readonly conversation?: ConversationNamespace | undefined;
}

export interface DocumentRecord {
  readonly id: string;
  readonly name: string;
  /** Detected from the content, e.g. "pdf". */
  readonly format: string;
  readonly bytes: number;
  readonly createdAt: string;
  readonly url?: string | undefined;
}

export interface DocumentPassage {
  readonly documentId: string;
  readonly documentName: string;
  /** Position within the document, from 0. */
  readonly ordinal: number;
  readonly text: string;
  /** Where in the document, e.g. "Page 3". */
  readonly location?: string | undefined;
  readonly url?: string | undefined;
  /** Similarity to the query (search only). Comparable only within one embedding model. */
  readonly score?: number | undefined;
}

export interface DocumentReadResult {
  readonly document: DocumentRecord;
  readonly passages: readonly DocumentPassage[];
  /** Ordinal to continue from, or undefined at the end of the document. */
  readonly next?: number | undefined;
}

export interface DocumentUpload {
  readonly name: string;
  readonly data: Uint8Array;
  readonly signal?: AbortSignal | undefined;
}

/** An uploaded file, as the user sent it. */
export interface DocumentFile {
  readonly document: DocumentRecord;
  readonly data: Uint8Array;
}

export interface UploadPolicy {
  /** Whether new files are accepted now. Asked for every upload and every `/config` request. Default: yes. */
  enabled?(): boolean | Promise<boolean>;
  /** Uploads per user within a time window, counted by this process. Default: no limit. */
  readonly rateLimit?: { readonly max: number; readonly windowMs: number } | undefined;
  readonly maxFileBytes: number;
  /** Documents per conversation. */
  readonly maxDocuments: number;
  /** Uploads read and indexed at the same time, over all users of this process. Default: no limit. */
  readonly maxConcurrent?: number | undefined;
  /** File extensions with a leading dot. */
  readonly accept: readonly string[];
  /** Longest time a file may take to arrive. Default 60000. */
  readonly readTimeoutMs?: number | undefined;
  /** Return false to refuse a user (403). Runs before the file is read. */
  authorize?(principal: Principal): boolean | Promise<boolean>;
}

/**
 * Searchable documents. Implemented by `createKnowledge()` in `@assistkit/knowledge`; the runtime
 * only depends on this interface.
 */
export interface KnowledgeBase {
  /** Undefined when documents cannot be uploaded at all. */
  readonly uploads: UploadPolicy | undefined;
  /** Instruct the model to answer only what the documents support. */
  readonly onlyFromDocuments: boolean;
  /** Called by `assistant.initialize()`. The signal is aborted when the assistant shuts down in the meantime. */
  initialize?(options: { readonly logger: Logger; readonly signal?: AbortSignal | undefined }): Promise<void>;
  /** Called by `assistant.shutdown()`. */
  close?(): Promise<void>;
  /** Most relevant passages first. */
  search(scope: KnowledgeScope, query: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<readonly DocumentPassage[]>;
  /** Reads a document in order, from passage `from`. Null when it does not exist in this scope. */
  read(scope: KnowledgeScope, documentId: string, options: { readonly from: number; readonly maxChars: number }): Promise<DocumentReadResult | null>;
  /** Parses, indexes and stores an upload. Throws ValidationError when the file cannot be read. */
  addDocument(namespace: ConversationNamespace, upload: DocumentUpload): Promise<DocumentRecord>;
  /** Oldest first. */
  listDocuments(namespace: ConversationNamespace): Promise<readonly DocumentRecord[]>;
  deleteDocument(namespace: ConversationNamespace, documentId: string): Promise<boolean>;
  deleteConversation(namespace: ConversationNamespace): Promise<void>;
  /** The original file. Null when the document does not exist, or its file was not kept. */
  getFile?(namespace: ConversationNamespace, documentId: string): Promise<DocumentFile | null>;
}

export function isKnowledgeBase(value: unknown): value is KnowledgeBase {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["search", "read", "addDocument", "listDocuments", "deleteDocument", "deleteConversation"].every((key) => typeof candidate[key] === "function");
}
