import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    web: "src/web.ts",
    core: "src/core.ts",
    ui: "src/ui/index.ts",
  },
  // NOTE: exports are managed by hand in package.json (not `exports: devExports`)
  // because this package ships static `./messages/*` subpaths that tsdown's
  // exports generation would drop.
  format: ["esm"],
  outDir: "dist",
  clean: true,
  sourcemap: true,
  // No declarations: consumers resolve `exports` to `src`, and TypeScript 7's declaration emit
  // cannot type the JSON catalogs these entries import.
  dts: false,
  deps: { neverBundle: ["react", "use-intl", /^@rumik\//] },
  target: "es2022",
  treeshake: true,
  minify: false,
});
