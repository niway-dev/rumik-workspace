import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/todos/index.ts", sync: "src/sync/index.ts" },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  external: [],

  target: "es2022",

  treeshake: true,
  minify: false,
});
