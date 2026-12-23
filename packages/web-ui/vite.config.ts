import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import dts from "vite-plugin-dts";
import { resolve } from "node:path";
import tsconfigPaths from "vite-tsconfig-paths";
import { libInjectCss } from "vite-plugin-lib-inject-css";
import { stylexBabel } from "./stylex.babel";
import packageJson from "./package.json";

// Everything installed is resolved by the consuming app, subpaths included, so one copy of each
// library is shared and nothing from `node_modules` lands in `dist/`. `@rumik/tokens` is the
// exception: its StyleX sources are compiled here.
const externalPackages = [
  ...Object.keys(packageJson.dependencies),
  ...Object.keys(packageJson.peerDependencies),
  "react-dom",
].filter((name) => name !== "@rumik/tokens");

const isExternal = (id: string): boolean =>
  externalPackages.some((name) => id === name || id.startsWith(`${name}/`));

export default defineConfig({
  plugins: [
    tsconfigPaths(),
    react({ babel: { plugins: [stylexBabel] } }),
    dts({
      entryRoot: "src",
      outDir: "dist",
      insertTypesEntry: true,
    }),
    libInjectCss(),
  ],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
  },
  build: {
    lib: {
      entry: "src/index.ts",
      name: "WebUI",
      formats: ["es"],
    },
    rollupOptions: {
      external: isExternal,
      // One output module per source module, so an app's bundler can drop what it does not import
      // and keep the editor and the date picker out of its entry chunk.
      // Why does Style Code Injection Fail?
      // Source: https://www.npmjs.com/package/vite-plugin-lib-inject-css
      output: {
        preserveModules: true,
        preserveModulesRoot: "src",
        entryFileNames: "[name].es.js",
      },
    },
    sourcemap: true,
    outDir: "dist",
    emptyOutDir: true,
    // there's no necessity to minify the css since the apps are going to minify the css, but is going to improve the legibility of the css
    minify: false,
    // we don't want to charge all the css for components that are not going to be used
    cssCodeSplit: true,
  },
});
