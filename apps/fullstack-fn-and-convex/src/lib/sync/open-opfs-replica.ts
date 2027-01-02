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
  /** The raw bytes of one pool file, readable or not as a database. */
  exportFile(name: string): Uint8Array;
};

type CopyDirectoryLike = {
  getDirectoryHandle(name: string, options: { create: true }): Promise<CopyDirectoryLike>;
  getFileHandle(
    name: string,
    options: { create: true },
  ): Promise<{ createSyncAccessHandle(): Promise<CopyHandleLike> }>;
  removeEntry(name: string): Promise<void>;
};

type CopyHandleLike = {
  write(bytes: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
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
      core = await resetCorruptReplica(installed, options.poolDirectory);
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
    reset: async () => {
      core.close();
      (await resetCorruptReplica(installed, options.poolDirectory)).close();
    },
    shutdown: async () => {
      await core.flushBodyAccess().catch(() => undefined);
      core.close();
      await Promise.resolve(installed.pauseVfs()).catch(() => undefined);
    },
  };
}

// docs/features/scoped-sync.md#decisions: the damaged file is copied before the pool is emptied.
async function resetCorruptReplica(
  pool: SahPoolLike,
  poolDirectory: string,
): Promise<SqliteReplicaCore> {
  let rescued: RescuedQueue = { outbox: [], rejected: [] };
  try {
    rescued = rescueQueue(new pool.OpfsSAHPoolDb(DB_FILE));
  } catch (error) {
    console.warn("The corrupt replica's queued writes could not be read", error);
  }
  const copy = await keepDamagedFile(poolDirectory, pool.exportFile(DB_FILE));
  await pool.wipeFiles();
  const core = SqliteReplicaCore.open(new pool.OpfsSAHPoolDb(DB_FILE));
  const restored = await restoreQueue(core, rescued);
  console.warn(
    `The replica file was corrupt and was reset; ${restored} queued or draft item(s) were rescued, the damaged file is kept as ${copy}`,
  );
  return core;
}

async function keepDamagedFile(poolDirectory: string, bytes: Uint8Array): Promise<string> {
  let directory = (await navigator.storage.getDirectory()) as unknown as CopyDirectoryLike;
  for (const part of poolDirectory.split("/").filter(Boolean)) {
    directory = await directory.getDirectoryHandle(part, { create: true });
  }
  const name = `replica-damaged-${Date.now()}.db`;
  const file = await directory.getFileHandle(name, { create: true });
  try {
    const handle = await file.createSyncAccessHandle();
    try {
      if (handle.write(bytes, { at: 0 }) !== bytes.byteLength) {
        throw new Error("The copy of the damaged replica was cut short");
      }
      handle.truncate(bytes.byteLength);
      handle.flush();
    } finally {
      handle.close();
    }
  } catch (error) {
    await directory.removeEntry(name).catch(() => undefined);
    throw error;
  }
  return name;
}

/** The real entry: loads the WASM, then opens the replica on OPFS. */
export async function openOpfsReplica(options: { poolDirectory: string }): Promise<OpenedReplica> {
  const { default: sqlite3InitModule } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = (await sqlite3InitModule()) as unknown as Sqlite3Like;
  return openReplicaOnSqlite(sqlite3, options);
}
