import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { sync: "src/sync/index.ts" },

  exports: {
    devExports: true,
    // A single entry is exported as ".", but every consumer imports "@rumik/application/sync".
    customExports: (exports) => {
      const { ".": entry, ...rest } = exports;
      return { "./sync": entry, ...rest };
    },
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
