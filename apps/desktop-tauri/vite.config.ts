import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// The StyleX options are shared with postcss.config.cjs and vitest.config.ts, so the Babel and
// PostCSS sides emit the same class names (an ESM config reads the CJS options file).
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

// Set by `tauri dev` when targeting a physical device on the network.
const host = process.env.TAURI_DEV_HOST;

// Vite options tailored for Tauri: https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [
    // `@/*` resolves per importing package: this app's `src`, and web-ui's own `src` for the
    // web-ui sources Vite loads through its `development` export condition.
    tsconfigPaths({ projects: ["./tsconfig.json", "../../packages/web-ui/tsconfig.json"] }),
    react({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }),
  ],
  resolve: {
    // Workspace packages (e.g. @rumik/i18n via use-intl) can resolve
    // their own React copy; two Reacts break every hook with "dispatcher is
    // null" and the window renders blank. Force a single instance.
    dedupe: ["react", "react-dom"],
  },
  // Keep Rust compiler errors visible in the terminal.
  clearScreen: false,
  server: {
    // Tauri expects a fixed port (see `build.devUrl` in tauri.conf.json).
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  // Produce code the system webviews (WKWebView, WebView2, WebKitGTK) can run.
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari13",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
