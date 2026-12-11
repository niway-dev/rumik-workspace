import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "edge-runtime",
    // `auth.ts` reads `SITE_URL` (a deployment variable in production).
    env: { SITE_URL: "http://localhost:3004" },
    server: { deps: { inline: ["convex-test"] } },
  },
});
