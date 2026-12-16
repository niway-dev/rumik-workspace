import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", "block-move": "src/ot/block-move.ts" },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,

  external: ["react"],

  target: "es2022",

  treeshake: true,
  minify: false,
});
