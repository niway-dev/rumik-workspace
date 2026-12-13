// The one place that names the worker file. `browserDeps()` (open-web-replica.ts) references this
// factory only behind `import.meta.env.SSR || typeof Worker === "undefined"`. Vite replaces
// `import.meta.env.SSR` with `true` in the server build, so that branch is dead code and the
// bundler drops this module from the server chunks: no `dist/server` chunk imports or references
// the worker. This file uses the `new Worker(new URL(...))` form, not a `?worker` import.
//
// The guard does not keep the worker's assets out of `dist/server` by itself: Vite still emits the
// worker, its chunks and `sqlite3.wasm` into both environment outputs. The
// `sqliteWorkerOutOfServerBundle` plugin in `vite.config.ts` deletes them from the server output
// and fails the build if a server chunk still refers to one.
import type { WorkerPortLike } from "@rumik/infra-sync/web-sqlite";

export function createSqliteWorker(): WorkerPortLike {
  return new Worker(new URL("./sqlite.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerPortLike;
}
