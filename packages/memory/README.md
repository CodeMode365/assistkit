# @assistkit/memory

Persistent conversation and long-term memory stores for AssistKit: PostgreSQL, SQLite, Redis and MongoDB.

Each store implements both `ConversationStore` (history, summaries, pending approvals) and `MemoryStore`
(per-user facts). You create and own the database client; this package imports no driver.

```sh
npm install @assistkit/memory @assistkit/server
# plus the driver you use: pg | ioredis or redis | mongodb (SQLite: built into Node 22 as node:sqlite, or better-sqlite3)
```

## PostgreSQL

```ts
import pg from "pg";
import { createAssistant } from "@assistkit/server";
import { postgresStore } from "@assistkit/memory";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const assistant = createAssistant({
  name: "Acme helper",
  provider: { type: "openai", model: "gpt-4.1", apiKey: process.env.OPENAI_API_KEY },
  memory: { store: postgresStore({ client: pool }), longTerm: { enabled: true } },
});
await assistant.initialize(); // creates the tables if they do not exist
```

| Option | Default | |
| --- | --- | --- |
| `client` | required | `pg.Pool`, `pg.Client`, or anything with `query(text, values)` |
| `schema` | `"public"` | |
| `tablePrefix` | `"assistkit_"` | Tables: `<prefix>conversations`, `<prefix>messages`, `<prefix>facts` |
| `migrate` | `true` | `false` skips DDL in `initialize()`; run `postgresSchema()` in your own migrations |
| `maxFactsPerScope` | `200` | Older facts are deleted |
| `closeClient` | `false` | Call `client.end()` on `assistant.shutdown()` |

`initialize()` only runs `CREATE TABLE/INDEX IF NOT EXISTS`, under an advisory lock, so instances may start
concurrently. It never drops or alters anything.

## SQLite

```ts
import { DatabaseSync } from "node:sqlite"; // or: import Database from "better-sqlite3"
import { sqliteStore } from "@assistkit/memory";

const store = sqliteStore({ database: new DatabaseSync("assistant.db") });
```

Options: `tablePrefix`, `migrate`, `busyTimeoutMs` (default 5000), `maxFactsPerScope`, `closeDatabase`.
Writes use `BEGIN IMMEDIATE` transactions, so several processes can share one database file.
`node:sqlite` is marked experimental in Node 22 and prints a warning on first use.

## Redis

```ts
import { Redis } from "ioredis"; // or: import { createClient } from "redis"
import { redisStore } from "@assistkit/memory";

const store = redisStore({ client: new Redis(process.env.REDIS_URL), ttlSeconds: 7 * 24 * 3600 });
```

| Option | Default | |
| --- | --- | --- |
| `client` | required | ioredis `Redis` or `Cluster`, or a connected node-redis client |
| `keyPrefix` | `"assistkit"` | |
| `ttlSeconds` | none | Conversations expire after this long without writes. Facts do not expire |
| `maxMessagesPerConversation` | `1000` | Oldest messages are dropped; `0` keeps all |
| `maxFactsPerScope` | `200` | |

Writes are Lua scripts, so they are atomic. All keys of one user share a hash tag, so the store works on
Redis Cluster.

## MongoDB

```ts
import { MongoClient } from "mongodb";
import { mongoStore } from "@assistkit/memory";

const client = await new MongoClient(process.env.MONGODB_URL).connect();
const store = mongoStore({ db: client.db("app") });
```

Options: `collectionPrefix` (default `"assistkit_"`), `createIndexes` (default `true`), `maxFactsPerScope`.
An append first reserves its sequence numbers on the conversation document, then inserts the messages. If
the insert fails, those numbers are skipped, leaving a gap; concurrent appends never share a number.

## Isolation and safety

- Every query filters on tenant and user: an id from another scope looks exactly like a missing id.
- Ids must be 1-128 characters from `A-Z a-z 0-9 _ -`. Malformed ids and scopes are rejected with
  `VALIDATION_ERROR` before any query runs.
- Values are always bound parameters or structured filters, never concatenated into SQL. Table, schema,
  key and collection prefixes come from configuration and must be plain identifiers.
- Driver failures surface as `MEMORY_STORAGE_ERROR`. The message names the operation; the driver error is
  kept in `cause` for your logs.

## Writing your own store

Implement `ConversationStore` and/or `MemoryStore` from `@assistkit/server` and run the contract suites:

```ts
import { describe, it } from "vitest";
import { conversationStoreContract, memoryStoreContract } from "@assistkit/server/testing";

conversationStoreContract("my store", { describe, it }, () => createMyStore());
memoryStoreContract("my store", { describe, it }, () => createMyStore());
```

## Testing this package

The SQLite tests always run. The PostgreSQL, Redis and MongoDB suites run when their URLs are set:

```sh
docker compose -f docker-compose.test.yml up -d --wait
ASSISTKIT_TEST_POSTGRES_URL=postgres://assistkit:assistkit@127.0.0.1:55432/assistkit \
ASSISTKIT_TEST_REDIS_URL=redis://127.0.0.1:56379 \
ASSISTKIT_TEST_MONGODB_URL=mongodb://127.0.0.1:57017 pnpm test
docker compose -f docker-compose.test.yml down
```

## Links

- Source: <https://github.com/CodeMode365/assistkit/tree/main/packages/memory>
- Issues: <https://github.com/CodeMode365/assistkit/issues>
- Changelog: [CHANGELOG.md](https://github.com/CodeMode365/assistkit/blob/main/packages/memory/CHANGELOG.md)

## License

[MIT](https://github.com/CodeMode365/assistkit/blob/main/packages/memory/LICENSE) © 2026 CodeMode365
