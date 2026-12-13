// Layer 1 spike only. Runs inside the Dedicated Worker, after the Web Lock is held.
import type { Database, SAHPoolUtil } from "@sqlite.org/sqlite-wasm";
import { exerciseDatabase } from "./exercise";
import {
  poolDirectory,
  type CleanupReport,
  type PoolInfo,
  type RunOptions,
  type Timings,
  type WorkerEvent,
} from "./protocol";

const DB_FILE = "/spike.db";

function breakOpfs(kind: "security-error" | "missing"): void {
  // The library reads `navigator.storage.getDirectory` itself, so breaking it exercises the real
  // failure path of Safari Private Browsing (SecurityError) and of old WebViews (no OPFS at all).
  // The prototype is patched too: WebKit does not hand out the same `navigator.storage` object twice.
  const value =
    kind === "missing"
      ? undefined
      : () => Promise.reject(new DOMException("Simulated OPFS failure", "SecurityError"));
  Object.defineProperty(StorageManager.prototype, "getDirectory", { configurable: true, value });
  Object.defineProperty(navigator.storage, "getDirectory", { configurable: true, value });
}

async function directoryExists(path: string): Promise<boolean> {
  let handle = await navigator.storage.getDirectory();
  for (const part of path.split("/").filter(Boolean)) {
    try {
      handle = await handle.getDirectoryHandle(part);
    } catch {
      return false;
    }
  }
  return handle.kind === "directory";
}

export async function runSpike(
  options: RunOptions,
  lockMs: number,
  post: (event: WorkerEvent) => void,
): Promise<boolean> {
  const granted = performance.now();
  let stage = "init";
  let db: Database | null = null;
  let pool: SAHPoolUtil | null = null;
  let removed = false;
  let ok = false;
  try {
    if (options.simulate) breakOpfs(options.simulate);

    const wasmStart = performance.now();
    const { default: sqlite3InitModule } = await import("@sqlite.org/sqlite-wasm");
    const sqlite3 = await sqlite3InitModule();
    const wasmInitMs = performance.now() - wasmStart;

    stage = "install-vfs";
    const directory = poolDirectory(options.layout);
    const installStart = performance.now();
    let attempts = 0;
    for (; attempts < 3 && !pool; attempts += 1) {
      try {
        // Without `preserveOnInitFailure` a failed init deletes the pool (the user's replica), and
        // without `forceReinitIfPreviouslyFailed` the next attempt replays the cached rejection.
        // `forceReinitIfPreviouslyFailed` exists at runtime but is missing from the typings.
        pool = await sqlite3.installOpfsSAHPoolVfs({
          directory,
          initialCapacity: 8,
          preserveOnInitFailure: true,
          forceReinitIfPreviouslyFailed: true,
        } as Parameters<typeof sqlite3.installOpfsSAHPoolVfs>[0]);
      } catch (error) {
        // The spec's bounded retry absorbs the lag between a terminated worker and the OS
        // releasing its sync access handles.
        const retryable = error instanceof Error && error.name === "NoModificationAllowedError";
        if (!retryable || attempts === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempts + 1)));
      }
    }
    if (!pool) throw new Error("unreachable: no pool");
    const installVfsMs = performance.now() - installStart;

    if (options.mode === "wipe") {
      stage = "wipe";
      removed = await pool.removeVfs();
      post({
        type: "ready",
        timings: {
          lockMs,
          wasmInitMs,
          installVfsMs,
          openDbMs: 0,
          coldOpenMs: 0,
        },
        report: null,
        pool: {
          directory,
          vfsName: pool.vfsName,
          capacity: 0,
          fileCount: 0,
          installAttempts: attempts,
        },
        cleanup: {
          pausedAfterPause: false,
          reopenedRowsAfterUnpause: 0,
          removed,
          directoryGone: !(await directoryExists(directory)),
          parentRemains:
            options.layout === "nested" ? await directoryExists("/rumik-replicas") : false,
        },
      });
      ok = true;
      return true;
    }

    stage = "open-db";
    const openStart = performance.now();
    db = new pool.OpfsSAHPoolDb(DB_FILE);
    const openDbMs = performance.now() - openStart;

    stage = "exercise";
    // The cold open ends at the first query result: lock granted -> WASM -> VFS -> open -> first row.
    db.selectValue("SELECT count(*) FROM sqlite_schema");
    const coldOpenMs = performance.now() - granted;
    const report = exerciseDatabase(db, { mode: options.mode, issueCount: options.issueCount });

    const poolInfo: PoolInfo = {
      directory,
      vfsName: pool.vfsName,
      capacity: Number(pool.getCapacity()),
      fileCount: Number(pool.getFileCount()),
      installAttempts: attempts,
    };

    let cleanup: CleanupReport | null = null;
    if (options.cleanup) {
      stage = "cleanup";
      db.close();
      db = null;
      pool.pauseVfs();
      const pausedAfterPause = pool.isPaused();
      await pool.unpauseVfs();
      db = new pool.OpfsSAHPoolDb(DB_FILE);
      const reopenedRows = Number(db.selectValue("SELECT count(*) FROM rows WHERE tbl = 'issues'"));
      db.close();
      db = null;
      removed = await pool.removeVfs();
      cleanup = {
        pausedAfterPause,
        reopenedRowsAfterUnpause: reopenedRows,
        removed,
        directoryGone: !(await directoryExists(directory)),
        parentRemains:
          options.layout === "nested" ? await directoryExists("/rumik-replicas") : false,
      };
    }

    const timings: Timings = { lockMs, wasmInitMs, installVfsMs, openDbMs, coldOpenMs };
    post({ type: "ready", timings, report, pool: poolInfo, cleanup });
    ok = true;
    return true;
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    post({ type: "failed", stage, name: failure.name, message: failure.message });
    return false;
  } finally {
    // A held run keeps its db and handles until the page terminates the worker. Any other run
    // closes the db and gives the sync access handles back before the Web Lock is released.
    if (!(ok && options.hold)) {
      try {
        db?.close();
        if (pool && !removed && !pool.isPaused()) pool.pauseVfs();
      } catch {
        // Best effort: the page terminates the worker next.
      }
    }
  }
}
