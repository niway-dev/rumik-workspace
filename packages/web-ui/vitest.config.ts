import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { stylexBabel } from "./stylex.babel";

export default defineConfig({
  plugins: [react({ babel: { plugins: [stylexBabel] } })],
  test: {
    environment: "jsdom",
    // Vitest's 5 s default fails slow-but-correct tests when `turbo run test` runs every suite at
    // once on a 4-vCPU CI runner (docs/features/ci-and-release.md, Gotchas). A passing test still
    // finishes as fast as before; only a hung one waits longer.
    testTimeout: 15_000,
    // `react-day-picker` loads 945 files, 531 of them date-fns translations nobody uses, and every
    // test file that imports web-ui paid over a second for it. Vite bundles it once into its cache;
    // React stays external, so there is still one copy (docs/features/ci-and-release.md, Decisions).
    deps: { optimizer: { client: { enabled: true, include: ["react-day-picker"] } } },
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./src/vitest.setup.ts"],
  },
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    // Tests must use the workspace React, not the bundled `dist/` copy this
    // package ships. Without `development` + dedupe, `@base-ui/react` sees two
    // React instances and throws "Invalid hook call".
    conditions: ["development"],
    dedupe: ["react", "react-dom", "@base-ui/react"],
  },
});
