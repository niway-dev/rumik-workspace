import { createRequire } from "node:module";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { varlockCloudflareVitePlugin } from "@varlock/cloudflare-integration";

// The StyleX options are shared with babel.config.cjs and postcss.config.cjs.
const require = createRequire(import.meta.url);
const { stylexOptions } = require("./stylex.options.cjs") as {
  stylexOptions: Record<string, unknown>;
};

/**
 * Keeps the SQLite WASM worker out of `dist/server` (AC2 of the web SQLite replica design).
 *
 * `new Worker(new URL(...))` is bundled once and Vite writes that worker, its chunks and
 * `sqlite3.wasm` as plain assets into BOTH environment outputs, even when the SSR build never
 * imports the worker (a dead `import.meta.env.SSR` branch does not stop it, and neither does
 * `rollupOptions.external`). In `dist/server` they are dead weight that the Worker upload may count
 * against its size limit. The plugin drops only the assets named after a SQLite worker or sqlite3,
 * and the WASM glue found by its text (never other server assets such as Cloudflare's compiled
 * WASM), then fails the build if a server
 * chunk still refers to one of them by import or by a referenced file.
 */
const SQLITE_WORKER_ASSET =
  /(?:^|\/)(?:sqlite3|sqlite[.-]worker|open-opfs-replica)[^/]*\.(?:js|mjs|wasm)$/;

/**
 * The WASM glue that `import("@sqlite.org/sqlite-wasm")` bundles in the worker is named after the
 * package entry (`index-<hash>.js`), so its file name says nothing. Its text does.
 */
const SQLITE_GLUE_MARKER = /installOpfsSAHPoolVfs|sqlite3__wasm_|sqlite3_wasm_/;

function isSqliteWorkerAsset(
  fileName: string,
  output: { type: string; source?: unknown },
): boolean {
  if (output.type !== "asset") return false;
  if (SQLITE_WORKER_ASSET.test(fileName)) return true;
  if (!/\.m?js$/.test(fileName)) return false;
  const { source } = output;
  const text =
    typeof source === "string"
      ? source
      : source instanceof Uint8Array
        ? new TextDecoder().decode(source)
        : "";
  return SQLITE_GLUE_MARKER.test(text);
}

function sqliteWorkerOutOfServerBundle(): Plugin {
  return {
    name: "rumik:sqlite-worker-out-of-server-bundle",
    enforce: "post",
    applyToEnvironment: (environment) => environment.name === "ssr",
    generateBundle(_options, bundle) {
      const deleted = new Set<string>();
      for (const [fileName, output] of Object.entries(bundle)) {
        if (isSqliteWorkerAsset(fileName, output)) {
          deleted.add(fileName);
          delete bundle[fileName];
        }
      }
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        const dangling = [
          ...output.imports,
          ...output.dynamicImports,
          ...output.referencedFiles,
        ].find((name) => deleted.has(name));
        if (dangling)
          this.error(
            `SSR chunk ${output.fileName} refers to ${dangling}, removed from the server bundle`,
          );
      }
    },
  };
}

export default defineConfig(({ isPreview }) => ({
  plugins: [
    sqliteWorkerOutOfServerBundle(),
    tsconfigPaths(),
    tanstackStart(),
    varlockCloudflareVitePlugin({
      viteEnvironment: { name: "ssr" },
      // Off in preview: a fixed port would stop a second server on this machine.
      inspectorPort: isPreview ? false : 9234,
    }),
    viteReact({
      babel: {
        plugins: [["@stylexjs/babel-plugin", stylexOptions]],
      },
    }),
  ],
  server: {
    port: 3004,
  },
  // "hidden": no file names its map. Only the production deploy asks for them, uploads them to the
  // error tracker and deletes them before publishing. See docs/features/telemetry.md.
  build: { sourcemap: process.env.SOURCE_MAPS === "true" ? "hidden" : false },
  // The SQLite WASM package locates `sqlite3.wasm` with `new URL(..., import.meta.url)`, which
  // dependency pre-bundling would break. The module worker format lets the worker `import()` it.
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  worker: { format: "es" },
}));
