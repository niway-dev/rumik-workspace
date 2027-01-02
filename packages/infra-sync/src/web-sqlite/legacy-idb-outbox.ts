/// <reference lib="dom" />
import type { ILocalStore, LocalRow, OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import { enqueueOnce } from "./protocol";

// The format the web's IndexedDB outbox (`IndexedDbLocalStore`, removed) wrote before the SQLite
// replica. It is frozen: this module only reads and deletes it, and tests write it through
// `legacy-outbox-fixture.ts`.
const DATABASE_NAME = "rumik-web-outbox";
const STORE_NAME = "outboxes";

type LegacyKey = [deploymentUrl: string, userId: string, workspaceId: string, tabId: string];

/** One record per pre-deploy tab: what the tab still owed the server. */
type LegacyRecord = {
  outbox: OutboxItem[];
  rejected: RejectedItem[];
  optimistic: [operationId: string, row: LocalRow][];
};

/** The Web Lock a pre-deploy tab held for as long as it lived. */
export function legacyOutboxLockName(key: LegacyKey): string {
  return `rumik-outbox:${JSON.stringify(key)}`;
}

/** The part of `navigator.locks` the migration uses. */
export type LegacyLockManager = {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
};

export type LegacyMigrationOptions = {
  profile: { deploymentUrl: string; userId: string; workspaceId: string };
  /** The SQLite replica the stranded writes move into. */
  store: ILocalStore;
  /** Defaults to the global `indexedDB`; `undefined` (a browser without it) migrates nothing. */
  indexedDB?: IDBFactory;
  /** Defaults to `navigator.locks`; `undefined` migrates nothing. */
  locks?: LegacyLockManager;
};

export type LegacyMigrationResult = {
  /** Records now in SQLite (their IndexedDB copy is deleted, or retried by a later open). */
  migrated: number;
  /** Records of a pre-deploy tab that is still open: its lock was not free. */
  skipped: number;
  /** Records that stay in IndexedDB because something threw. */
  failed: number;
};

const globalIndexedDb = (): IDBFactory | undefined =>
  typeof indexedDB === "undefined" ? undefined : indexedDB;
const globalLocks = (): LegacyLockManager | undefined =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Opens the legacy database only if it exists. `open` would create an empty one, so the upgrade
 * that creates it is aborted: a member who never used the old store leaves nothing behind.
 */
function openExisting(factory: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, 1);
    let absent = false;
    request.onupgradeneeded = () => {
      absent = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => {
      if (absent) resolve(null);
      else reject(request.error ?? new Error("IndexedDB open failed"));
    };
  });
}

async function keysOf(db: IDBDatabase): Promise<LegacyKey[]> {
  const tx = db.transaction(STORE_NAME, "readonly");
  return (await promisify(tx.objectStore(STORE_NAME).getAllKeys())) as LegacyKey[];
}

/**
 * Moves what the pre-deploy tabs of this member left in IndexedDB into the SQLite replica
 * (spec 5.1). Each record is moved under the lock its old tab held, across the read, the commit to
 * SQLite and the delete, so an old tab that is still open can never adopt the same record. A
 * record whose lock is not free belongs to a live tab and stays.
 *
 * A write that failed to leave IndexedDB after the commit is imported again by a later open, which
 * `enqueueOnce` and the server's `operationId` replay make a no-op. Nothing here throws: a
 * failure leaves the record where it was and never blocks opening the replica.
 */
export async function migrateLegacyIdbOutbox(
  options: LegacyMigrationOptions,
): Promise<LegacyMigrationResult> {
  const result: LegacyMigrationResult = { migrated: 0, skipped: 0, failed: 0 };
  const factory = "indexedDB" in options ? options.indexedDB : globalIndexedDb();
  const locks = "locks" in options ? options.locks : globalLocks();
  if (factory === undefined || locks === undefined) return result;

  let db: IDBDatabase | null = null;
  try {
    const opened = await openExisting(factory);
    if (opened === null) return result;
    db = opened;
    const { deploymentUrl, userId, workspaceId } = options.profile;
    const keys = (await keysOf(db)).filter(
      (key) => key[0] === deploymentUrl && key[1] === userId && key[2] === workspaceId,
    );
    for (const key of keys) {
      try {
        const outcome = await locks.request(
          legacyOutboxLockName(key),
          { ifAvailable: true },
          async (lock) => (lock === null ? "skipped" : await transfer(opened, key, options.store)),
        );
        result[outcome] += 1;
      } catch (error) {
        console.warn("A legacy outbox record could not be migrated", error);
        result.failed += 1;
      }
    }
  } catch (error) {
    console.warn("The legacy outbox could not be read", error);
    result.failed += 1;
  } finally {
    db?.close();
  }
  return result;
}

/** read -> SQLite commit -> IndexedDB delete, for one record whose lock is held. */
async function transfer(
  db: IDBDatabase,
  key: LegacyKey,
  store: ILocalStore,
): Promise<"migrated" | "failed"> {
  const record = (await promisify(
    db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key),
  )) as LegacyRecord | undefined;
  if (record === undefined) return "migrated";

  try {
    await commit(store, record);
  } catch (error) {
    // Nothing was deleted: the next open imports the record again, minus what already landed.
    console.warn("A legacy outbox record could not be committed to the replica", error);
    return "failed";
  }

  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(key);
    await finished(tx);
  } catch (error) {
    console.warn("A migrated legacy outbox record could not be deleted", error);
  }
  return "migrated";
}

/** Writes one record into SQLite: its outbox with the optimistic rows, then its rejected list. */
async function commit(store: ILocalStore, record: LegacyRecord): Promise<void> {
  const optimistic = new Map(record.optimistic);
  const queue = [...record.outbox].sort((a, b) => a.createdAt - b.createdAt);
  for (const item of queue) {
    let row = optimistic.get(item.operationId);
    if (row !== undefined) {
      const current = await store.getRow(row.table, row.id);
      // A row the server has since moved past is not shown again: the push would conflict.
      const stale = current !== null && current.rev > row.rev;
      // A later queued write to the same row carries the newer optimistic state.
      const superseded = queue.some((other) => {
        const otherRow = optimistic.get(other.operationId);
        return (
          other.createdAt > item.createdAt &&
          otherRow?.table === row?.table &&
          otherRow?.id === row?.id
        );
      });
      if (stale || superseded) row = undefined;
    }
    await enqueueOnce(store, item, row);
  }
  const held = new Set((await store.listRejected()).map((entry) => entry.operationId));
  for (const entry of record.rejected) {
    if (held.has(entry.operationId)) continue;
    const { code, message, rejectedAt, ...item } = entry;
    await store.reject(item, code, message, rejectedAt);
  }
}

// See docs/features/scoped-sync.md (Decisions: sign-out wipes).
export async function hasLegacyIdbOutbox(
  member: { deploymentUrl: string; userId: string },
  options: { indexedDB?: IDBFactory } = {},
): Promise<boolean> {
  const factory = "indexedDB" in options ? options.indexedDB : globalIndexedDb();
  if (factory === undefined) return false;
  const db = await openExisting(factory);
  if (db === null) return false;
  try {
    return (await keysOf(db)).some(
      (key) => key[0] === member.deploymentUrl && key[1] === member.userId,
    );
  } finally {
    db.close();
  }
}

/**
 * Sign-out: deletes every legacy record of this member in this deployment, in every workspace.
 * It takes no locks: the sign-out broadcast already retired the pre-deploy tabs. Never throws.
 */
export async function clearLegacyIdbOutbox(
  member: { deploymentUrl: string; userId: string },
  options: { indexedDB?: IDBFactory } = {},
): Promise<void> {
  const factory = "indexedDB" in options ? options.indexedDB : globalIndexedDb();
  if (factory === undefined) return;
  let db: IDBDatabase | null = null;
  try {
    db = await openExisting(factory);
    if (db === null) return;
    const keys = (await keysOf(db)).filter(
      (key) => key[0] === member.deploymentUrl && key[1] === member.userId,
    );
    if (keys.length === 0) return;
    const tx = db.transaction(STORE_NAME, "readwrite");
    for (const key of keys) tx.objectStore(STORE_NAME).delete(key);
    await finished(tx);
  } catch (error) {
    console.warn("The legacy outbox could not be cleared", error);
  } finally {
    db?.close();
  }
}
