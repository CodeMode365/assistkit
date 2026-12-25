import { createHash } from "node:crypto";
import { AssistantConfigurationError, ConflictError, NotFoundError, createId } from "@assistkit/server";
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
  parseJson,
  prepareMessages,
  storageError,
  toJson,
  withMetadata,
} from "./shared.js";

/** ioredis (`Redis` or `Cluster`): anything with `call(command, ...args)`. */
export interface IoRedisLike {
  call(command: string, ...args: (string | number)[]): Promise<unknown>;
}

/** node-redis (`createClient()`): anything with `sendCommand(args)`. */
export interface NodeRedisLike {
  sendCommand(args: string[]): Promise<unknown>;
}

export type RedisClientLike = IoRedisLike | NodeRedisLike;

export interface RedisStoreOptions {
  /** A connected ioredis or node-redis client. The store never closes it. */
  readonly client: RedisClientLike;
  /** Key prefix. Default "assistkit". */
  readonly keyPrefix?: string | undefined;
  /** Conversations (and their messages) expire after this many seconds without writes. Default: never. */
  readonly ttlSeconds?: number | undefined;
  /** Oldest messages beyond this count are dropped. Default 1000; 0 keeps everything. */
  readonly maxMessagesPerConversation?: number | undefined;
  readonly maxFactsPerScope?: number | undefined;
}

const FIELDS = ["id", "title", "metadata", "summary", "pending", "createdAt", "updatedAt", "lastSeq"] as const;

// Shared Lua helper: moves updatedAt forward only, keeps the per-user index in step and refreshes TTLs.
// KEYS[1] conversation hash, KEYS[2] message list, KEYS[3] per-user index;
// ARGV[1] id, ARGV[2] now (ISO), ARGV[3] now (ms), ARGV[4] ttl seconds (0 = none).
const TOUCH = `
local function touch()
  local previous = tonumber(redis.call('HGET', KEYS[1], 'updatedMs') or '0')
  local now = tonumber(ARGV[3])
  if now > previous then
    redis.call('HSET', KEYS[1], 'updatedAt', ARGV[2], 'updatedMs', ARGV[3])
    redis.call('ZADD', KEYS[3], now, ARGV[1])
  end
  local ttl = tonumber(ARGV[4])
  if ttl > 0 then
    redis.call('EXPIRE', KEYS[1], ttl)
    redis.call('EXPIRE', KEYS[2], ttl)
    redis.call('EXPIRE', KEYS[3], ttl)
    redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', '(' .. (now - ttl * 1000))
  end
end
`;

const SCRIPTS = {
  // ARGV[5..] field/value pairs.
  create: `${TOUCH}
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'createdAt', ARGV[2], 'lastSeq', 0, 'updatedMs', 0, unpack(ARGV, 5))
touch()
return 1`,
  // ARGV[5] number of field/value pairs to set, then the pairs, then fields to delete. Returns the fields.
  update: `${TOUCH}
if redis.call('EXISTS', KEYS[1]) == 0 then return false end
local setCount = tonumber(ARGV[5])
if setCount > 0 then redis.call('HSET', KEYS[1], unpack(ARGV, 6, 5 + setCount * 2)) end
if #ARGV > 5 + setCount * 2 then redis.call('HDEL', KEYS[1], unpack(ARGV, 6 + setCount * 2)) end
touch()
return redis.call('HMGET', KEYS[1], ${FIELDS.map((field) => `'${field}'`).join(", ")})`,
  // ARGV[5] max messages (0 = unbounded), ARGV[6..] message bodies (JSON objects without seq). Returns the first seq.
  append: `${TOUCH}
if redis.call('EXISTS', KEYS[1]) == 0 then return false end
local count = #ARGV - 5
local last = redis.call('HINCRBY', KEYS[1], 'lastSeq', count)
local first = last - count + 1
if count > 0 then
  local items = {}
  for index = 1, count do
    items[index] = '{"seq":' .. (first + index - 1) .. ',' .. string.sub(ARGV[5 + index], 2)
  end
  redis.call('RPUSH', KEYS[2], unpack(items))
  local max = tonumber(ARGV[5])
  if max > 0 then redis.call('LTRIM', KEYS[2], -max, -1) end
end
touch()
return first`,
  // The list holds a contiguous run of messages ending at lastSeq, so the wanted slice is its tail.
  // ARGV[1] afterSeq, ARGV[2] limit (-1 = none).
  read: `
local last = tonumber(redis.call('HGET', KEYS[1], 'lastSeq'))
if not last then return {} end
local count = math.min(last - tonumber(ARGV[1]), redis.call('LLEN', KEYS[2]))
local limit = tonumber(ARGV[2])
if limit >= 0 then count = math.min(count, limit) end
if count <= 0 then return {} end
return redis.call('LRANGE', KEYS[2], -count, -1)`,
  // ARGV: seq, current item and new item, repeated. An item that has changed meanwhile is left alone.
  replace: `
local last = tonumber(redis.call('HGET', KEYS[1], 'lastSeq'))
if not last then return 0 end
local length = redis.call('LLEN', KEYS[2])
local replaced = 0
for index = 1, #ARGV, 3 do
  local position = length - 1 - (last - tonumber(ARGV[index]))
  if position >= 0 and position < length and redis.call('LINDEX', KEYS[2], position) == ARGV[index + 1] then
    redis.call('LSET', KEYS[2], position, ARGV[index + 2])
    replaced = replaced + 1
  end
end
return replaced`,
  clear: `${TOUCH}
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('DEL', KEYS[2])
redis.call('HDEL', KEYS[1], 'summary', 'pending')
touch()
return 1`,
  remove: `
local existed = redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[2])
redis.call('ZREM', KEYS[3], ARGV[1])
return existed`,
} as const;

type ScriptName = keyof typeof SCRIPTS;

const SHAS = Object.fromEntries(Object.entries(SCRIPTS).map(([name, source]) => [name, createHash("sha1").update(source).digest("hex")])) as Record<ScriptName, string>;

function toCommand(client: RedisClientLike): (args: string[]) => Promise<unknown> {
  if ("call" in client && typeof client.call === "function") {
    return (args) => client.call(args[0] ?? "", ...args.slice(1));
  }
  if ("sendCommand" in client && typeof client.sendCommand === "function") {
    return (args) => client.sendCommand(args);
  }
  throw new AssistantConfigurationError("redisStore: `client` must be an ioredis or node-redis client.");
}

function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString("utf8");
  return undefined;
}

function asStrings(value: unknown): (string | undefined)[] {
  return Array.isArray(value) ? value.map(asString) : [];
}

/** WITHSCORES replies are flat `[member, score, ...]` in RESP2 and `[[member, score], ...]` in RESP3. */
function scoredMembers(value: unknown): { member: string; score: number }[] {
  if (!Array.isArray(value)) return [];
  const entries: unknown[][] = value.every(Array.isArray)
    ? (value as unknown[][])
    : Array.from({ length: Math.floor(value.length / 2) }, (_unused, index) => [(value as unknown[])[index * 2], (value as unknown[])[index * 2 + 1]]);
  return entries.flatMap(([member, score]) => {
    const name = asString(member);
    return name === undefined ? [] : [{ member: name, score: Number(asString(score) ?? score) }];
  });
}

/** Scope values are free-form strings: encode them so they cannot alter the key layout. */
function encodePart(value: string): string {
  return encodeURIComponent(value);
}

/**
 * Conversation and long-term memory store on Redis. Every key of one user shares a hash tag, so
 * the Lua scripts that keep writes atomic also work on Redis Cluster.
 */
export class RedisStore implements ConversationStore, MemoryStore {
  readonly #command: (args: string[]) => Promise<unknown>;
  readonly #prefix: string;
  readonly #ttl: number;
  readonly #maxMessages: number;
  readonly #maxFacts: number;

  constructor(options: RedisStoreOptions) {
    this.#command = toCommand(options.client);
    this.#prefix = options.keyPrefix ?? "assistkit";
    if (/[{}]/.test(this.#prefix)) throw new AssistantConfigurationError("redisStore: keyPrefix must not contain { or }.");
    this.#ttl = Math.max(0, Math.trunc(options.ttlSeconds ?? 0));
    this.#maxMessages = Math.max(0, Math.trunc(options.maxMessagesPerConversation ?? 1000));
    this.#maxFacts = options.maxFactsPerScope ?? DEFAULT_MAX_FACTS;
  }

  #keys(scope: Scope, id = "") {
    const base = `${this.#prefix}:{${encodePart(scope.tenantId)}:${encodePart(scope.userId)}}`;
    return { conversation: `${base}:conv:${id}`, messages: `${base}:msgs:${id}`, index: `${base}:convs`, facts: `${base}:facts` };
  }

  async #script(name: ScriptName, keys: readonly string[], args: readonly (string | number)[]): Promise<unknown> {
    const tail = [String(keys.length), ...keys, ...args.map(String)];
    try {
      return await this.#command(["EVALSHA", SHAS[name], ...tail]);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("NOSCRIPT")) throw storageError(name, error);
    }
    return guard(name, () => this.#command(["EVAL", SCRIPTS[name], ...tail]));
  }

  #clock(): [string, number] {
    const now = Date.now();
    return [new Date(now).toISOString(), now];
  }

  #record(scope: Scope, values: (string | undefined)[]): ConversationRecord | null {
    const [id, title, metadata, summary, pending, createdAt, updatedAt, lastSeq] = values;
    if (id === undefined || createdAt === undefined || updatedAt === undefined) return null;
    return buildConversation(scope, { id, title, metadata, summary, pending, createdAt, updatedAt, lastSeq: lastSeq ?? "0" });
  }

  async #read(scope: Scope, id: string): Promise<ConversationRecord | null> {
    const values = asStrings(await guard("getConversation", () => this.#command(["HMGET", this.#keys(scope, id).conversation, ...FIELDS])));
    return this.#record(scope, values);
  }

  async createConversation(scope: Scope, input: CreateConversationInput = {}): Promise<ConversationRecord> {
    assertScope(scope);
    const id = input.id ?? createId("conv");
    assertId(id);
    const keys = this.#keys(scope, id);
    const [iso, ms] = this.#clock();
    const pairs = ["id", id];
    if (input.title !== undefined) pairs.push("title", input.title);
    const metadata = toJson(input.metadata);
    if (metadata !== null) pairs.push("metadata", metadata);
    const created = await this.#script("create", [keys.conversation, keys.messages, keys.index], [id, iso, ms, this.#ttl, ...pairs]);
    if (Number(created) !== 1) throw new ConflictError(`Conversation ${id} already exists.`);
    const record = await this.#read(scope, id);
    if (!record) throw new NotFoundError(`Conversation ${id} was not found.`);
    return record;
  }

  async getConversation(scope: Scope, id: string): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    return this.#read(scope, id);
  }

  async listConversations(scope: Scope, options: ListOptions): Promise<Page<ConversationRecord>> {
    assertScope(scope);
    const limit = clampLimit(options.limit);
    const cursor = decodeCursor(options.cursor);
    const { index } = this.#keys(scope);
    const max = cursor ? String(Date.parse(cursor.updatedAt)) : "+inf";
    const found: ConversationRecord[] = [];
    const batch = limit + 1;
    let offset = 0;
    let more = true;
    while (more && found.length <= limit) {
      const reply = scoredMembers(await guard("listConversations", () => this.#command(["ZREVRANGEBYSCORE", index, max, "-inf", "WITHSCORES", "LIMIT", String(offset), String(batch)])));
      offset += batch;
      more = reply.length === batch;
      const ids: string[] = [];
      for (const { member, score } of reply) {
        // Same timestamp as the cursor: members sort in reverse byte order, skip those already returned.
        if (cursor && score === Date.parse(cursor.updatedAt) && member >= cursor.id) continue;
        ids.push(member);
      }
      const records = await Promise.all(ids.map((id) => this.#read(scope, id)));
      const stale: string[] = [];
      records.forEach((record, position) => {
        if (record) found.push(record);
        else if (ids[position] !== undefined) stale.push(ids[position]);
      });
      // Conversations that expired leave index entries behind; drop them.
      if (stale.length > 0) await guard("listConversations", () => this.#command(["ZREM", index, ...stale]));
    }
    const items = found.slice(0, limit);
    const last = items.at(-1);
    return found.length > limit && last ? { items, nextCursor: encodeCursor({ updatedAt: last.updatedAt, id: last.id }) } : { items };
  }

  async updateConversation(scope: Scope, id: string, patch: UpdateConversationPatch): Promise<ConversationRecord | null> {
    assertScope(scope);
    assertId(id);
    const keys = this.#keys(scope, id);
    const [iso, ms] = this.#clock();
    const set: string[] = [];
    const remove: string[] = [];
    if (patch.title !== undefined) set.push("title", patch.title);
    if (patch.metadata !== undefined) set.push("metadata", JSON.stringify(patch.metadata));
    for (const field of ["summary", "pending"] as const) {
      const value = patch[field];
      if (value === null) remove.push(field);
      else if (value !== undefined) set.push(field, JSON.stringify(value));
    }
    const reply = await this.#script("update", [keys.conversation, keys.messages, keys.index], [id, iso, ms, this.#ttl, set.length / 2, ...set, ...remove]);
    return reply === null ? null : this.#record(scope, asStrings(reply));
  }

  async deleteConversation(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    const keys = this.#keys(scope, id);
    return Number(await this.#script("remove", [keys.conversation, keys.messages, keys.index], [id])) > 0;
  }

  async appendMessages(scope: Scope, id: string, messages: readonly NewMessage[]): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const keys = this.#keys(scope, id);
    const [iso, ms] = this.#clock();
    const prepared = prepareMessages(messages, iso);
    const bodies = prepared.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt, extras: message.extras ?? null }));
    const first = await this.#script(
      "append",
      [keys.conversation, keys.messages, keys.index],
      [id, iso, ms, this.#ttl, this.#maxMessages, ...bodies.map((body) => JSON.stringify(body))],
    );
    if (first === null) throw new NotFoundError(`Conversation ${id} was not found.`);
    return bodies.map((body, index) => buildMessage({ ...body, seq: Number(first) + index }));
  }

  async getMessages(scope: Scope, id: string, options: GetMessagesOptions = {}): Promise<StoredMessage[]> {
    assertScope(scope);
    assertId(id);
    const keys = this.#keys(scope, id);
    const afterSeq = options.afterSeq ?? 0;
    const limit = options.limit !== undefined ? Math.max(0, Math.trunc(options.limit)) : -1;
    const reply = asStrings(await this.#script("read", [keys.conversation, keys.messages], [afterSeq, limit]));
    return reply
      .flatMap((raw) => (raw === undefined ? [] : [parseJson(raw) as { seq: number; id: string; role: string; content: string; createdAt: string; extras: unknown }]))
      .filter((row) => row.seq > afterSeq)
      .map((row) => buildMessage(row));
  }

  async updateMessages(scope: Scope, id: string, updates: readonly MessageUpdate[]): Promise<void> {
    assertScope(scope);
    assertId(id);
    if (updates.length === 0) return;
    const keys = this.#keys(scope, id);
    const bySeq = new Map(updates.map((update) => [update.seq, update]));
    const afterSeq = Math.min(...bySeq.keys()) - 1;
    const items = asStrings(await this.#script("read", [keys.conversation, keys.messages], [Math.max(afterSeq, 0), -1]));
    const args = items.flatMap((raw) => {
      if (raw === undefined) return [];
      const row = parseJson(raw) as { seq: number; extras: unknown };
      const update = bySeq.get(row.seq);
      return update ? [row.seq, raw, JSON.stringify({ ...row, content: update.content, extras: parseJson(withMetadata(row.extras, update.metadata)) ?? null })] : [];
    });
    if (args.length > 0) await this.#script("replace", [keys.conversation, keys.messages], args);
  }

  async clearMessages(scope: Scope, id: string): Promise<void> {
    assertScope(scope);
    assertId(id);
    const keys = this.#keys(scope, id);
    const [iso, ms] = this.#clock();
    await this.#script("clear", [keys.conversation, keys.messages, keys.index], [id, iso, ms, this.#ttl]);
  }

  async addFact(scope: Scope, fact: { readonly content: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }): Promise<MemoryFact> {
    assertScope(scope);
    const stored = buildFact({ id: createId("fact"), content: fact.content, metadata: fact.metadata, createdAt: new Date().toISOString() });
    const key = this.#keys(scope).facts;
    await guard("addFact", async () => {
      await this.#command(["LPUSH", key, JSON.stringify(stored)]);
      await this.#command(["LTRIM", key, "0", String(this.#maxFacts - 1)]);
    });
    return stored;
  }

  async #facts(scope: Scope, end: number): Promise<{ raw: string; fact: MemoryFact }[]> {
    const reply = asStrings(await guard("listFacts", () => this.#command(["LRANGE", this.#keys(scope).facts, "0", String(end)])));
    return reply.flatMap((raw) => {
      if (raw === undefined) return [];
      const row = parseJson(raw) as { id: string; content: string; metadata?: unknown; createdAt: string };
      return [{ raw, fact: buildFact({ id: row.id, content: row.content, metadata: row.metadata, createdAt: row.createdAt }) }];
    });
  }

  async listFacts(scope: Scope, options: { readonly limit?: number | undefined } = {}): Promise<MemoryFact[]> {
    assertScope(scope);
    if (options.limit !== undefined && options.limit <= 0) return [];
    const end = options.limit !== undefined ? Math.trunc(options.limit) - 1 : -1;
    return (await this.#facts(scope, end)).map((entry) => entry.fact);
  }

  async deleteFact(scope: Scope, id: string): Promise<boolean> {
    assertScope(scope);
    assertId(id);
    const entry = (await this.#facts(scope, -1)).find((candidate) => candidate.fact.id === id);
    if (!entry) return false;
    // LREM removes the exact stored value, so a concurrent delete of the same fact removes it once.
    return Number(await guard("deleteFact", () => this.#command(["LREM", this.#keys(scope).facts, "1", entry.raw]))) > 0;
  }

  async clearFacts(scope: Scope): Promise<void> {
    assertScope(scope);
    await guard("clearFacts", () => this.#command(["DEL", this.#keys(scope).facts]));
  }
}

export function redisStore(options: RedisStoreOptions): RedisStore {
  return new RedisStore(options);
}
