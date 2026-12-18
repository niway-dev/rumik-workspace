import path from "node:path";
import { fileURLToPath } from "node:url";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { stylexOptions } from "./stylex.options.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    viteReact({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }),
  ] as never,
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "../../packages/web-ui/src"),
    },
    dedupe: ["react", "react-dom"],
  },
  test: {
    environment: "jsdom",
    testTimeout: 15_000,
    globals: true,
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    setupFiles: ["./src/test-setup.ts"],
  },
});
