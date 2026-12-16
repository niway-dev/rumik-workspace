import { defineConfig } from "vitest/config";

// Node, not the Workers pool: D1 and R2 are mocked (tests/helpers), and the SQL runs for real
// against an in-memory SQLite so the migrations and upserts are exercised, not assumed.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 15_000,
  },
});
