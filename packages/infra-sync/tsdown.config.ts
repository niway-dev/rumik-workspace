import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", testing: "src/testing.ts" },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  // `testing.ts` imports the test runner of the package that calls it: never bundle it.
  external: ["vitest"],

  target: "es2022",

  treeshake: true,
  minify: false,
});
