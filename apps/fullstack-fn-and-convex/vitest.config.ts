import { createRequire } from "node:module";
import viteReact from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// A separate file, so Vitest does not load `vite.config.ts` (its TanStack Start and Varlock plugins).
// The StyleX options are shared with babel.config.cjs and postcss.config.cjs.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

export default defineConfig({
  // `as never`: Vitest and `@vitejs/plugin-react` resolve two patch versions of Vite, whose
  // `Plugin` types are not assignable to each other. The plugins are the same at runtime.
  plugins: [
    tsconfigPaths(),
    viteReact({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }),
  ] as never,
  resolve: { dedupe: ["react", "react-dom"] },
  test: {
    environment: "jsdom",
    // Vitest's 5 s default fails slow-but-correct tests when `turbo run test` runs every suite at
    // once on a 4-vCPU CI runner (docs/features/ci-and-release.md, Gotchas). A passing test still
    // finishes as fast as before; only a hung one waits longer.
    testTimeout: 15_000,
    globals: true,
    // `react-day-picker` loads 945 files, 531 of them date-fns translations nobody uses, and every
    // test file that imports web-ui paid over a second for it. Vite bundles it once into its cache;
    // React stays external, so there is still one copy (docs/features/ci-and-release.md, Decisions).
    deps: {
      optimizer: { client: { enabled: true, include: ["@rumik/web-ui > react-day-picker"] } },
    },
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    setupFiles: ["./src/test-setup.ts"],
  },
});
