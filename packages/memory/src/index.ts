/**
 * Persistent stores for AssistKit. Each store takes a client you create and own; this package
 * imports no database driver.
 */
export { PostgresStore, postgresStore, postgresSchema } from "./postgres.js";
export type { PostgresClient, PostgresStoreOptions } from "./postgres.js";
export { SqliteStore, sqliteStore, sqliteSchema } from "./sqlite.js";
export type { SqliteDatabase, SqliteStatement, SqliteStoreOptions, SqliteValue } from "./sqlite.js";
export { RedisStore, redisStore } from "./redis.js";
export type { IoRedisLike, NodeRedisLike, RedisClientLike, RedisStoreOptions } from "./redis.js";
export { MongoStore, mongoStore } from "./mongodb.js";
export type { MongoCollectionLike, MongoDatabaseLike, MongoStoreOptions } from "./mongodb.js";
