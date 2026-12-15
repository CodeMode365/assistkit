import type pg from "pg";
import type { Redis, Cluster } from "ioredis";
import type { createClient } from "redis";
import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { mongoStore, postgresStore, redisStore } from "@assistkit/memory";

// Compile-time check that the real driver clients satisfy the structural interfaces.
// The function is never called; `tsc` verifies the calls.
export function driversFit(pool: pg.Pool, client: pg.Client, io: Redis, cluster: Cluster, node: ReturnType<typeof createClient>, db: Db): void {
  postgresStore({ client: pool });
  postgresStore({ client });
  redisStore({ client: io });
  redisStore({ client: cluster });
  redisStore({ client: node });
  mongoStore({ db });
}

describe("driver types", () => {
  it("is checked by the type checker", () => {
    expect(typeof driversFit).toBe("function");
  });
});
