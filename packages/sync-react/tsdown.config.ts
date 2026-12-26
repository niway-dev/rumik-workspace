import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "block-move": "src/ot/block-move.ts",
    "review-words": "src/review-words.ts",
  },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  deps: { neverBundle: ["react"] },

  target: "es2022",

  treeshake: true,
  minify: false,
});
