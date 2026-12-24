import { defineConfig } from "tsdown";

// Declarations only: `vite build` emits the JavaScript and CSS (it runs the StyleX transform), and
// then this writes one `.d.ts` per source module next to it, with the `@/` alias rewritten.
export default defineConfig({
  entry: [
    "src/**/*.{ts,tsx}",
    "!src/**/__tests__/**",
    "!src/**/*.test.{ts,tsx}",
    "!src/**/*.d.ts",
    "!src/vitest.setup.ts",
  ],
  tsconfig: "tsconfig.json",
  deps: { neverBundle: true },
  format: ["esm"],
  unbundle: true,
  outDir: "dist",
  // `vite build` empties `dist/` first; cleaning here would delete its output.
  clean: false,
  dts: { dtsOnly: true, sourcemap: true },
  outExtensions: () => ({ dts: ".d.ts" }),
});
