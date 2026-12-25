import { ConflictError, NotFoundError, createId } from "@assistkit/server";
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
  Scope,
  StoredMessage,
  UpdateConversationPatch,
} from "@assistkit/server";
import {
  assertId,
  assertScope,
  buildConversation,
  buildFact,
  buildMessage,
  clampLimit,
  decodeCursor,
  DEFAULT_MAX_FACTS,
  encodeCursor,
  guard,
  prepareMessages,
  sqlIdentifier,
  storageError,
  toJson,
  withMetadata,
} from "./shared.js";

type MongoDocument = Record<string, unknown>;
type SortSpec = Record<string, 1 | -1>;

/** The part of a `mongodb` driver `Collection` the store uses. */
export interface MongoCollectionLike {
  insertOne(document: MongoDocument): Promise<unknown>;
  insertMany(documents: MongoDocument[], options?: { ordered?: boolean }): Promise<unknown>;
  findOne(filter: MongoDocument, options?: { projection?: MongoDocument }): Promise<MongoDocument | null>;
  find(filter: MongoDocument, options?: { sort?: SortSpec; limit?: number; skip?: number; projection?: MongoDocument }): { toArray(): Promise<MongoDocument[]> };
  findOneAndUpdate(filter: MongoDocument, update: MongoDocument, options: { returnDocument: "before" | "after"; projection?: MongoDocument }): Promise<MongoDocument | null>;
  deleteOne(filter: MongoDocument): Promise<{ deletedCount: number }>;
  deleteMany(filter: MongoDocument): Promise<{ deletedCount: number }>;
  createIndex(keys: SortSpec, options?: { unique?: boolean; name?: string }): Promise<string>;
}

/** A `mongodb` driver `Db`. */
export interface MongoDatabaseLike {
  collection(name: string): MongoCollectionLike;
}

export interface MongoStoreOptions {
  /** A database from a connected `MongoClient`. The store never closes the client. */
  readonly db: MongoDatabaseLike;
  /** Collection name prefix. Default "assistkit_". */
  readonly collectionPrefix?: string | undefined;
  /** Create indexes in `initialize()` (idempotent). Default true. */
  readonly createIndexes?: boolean | undefined;
  readonly maxFactsPerScope?: number | undefined;
}

const CONVERSATION_PROJECTION = { _id: 0, id: 1, title: 1, metadata: 1, summary: 1, pending: 1, lastSeq: 1, createdAt: 1, updatedAt: 1 };

function isDuplicateKey(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;
}

function toRecord(scope: Scope, document: MongoDocument): ConversationRecord {
  return buildConversation(scope, {
    id: String(document["id"]),
    title: document["title"],
    metadata: document["metadata"],
    summary: document["summary"],
    pending: document["pending"],
    lastSeq: document["lastSeq"],
    createdAt: document["createdAt"],
    updatedAt: document["updatedAt"],
  });
}

function toMessage(document: MongoDocument): StoredMessage {
  return buildMessage({
    seq: Number(document["seq"]),
    id: String(document["id"]),
    role: String(document["role"]),
    content: String(document["content"]),
    createdAt: document["createdAt"],
    extras: document["extras"],
  });
}

function toFact(document: MongoDocument): MemoryFact {
  return buildFact({ id: String(document["id"]), content: String(document["content"]), metadata: document["metadata"], createdAt: document["createdAt"] });
}

/**
 * Conversation and long-term memory store on MongoDB. JSON-valued fields are stored as strings, so
 * user metadata keys (such as `$where` or dotted names) are never interpreted by the database.
 *
 * Appends reserve a range of sequence numbers on the conversation document atomically, then insert
 * the messages. Concurrent appends never share a sequence number; an insert that fails after the
 * reservation leaves a gap in the numbering.
 */
export class MongoStore implements ConversationStore, MemoryStore {
  readonly #conversations: MongoCollectionLike;
  readonly #messages: MongoCollectionLike;
  readonly #facts: MongoCollectionLike;
  readonly #options: MongoStoreOptions;
  readonly #maxFacts: number;

  constructor(options: MongoStoreOptions) {
    const prefix = sqlIdentifier(options.collectionPrefix ?? "assistkit_", "collectionPrefix");
    this.#conversations = options.db.collection(`${prefix}conversations`);
    this.#messages = options.db.collection(`${prefix}messages`);
    this.#facts = options.db.collection(`${prefix}facts`);
    this.#options = options;
    this.#maxFacts = options.maxFactsPerScope ?? DEFAULT_MAX_FACTS;
  }

  async initialize(): Promise<void> {
    if (this.#options.createIndexes === false) return;
    await guard("initialize", async () => {
      await this.#conversations.createIndex({ tenantId: 1, userId: 1, id: 1 }, { unique: true, name: "scope_id" });
      await this.#conversations.createIndex({ tenantId: 1, userId: 1, updatedAt: -1, id: -1 }, { name: "scope_recent" });
      await this.#messages.createIndex({ conversation: 1, seq: 1 }, { unique: true, name: "conversation_seq" });
      await this.#facts.createIndex({ tenantId: 1, userId: 1, id: 1 }, { unique: true, name: "scope_id" });
      await this.#facts.createIndex({ tenantId: 1, userId: 1, createdAt: -1, _id: -1 }, { name: "scope_recent" });
    });
  }

  #filter(scope: Scope, id: string): MongoDocument {
    return { tenantId: scope.tenantId, userId: scope.userId, id };
  }

  async createConversation(scope: Scope, input: CreateConversationInput = {}): Promise<ConversationRecord> {
    assertScope(scope);
    const id = input.id ?? createId("conv");
    assertId(id);
    const now = new Date();
    const document: MongoDocument = {
      ...this.#filter(scope, id),
      lastSeq: 0,
      createdAt: now,
      updatedAt: now,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.metadata !== undefined ? { metadata: toJson(input.metadata) } : {}),
    };
    try {
      await this.#conversations.insertOne({ ...document });
    } catch (error) {
      if (isDuplicateKey(error)) throw new ConflictError(`Conversation ${id} already exists.`);
      throw storageError("createConversation", error);
    }
    return toRecord(scope, document);
  }

  async getConversation(scope: Scope, id: string): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    const document = await guard("getConversation", () => this.#conversations.findOne(this.#filter(scope, id), { projection: CONVERSATION_PROJECTION }));
    return document ? toRecord(scope, document) : null;
  }

  async listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>> {
    assertScope(scope);
    const limit = clampLimit(options.limit);
    const cursor = decodeCursor(options.cursor);
    const filter: MongoDocument = { tenantId: scope.tenantId, userId: scope.userId };
    if (cursor) {
      const updatedAt = new Date(cursor.updatedAt);
      filter["$or"] = [{ updatedAt: { $lt: updatedAt } }, { updatedAt, id: { $lt: cursor.id } }];
    }
    const documents = await guard("listConversations", () =>
      this.#conversations.find(filter, { sort: { updatedAt: -1, id: -1 }, limit: limit + 1, projection: CONVERSATION_PROJECTION }).toArray(),
    );
    const items = documents.slice(0, limit).map((document) => toRecord(scope, document));
    const last = items.at(-1);
    return documents.length > limit && last ? { items, nextCursor: encodeCursor({ updatedAt: last.updatedAt, id: last.id }) } : { items };
  }

  async updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    const set: MongoDocument = {};
    const unset: MongoDocument = {};
    if (patch.title !== undefined) set["title"] = patch.title;
    if (patch.metadata !== undefined) set["metadata"] = toJson(patch.metadata);
    for (const field of ["summary", "pending"] as const) {
      const value = patch[field];
      if (value === null) unset[field] = "";
      else if (value !== undefined) set[field] = JSON.stringify(value);
    }
    const update: MongoDocument = { $max: { updatedAt: new Date() } };
    if (Object.keys(set).length > 0) update["$set"] = set;
    if (Object.keys(unset).length > 0) update["$unset"] = unset;
    const document = await guard("updateConversation", () =>
      this.#conversations.findOneAndUpdate(this.#filter(scope, id), update, { returnDocument: "after", projection: CONVERSATION_PROJECTION }),
    );
    return document ? toRecord(scope, document) : null;
  }

  async deleteConversation(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    return guard("deleteConversation", async () => {
      const document = await this.#conversations.findOne(this.#filter(scope, id), { projection: { _id: 1 } });
      if (!document) return false;
      const { deletedCount } = await this.#conversations.deleteOne({ _id: document["_id"] });
      // Messages reference this incarnation's _id, so a re-created conversation never sees them.
      await this.#messages.deleteMany({ conversation: document["_id"] });
      return deletedCount > 0;
    });
  }

  async appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const now = new Date();
    const prepared = prepareMessages(messages, now.toISOString());
    const conversation = await guard("appendMessages", () =>
      this.#conversations.findOneAndUpdate(
        this.#filter(scope, id),
        { $inc: { lastSeq: prepared.length }, $max: { updatedAt: now } },
        { returnDocument: "after", projection: { _id: 1, lastSeq: 1 } },
      ),
    );
    if (!conversation) throw new NotFoundError(`Conversation ${id} was not found.`);
    if (prepared.length === 0) return [];
    const first = Number(conversation["lastSeq"]) - prepared.length + 1;
    const documents = prepared.map((message, index) => ({
      conversation: conversation["_id"],
      tenantId: scope.tenantId,
      userId: scope.userId,
      seq: first + index,
      id: message.id,
      role: message.role,
      content: message.content,
      extras: toJson(message.extras),
      createdAt: new Date(message.createdAt),
    }));
    await guard("appendMessages", () => this.#messages.insertMany(documents.map((document) => ({ ...document })), { ordered: true }));
    return documents.map(toMessage);
  }

  async getMessages(scope: Scope, id: string, options: GetMessagesOptions = {}): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    return guard("getMessages", async () => {
      const conversation = await this.#conversations.findOne(this.#filter(scope, id), { projection: { _id: 1 } });
      if (!conversation) return [];
      const filter = { conversation: conversation["_id"], tenantId: scope.tenantId, userId: scope.userId, seq: { $gt: options.afterSeq ?? 0 } };
      const projection = { _id: 0, conversation: 0 };
      if (options.limit === undefined) return (await this.#messages.find(filter, { sort: { seq: 1 }, projection }).toArray()).map(toMessage);
      const limit = Math.max(0, Math.trunc(options.limit));
      if (limit === 0) return [];
      return (await this.#messages.find(filter, { sort: { seq: -1 }, limit, projection }).toArray()).map(toMessage).reverse();
    });
  }

  async updateMessages(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void> {
    assertScope(scope);
    assertId(id);
    if (updates.length === 0) return;
    await guard("updateMessages", async () => {
      const conversation = await this.#conversations.findOne(this.#filter(scope, id), { projection: { _id: 1 } });
      if (!conversation) return;
      for (const { seq, content, metadata } of updates) {
        const filter = { conversation: conversation["_id"], tenantId: scope.tenantId, userId: scope.userId, seq };
        const message = await this.#messages.findOne(filter, { projection: { _id: 0, extras: 1 } });
        if (message) await this.#messages.findOneAndUpdate(filter, { $set: { content, extras: withMetadata(message["extras"], metadata) } }, { returnDocument: "after", projection: { seq: 1 } });
      }
    });
  }

  async clearMessages(scope: Scope, id: string): Promise<void> {
    assertScope(scope);
    assertId(id);
    await guard("clearMessages", async () => {
      const conversation = await this.#conversations.findOneAndUpdate(
        this.#filter(scope, id),
        { $unset: { summary: "", pending: "" }, $max: { updatedAt: new Date() } },
        { returnDocument: "after", projection: { _id: 1, lastSeq: 1 } },
      );
      if (!conversation) return;
      // Bounded by lastSeq so messages appended concurrently after the clear survive it.
      await this.#messages.deleteMany({ conversation: conversation["_id"], seq: { $lte: Number(conversation["lastSeq"]) } });
    });
  }

  async addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact> {
    assertScope(scope);
    const document: MongoDocument = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      id: createId("fact"),
      content: fact.content,
      createdAt: new Date(),
      ...(fact.metadata !== undefined ? { metadata: toJson(fact.metadata) } : {}),
    };
    return guard("addFact", async () => {
      await this.#facts.insertOne({ ...document });
      const overflow = await this.#facts
        .find({ tenantId: scope.tenantId, userId: scope.userId }, { sort: { createdAt: -1, _id: -1 }, skip: this.#maxFacts, projection: { _id: 1 } })
        .toArray();
      if (overflow.length > 0) await this.#facts.deleteMany({ _id: { $in: overflow.map((entry) => entry["_id"]) } });
      return toFact(document);
    });
  }

  async listFacts(scope: Scope, options: { readonly limit?: number | undefined } = {}): Promise<MemoryFact[]> {
    assertScope(scope);
    if (options.limit !== undefined && options.limit <= 0) return [];
    const limit = options.limit !== undefined ? Math.trunc(options.limit) : undefined;
    const documents = await guard("listFacts", () =>
      this.#facts
        .find({ tenantId: scope.tenantId, userId: scope.userId }, { sort: { createdAt: -1, _id: -1 }, ...(limit !== undefined ? { limit } : {}), projection: { _id: 0 } })
        .toArray(),
    );
    return documents.map(toFact);
  }

  async deleteFact(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    const { deletedCount } = await guard("deleteFact", () => this.#facts.deleteOne({ tenantId: scope.tenantId, userId: scope.userId, id }));
    return deletedCount > 0;
  }

  async clearFacts(scope: Scope): Promise<void> {
    assertScope(scope);
    await guard("clearFacts", () => this.#facts.deleteMany({ tenantId: scope.tenantId, userId: scope.userId }));
  }
}

export function mongoStore(options: MongoStoreOptions): MongoStore {
  return new MongoStore(options);
}
