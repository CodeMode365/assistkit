// Runs once in the main vitest process, so the notice is always visible.
const services = ["POSTGRES", "REDIS", "MONGODB"] as const;

export default function setup(): void {
  const missing = services.filter((name) => (process.env[`ASSISTKIT_TEST_${name}_URL`] ?? "") === "");
  if (missing.length > 0) {
    console.warn(
      `[assistkit] Skipping live ${missing.join(", ")} store tests: set ${missing.map((name) => `ASSISTKIT_TEST_${name}_URL`).join(", ")} ` +
        "(see docker-compose.test.yml).",
    );
  }
}
