// The one place that names the worker file, so the caller can import it behind a build-time
// `import.meta.env.SSR` guard and the `workerd` server bundle never sees the worker.
import type { WorkerPortLike } from "@rumik/infra-sync/web-sqlite";

export function createSqliteWorker(): WorkerPortLike {
  return new Worker(new URL("./sqlite.worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerPortLike;
}
