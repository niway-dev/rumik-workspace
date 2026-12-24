import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    testing: "src/testing.ts",
    // The SQLite local store. It never imports the WASM module: the worker that loads it hands
    // an open database in, so the desktop and Node consumers stay WASM-free.
    "web-sqlite": "src/web-sqlite/index.ts",
  },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  // `testing.ts` imports the test runner of the package that calls it: never bundle it.
  deps: { neverBundle: ["vitest"] },

  target: "es2022",

  treeshake: true,
  minify: false,
});
