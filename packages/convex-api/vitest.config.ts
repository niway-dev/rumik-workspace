import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "edge-runtime",
    // Vitest's 5 s default fails slow-but-correct tests when `turbo run test` runs every suite at
    // once on a 4-vCPU CI runner (docs/features/ci-and-release.md, Gotchas). A passing test still
    // finishes as fast as before; only a hung one waits longer.
    testTimeout: 15_000,
    // `auth.ts` reads `SITE_URL` (a deployment variable in production).
    env: { SITE_URL: "http://localhost:3004" },
    server: { deps: { inline: ["convex-test"] } },
  },
});
