// Runs inside the Dedicated Worker, after the Web Lock is held. The only module that loads the
// SQLite WASM for the real replica; `sqlite.worker.ts` imports it lazily.
import {
  CorruptReplicaError,
  SqliteReplicaCore,
  rescueQueue,
  restoreQueue,
  type Oo1DatabaseLike,
  type RescuedQueue,
} from "@rumik/infra-sync/web-sqlite";
import type { OpenedReplica } from "./sqlite-worker-host";

/** The part of the module `@sqlite.org/sqlite-wasm` returns that the replica uses. */
export type Sqlite3Like = {
  installOpfsSAHPoolVfs(options: object): Promise<SahPoolLike>;
};

export type SahPoolLike = {
  OpfsSAHPoolDb: new (filename: string) => Oo1DatabaseLike;
  pauseVfs(): Promise<unknown> | unknown;
  /** Empties every file of this pool and keeps the VFS installed (`removeVfs` would unregister it). */
  wipeFiles(): Promise<unknown> | unknown;
};

const DB_FILE = "/replica.db";
/** The OS can take a moment to release the handles of a worker that was just terminated. */
const INSTALL_ATTEMPTS = 3;

export type OpenReplicaOptions = {
  poolDirectory: string;
  /** Wait between install attempts, ms. Tests pass 0. */
  retryDelayMs?: number;
};

/**
 * Installs the `opfs-sahpool` VFS in `poolDirectory` and opens the replica on it. Any failure
 * leaves the pool paused and rethrows: the host reports it and the tab falls back to memory.
 */
export async function openReplicaOnSqlite(
  sqlite3: Sqlite3Like,
  options: OpenReplicaOptions,
): Promise<OpenedReplica> {
  const retryDelayMs = options.retryDelayMs ?? 100;
  let pool: SahPoolLike | null = null;
  for (let attempt = 1; pool === null; attempt += 1) {
    try {
      // `preserveOnInitFailure` keeps the user's replica when init fails; `forceReinit...` makes
      // the next attempt run again instead of replaying the cached rejection. The second option
      // exists at runtime but not in the typings.
      pool = await sqlite3.installOpfsSAHPoolVfs({
        directory: options.poolDirectory,
        initialCapacity: 8,
        preserveOnInitFailure: true,
        forceReinitIfPreviouslyFailed: true,
      });
    } catch (error) {
      const retryable = error instanceof Error && error.name === "NoModificationAllowedError";
      if (!retryable || attempt >= INSTALL_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    }
  }
  const installed = pool;
  let core: SqliteReplicaCore;
  try {
    try {
      core = SqliteReplicaCore.open(new installed.OpfsSAHPoolDb(DB_FILE));
    } catch (error) {
      if (!(error instanceof CorruptReplicaError)) throw error;
      core = await resetCorruptReplica(installed);
    }
  } catch (error) {
    // `SqliteReplicaCore.open` already closed the database; the pool still holds its handles.
    await Promise.resolve(installed.pauseVfs()).catch(() => undefined);
    throw error;
  }
  return {
    store: core,
    rescueQueue: () => core.rescueQueue(),
    flushBodyAccess: () => core.flushBodyAccess(),
    replaceOfflineDraft: (draft) => core.replaceOfflineDraft(draft),
    replaceOfflineNoteDraft: (draft) => core.replaceOfflineNoteDraft(draft),
    shutdown: async () => {
      await core.flushBodyAccess().catch(() => undefined);
      core.close();
      await Promise.resolve(installed.pauseVfs()).catch(() => undefined);
    },
  };
}

/**
 * The file is not a readable database (`SQLITE_CORRUPT` / `SQLITE_NOTADB`, never a busy lock or
 * a newer schema): read what the outbox still holds, empty this profile's pool, open a fresh
 * database and put the rescued writes back. The engine bootstraps the rows again from Convex.
 */
async function resetCorruptReplica(pool: SahPoolLike): Promise<SqliteReplicaCore> {
  let rescued: RescuedQueue = { outbox: [], rejected: [] };
  try {
    rescued = rescueQueue(new pool.OpfsSAHPoolDb(DB_FILE));
  } catch (error) {
    console.warn("The corrupt replica's queued writes could not be read", error);
  }
  await pool.wipeFiles();
  const core = SqliteReplicaCore.open(new pool.OpfsSAHPoolDb(DB_FILE));
  const restored = await restoreQueue(core, rescued);
  console.warn(
    `The replica file was corrupt and was reset; ${restored} queued or draft item(s) were rescued`,
  );
  return core;
}

/** The real entry: loads the WASM, then opens the replica on OPFS. */
export async function openOpfsReplica(options: { poolDirectory: string }): Promise<OpenedReplica> {
  const { default: sqlite3InitModule } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = (await sqlite3InitModule()) as unknown as Sqlite3Like;
  return openReplicaOnSqlite(sqlite3, options);
}
