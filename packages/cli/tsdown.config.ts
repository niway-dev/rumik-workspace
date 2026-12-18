import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", bin: "src/bin.ts" },
  exports: { devExports: true },
  format: ["esm"],
  platform: "node",
  // Bundle internal @rumik/* workspace packages and runtime deps so the published npm package
  // needs zero workspace:* links and runs directly under Node 20+ and Bun.
  noExternal: [/.*/],
  outDir: "dist",
  clean: true,
  sourcemap: false,
  dts: true,
  target: "node20",
  treeshake: true,
  minify: false,
});
