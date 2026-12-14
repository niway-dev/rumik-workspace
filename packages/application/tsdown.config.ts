import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    sync: "src/sync/index.ts",
    docs: "src/docs/index.ts",
    byoc: "src/byoc/index.ts",
  },

  exports: {
    devExports: true,
    // Every consumer imports a subpath ("@rumik/application/sync", ".../docs"), never ".".
    customExports: (exports) => {
      const { ".": entry, ...rest } = exports;
      return entry === undefined ? rest : { "./sync": entry, ...rest };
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
