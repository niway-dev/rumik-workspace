import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

// The same StyleX options as vite.config.ts, so component tests render the real class names.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

/**
 * The tests that replace no module or global, which can therefore share a process: it loads
 * the app once instead of once per file. Any other file gets a process of its own, so a new test
 * that calls `vi.mock` needs no change here (docs/features/ci-and-release.md, Decisions).
 */
const REPLACES_SHARED_CODE = /\bvi\.(mock|doMock|hoisted|resetModules|stubEnv|stubGlobal)\(/;
const sharedProcessTests = readdirSync(join(import.meta.dirname, "src"), { recursive: true })
  .map((file) => `src/${String(file).replaceAll("\\", "/")}`)
  .filter((file) => /\.(test|spec)\.tsx?$/.test(file))
  .filter(
    (file) => !REPLACES_SHARED_CODE.test(readFileSync(join(import.meta.dirname, file), "utf8")),
  );

/**
 * Renderer tests only — the Rust core has its own suite (`bun run test:rust`).
 * Everything runs in jsdom: the screens need a DOM, and Tauri's `mockIPC`
 * installs itself on `window`.
 */
export default defineConfig({
  plugins: [
    tsconfigPaths({ projects: ["./tsconfig.json", "../../packages/web-ui/tsconfig.json"] }),
    react({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }),
  ],
  resolve: {
    // Mirrors vite.config.ts: one React for the app and the workspace packages.
    dedupe: ["react", "react-dom"],
  },
  test: {
    environment: "jsdom",
    // Vitest's 5 s default fails slow-but-correct tests when `turbo run test` runs every suite at
    // once on a 4-vCPU CI runner (docs/features/ci-and-release.md, Gotchas). A passing test still
    // finishes as fast as before; only a hung one waits longer.
    testTimeout: 15_000,
    globals: true,
    // `src/lib/convex.ts` reads these at import time; tests inject fakes, so the values never connect.
    env: {
      VITE_CONVEX_URL: "https://placeholder.convex.cloud",
      VITE_CONVEX_SITE_URL: "https://placeholder.convex.site",
      VITE_WEB_URL: "http://localhost:3004",
    },
    setupFiles: ["./src/test/setup.ts"],
    // `react-day-picker` loads 945 files, 531 of them date-fns translations nobody uses, and every
    // test file that imports web-ui paid over a second for it. Vite bundles it once into its cache;
    // React stays external, so there is still one copy (docs/features/ci-and-release.md, Decisions).
    deps: {
      optimizer: { client: { enabled: true, include: ["@rumik/web-ui > react-day-picker"] } },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "own-process",
          include: ["src/**/*.{test,spec}.{ts,tsx}"],
          exclude: sharedProcessTests,
        },
      },
      {
        extends: true,
        test: {
          name: "shared-process",
          include: sharedProcessTests,
          isolate: false,
          // These processes live for dozens of files and hold about 650 MB. Without a limit Node
          // lets garbage pile up to twice that in each one.
          execArgv: ["--max-old-space-size=1024"],
          setupFiles: ["./src/test/shared-process-setup.ts"],
        },
      },
    ],
    server: {
      deps: {
        // Vitest externalizes node_modules, so `use-intl` (a dependency of
        // packages/i18n) would resolve React through Node and pick up a second
        // copy. Inlining routes it through Vite, where `dedupe` applies.
        inline: [/use-intl/],
      },
    },
  },
});
