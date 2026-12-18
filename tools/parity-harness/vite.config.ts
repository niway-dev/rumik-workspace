import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Same StyleX setup as apps/desktop-tauri: the Babel side reads the options file the PostCSS side
// also reads, so both emit the class names the components reference.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

export default defineConfig({
  plugins: [
    tsconfigPaths({ projects: ["./tsconfig.json", "../../packages/web-ui/tsconfig.json"] }),
    react({ babel: { plugins: [["@stylexjs/babel-plugin", stylexOptions]] } }),
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  server: { port: 5199, strictPort: true },
});
