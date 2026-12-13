// Layer 1 spike only: the messages between `/dev/sqlite` and its Dedicated Worker.

export type PoolLayout = "nested" | "flat";

/** `security-error` and `missing` break `navigator.storage.getDirectory` inside the worker. */
export type SimulatedFailure = "security-error" | "missing";

export type RunOptions = {
  layout: PoolLayout;
  /** `auto` creates the schema on an empty file and reopens an existing one; `wipe` only removes the pool. */
  mode: "fresh" | "reopen" | "auto" | "wipe";
  issueCount: number;
  /** Web Lock name; the same name in two workers is how the contention check works. */
  lockName: string;
  /** Do not wait for a held lock: report `lock-unavailable` instead. */
  ifAvailable: boolean;
  simulate: SimulatedFailure | null;
  /** After the checks: pauseVfs/unpauseVfs round trip, then removeVfs and an OPFS directory check. */
  cleanup: boolean;
  /** Keep the lock (and the OPFS handles) until the worker is terminated. */
  hold: boolean;
  /** Heartbeat period of a held lock, ms. 0 = none. */
  heartbeatMs: number;
};

export type WorkerRequest = { type: "run"; options: RunOptions };

export type WorkerEvent =
  | { type: "lock-unavailable" }
  | { type: "lock-acquired"; lockMs: number }
  | {
      type: "ready";
      timings: Timings;
      report: unknown;
      pool: PoolInfo;
      cleanup: CleanupReport | null;
    }
  | { type: "failed"; stage: string; name: string; message: string }
  | { type: "heartbeat"; at: number; n: number };

export type Timings = {
  /** Web Lock request until it is granted (0 when free). */
  lockMs: number;
  /** `import("@sqlite.org/sqlite-wasm")` plus instantiating the module. */
  wasmInitMs: number;
  installVfsMs: number;
  openDbMs: number;
  /** From the lock being granted to the first query result: the cold-open time of a tab. */
  coldOpenMs: number;
};

export type PoolInfo = {
  directory: string;
  vfsName: string;
  capacity: number;
  fileCount: number;
  /** installOpfsSAHPoolVfs attempts used (1 = first try). */
  installAttempts: number;
};

export type CleanupReport = {
  pausedAfterPause: boolean;
  reopenedRowsAfterUnpause: number;
  removed: boolean;
  /** The pool directory is gone from OPFS after `removeVfs()`. */
  directoryGone: boolean;
  /** `/rumik-replicas` still exists: `removeVfs()` only removes the bottom-most directory. */
  parentRemains: boolean;
};

export const HEARTBEAT_CHANNEL = "rumik-spike-heartbeat";

// Same shape as the spec's profile naming (24 hex chars each); fixed values for the spike.
const USER_HASH = "5be1a3c97d2f40688e1c0a4d";
const WS_HASH = "c0ffee00d15ea5ed12345678";

export function poolDirectory(layout: PoolLayout): string {
  return layout === "nested"
    ? `/rumik-replicas/${USER_HASH}/${WS_HASH}`
    : `/rumik-r-${USER_HASH}-${WS_HASH}`;
}
