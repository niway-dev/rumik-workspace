import { lazy } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";

// The spike screen reaches the SQLite WASM through its worker. `import.meta.env.DEV` is a build-time
// constant, so a production build drops the dynamic import and no sqlite-wasm byte reaches the bundle.
const SqliteSpike = import.meta.env.DEV
  ? lazy(() => import("../../components/sqlite-spike"))
  : () => null;

/** Layer 1 spike of the web SQLite replica (NIW2-966). Needs no account; a 404 in production. */
export const Route = createFileRoute("/dev/sqlite")({
  beforeLoad: () => {
    if (import.meta.env.PROD) throw notFound();
  },
  component: SqliteSpike,
});
