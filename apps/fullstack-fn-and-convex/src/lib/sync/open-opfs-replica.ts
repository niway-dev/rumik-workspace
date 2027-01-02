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
import { UnrebuiltReplicaError, type OpenedReplica } from "./sqlite-worker-host";

/** The part of the module `@sqlite.org/sqlite-wasm` returns that the replica uses. */
export type Sqlite3Like = {
  installOpfsSAHPoolVfs(options: object): Promise<SahPoolLike>;
};

export type SahPoolLike = {
  OpfsSAHPoolDb: new (filename: string) => Oo1DatabaseLike;
  pauseVfs(): Promise<unknown> | unknown;
  /** Empties every file of this pool and keeps the VFS installed (`removeVfs` would unregister it). */
  wipeFiles(): Promise<unknown> | unknown;
  exportFile(name: string): Uint8Array;
};

type CopyDirectoryLike = {
  getDirectoryHandle(name: string, options: { create: true }): Promise<CopyDirectoryLike>;
  getFileHandle(
    name: string,
    options: { create: boolean },
  ): Promise<{
    getFile(): Promise<{ text(): Promise<string> }>;
    createSyncAccessHandle(): Promise<CopyHandleLike>;
  }>;
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterable<string>;
};

type CopyHandleLike = {
  write(bytes: Uint8Array, options: { at: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
};

const DB_FILE = "/replica.db";
const DAMAGED_COPY = /^replica-damaged-(\d+)\.db$/;
const RESCUE_FILE = /^replica-rescue-\d+\.json$/;
const ALL_TABLES = ["outbox", "rejected_outbox", "offline_doc_drafts", "offline_note_drafts"];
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
  let unrecovered = false;
  try {
    let opened: SqliteReplicaCore | null = null;
    try {
      opened = SqliteReplicaCore.open(new installed.OpfsSAHPoolDb(DB_FILE));
      unrecovered = await restorePending(opened, options.poolDirectory);
      core = opened;
    } catch (error) {
      opened?.close();
      if (!(error instanceof CorruptReplicaError)) throw error;
      const rebuilt = await rebuildCorruptReplica(installed, options.poolDirectory);
      core = rebuilt.core;
      unrecovered = (rebuilt.queue.unreadable?.length ?? 0) > 0;
    }
  } catch (error) {
    // `SqliteReplicaCore.open` already closed the database; the pool still holds its handles.
    await Promise.resolve(installed.pauseVfs()).catch(() => undefined);
    throw error;
  }
  return {
    store: core,
    unrecovered,
    rescueQueue: () => core.rescueQueue(),
    flushBodyAccess: () => core.flushBodyAccess(),
    replaceOfflineDraft: (draft) => core.replaceOfflineDraft(draft),
    replaceOfflineNoteDraft: (draft) => core.replaceOfflineNoteDraft(draft),
    reset: async (live) => {
      core.close();
      const rebuilt = await rebuildCorruptReplica(installed, options.poolDirectory, live);
      rebuilt.core.close();
      return rebuilt.queue;
    },
    shutdown: async () => {
      await core.flushBodyAccess().catch(() => undefined);
      core.close();
      await Promise.resolve(installed.pauseVfs()).catch(() => undefined);
    },
  };
}

// docs/features/scoped-sync.md#decisions: rescue file, then copy, then wipe, then restore.
async function rebuildCorruptReplica(
  pool: SahPoolLike,
  poolDirectory: string,
  live?: RescuedQueue,
): Promise<{ core: SqliteReplicaCore; queue: RescuedQueue }> {
  let file: RescuedQueue = { outbox: [], rejected: [], unreadable: ALL_TABLES };
  try {
    file = rescueQueue(new pool.OpfsSAHPoolDb(DB_FILE));
  } catch (error) {
    console.warn("The corrupt replica's queued writes could not be read", error);
  }
  const lost =
    live === undefined
      ? (file.unreadable ?? [])
      : (file.unreadable ?? []).filter((table) => live.unreadable?.includes(table));
  let queue = mergeQueues(
    [live, file].flatMap((source) => (source ? [{ ...source, unreadable: lost }] : [])),
  );
  try {
    const directory = await openDirectory(poolDirectory);
    const pending = await readRescueFiles(directory);
    queue = mergeQueues([queue, ...pending.queues]);
    const name = `replica-rescue-${Date.now()}.json`;
    await writeFile(directory, name, new TextEncoder().encode(JSON.stringify(queue)));
    const copy = await keepDamagedCopy(directory, pool.exportFile(DB_FILE));
    await pool.wipeFiles();
    const core = SqliteReplicaCore.open(new pool.OpfsSAHPoolDb(DB_FILE));
    if (!(await restoreAll(core, queue))) {
      core.close();
      throw new Error("Not every rescued item could be written into the fresh replica");
    }
    await removeFiles(directory, [...pending.names, name]);
    console.warn(`The replica file was corrupt and was reset; it is kept as ${copy}`);
    return { core, queue };
  } catch (error) {
    throw new UnrebuiltReplicaError(queue, error);
  }
}

async function restorePending(core: SqliteReplicaCore, poolDirectory: string): Promise<boolean> {
  let directory: CopyDirectoryLike;
  let pending: Awaited<ReturnType<typeof readRescueFiles>>;
  try {
    directory = await openDirectory(poolDirectory);
    pending = await readRescueFiles(directory);
  } catch (error) {
    console.warn("The rescue files could not be listed", error);
    return false;
  }
  if (pending.names.length === 0) return false;
  const queue = mergeQueues(pending.queues);
  if (!(await restoreAll(core, queue))) return true;
  await removeFiles(directory, pending.names);
  return (queue.unreadable?.length ?? 0) > 0;
}

async function restoreAll(core: SqliteReplicaCore, queue: RescuedQueue): Promise<boolean> {
  await restoreQueue(core, queue);
  const held = core.rescueQueue();
  return (
    covers(held.outbox, queue.outbox, (item) => item.operationId) &&
    covers(held.rejected, queue.rejected, (item) => item.operationId) &&
    covers(held.docDrafts, queue.docDrafts, (draft) => draft.docId) &&
    covers(held.noteDrafts, queue.noteDrafts, (draft) => draft.noteId)
  );
}

function covers<T>(held: T[] = [], wanted: T[] = [], idOf: (item: T) => string): boolean {
  const ids = new Set(held.map(idOf));
  return wanted.every((item) => ids.has(idOf(item)));
}

function mergeQueues(queues: RescuedQueue[]): RescuedQueue {
  const union = <T>(lists: (T[] | undefined)[], idOf: (item: T) => string): T[] => {
    const byId = new Map<string, T>();
    for (const item of lists.flatMap((list) => list ?? [])) {
      if (!byId.has(idOf(item))) byId.set(idOf(item), item);
    }
    return [...byId.values()];
  };
  const unreadable = [...new Set(queues.flatMap((queue) => queue.unreadable ?? []))];
  return {
    outbox: union(
      queues.map((queue) => queue.outbox),
      (item) => item.operationId,
    ).sort((a, b) => a.createdAt - b.createdAt),
    rejected: union(
      queues.map((queue) => queue.rejected),
      (item) => item.operationId,
    ),
    docDrafts: union(
      queues.map((queue) => queue.docDrafts),
      (draft) => draft.docId,
    ),
    noteDrafts: union(
      queues.map((queue) => queue.noteDrafts),
      (draft) => draft.noteId,
    ),
    ...(unreadable.length === 0 ? {} : { unreadable }),
  };
}

async function openDirectory(path: string): Promise<CopyDirectoryLike> {
  let directory = (await navigator.storage.getDirectory()) as unknown as CopyDirectoryLike;
  for (const part of path.split("/").filter(Boolean)) {
    directory = await directory.getDirectoryHandle(part, { create: true });
  }
  return directory;
}

async function fileNames(directory: CopyDirectoryLike, pattern: RegExp): Promise<string[]> {
  const names: string[] = [];
  for await (const name of directory.keys()) {
    if (pattern.test(name)) names.push(name);
  }
  return names;
}

async function readRescueFiles(
  directory: CopyDirectoryLike,
): Promise<{ names: string[]; queues: RescuedQueue[] }> {
  const names: string[] = [];
  const queues: RescuedQueue[] = [];
  for (const name of await fileNames(directory, RESCUE_FILE)) {
    try {
      const file = await directory.getFileHandle(name, { create: false });
      queues.push(JSON.parse(await (await file.getFile()).text()) as RescuedQueue);
      names.push(name);
    } catch (error) {
      console.warn(`The rescue file ${name} could not be read and stays`, error);
    }
  }
  return { names, queues };
}

async function writeFile(directory: CopyDirectoryLike, name: string, bytes: Uint8Array) {
  const file = await directory.getFileHandle(name, { create: true });
  try {
    const handle = await file.createSyncAccessHandle();
    try {
      if (handle.write(bytes, { at: 0 }) !== bytes.byteLength) {
        throw new Error(`${name} was cut short`);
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
}

async function removeFiles(directory: CopyDirectoryLike, names: string[]): Promise<void> {
  for (const name of names) await directory.removeEntry(name).catch(() => undefined);
}

async function keepDamagedCopy(directory: CopyDirectoryLike, bytes: Uint8Array): Promise<string> {
  const name = `replica-damaged-${Date.now()}.db`;
  await writeFile(directory, name, bytes);
  const stampOf = (copy: string) => Number(DAMAGED_COPY.exec(copy)?.[1]);
  const copies = (await fileNames(directory, DAMAGED_COPY)).sort((a, b) => stampOf(a) - stampOf(b));
  await removeFiles(directory, copies.slice(1, -2));
  return name;
}

/** The real entry: loads the WASM, then opens the replica on OPFS. */
export async function openOpfsReplica(options: { poolDirectory: string }): Promise<OpenedReplica> {
  const { default: sqlite3InitModule } = await import("@sqlite.org/sqlite-wasm");
  const sqlite3 = (await sqlite3InitModule()) as unknown as Sqlite3Like;
  return openReplicaOnSqlite(sqlite3, options);
}
