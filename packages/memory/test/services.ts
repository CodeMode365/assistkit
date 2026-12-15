/**
 * Integration tests run against real databases when their URLs are set (see docker-compose.test.yml):
 *   ASSISTKIT_TEST_POSTGRES_URL, ASSISTKIT_TEST_REDIS_URL, ASSISTKIT_TEST_MONGODB_URL
 * Without them the suites are skipped; vitest.global-setup.ts prints the notice.
 */
export function serviceUrl(name: "POSTGRES" | "REDIS" | "MONGODB"): string | undefined {
  const value = process.env[`ASSISTKIT_TEST_${name}_URL`];
  return value === undefined || value === "" ? undefined : value;
}
