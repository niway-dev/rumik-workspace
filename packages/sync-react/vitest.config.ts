import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { dedupe: ["react", "react-dom"] },
  test: {
    environment: "jsdom",
    // Vitest's 5 s default fails slow-but-correct tests when `turbo run test` runs every suite at
    // once on a 4-vCPU CI runner (docs/features/ci-and-release.md, Gotchas). A passing test still
    // finishes as fast as before; only a hung one waits longer.
    testTimeout: 15_000,
    setupFiles: ["./src/vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
