import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    schema: "src/schema.ts",
    attachments: "src/attachments.ts",
    links: "src/links.ts",
    mentions: "src/mentions.ts",
    tags: "src/tags.ts",
  },

  exports: {
    devExports: true,
  },
  format: ["esm"],

  outDir: "dist",
  clean: true,
  sourcemap: true,

  dts: true,
  deps: { neverBundle: ["mdast"] },

  target: "es2022",

  treeshake: true,
  minify: false,
});
