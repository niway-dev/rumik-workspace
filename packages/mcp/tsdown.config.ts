import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/index.ts", bin: "src/bin.ts" },
  format: ["esm"],
  platform: "node",
  // Bundle internal @rumik/* workspace packages and runtime deps so npx -y rumik-mcp
  // installs cleanly with zero workspace:* links and runs directly under Node 20+ and Bun.
  deps: {
    alwaysBundle: [/.*/],
    // The declarations import these, as before: bundling them would inline zod and the MCP SDK.
    dts: { alwaysBundle: [/^@rumik\//], neverBundle: [/^zod/, /^@modelcontextprotocol\//] },
  },
  outDir: "dist",
  clean: true,
  sourcemap: false,
  dts: { tsconfig: "tsconfig.build.json" },
  target: "node20",
  treeshake: true,
  minify: false,
});
