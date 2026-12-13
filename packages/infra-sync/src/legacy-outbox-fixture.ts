/// <reference lib="dom" />
import type { LocalRow, OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import type { LockManagerLike } from "./lock-manager";

// What `IndexedDbLocalStore` wrote before the SQLite replica, frozen here so tests can strand a
// record in the format `migrateLegacyIdbOutbox` reads. Nothing in production code writes it.
const DATABASE_NAME = "rumik-web-outbox";
const STORE_NAME = "outboxes";

export type LegacyOutboxInput = {
  profile: { deploymentUrl: string; userId: string; workspaceId: string };
  /** The pre-deploy tab that owned the record. */
  tabId: string;
  outbox?: OutboxItem[];
  rejected?: RejectedItem[];
  /** The optimistic row of a queued write, by the write's `operationId`. */
  optimistic?: [operationId: string, row: LocalRow][];
};

const promisify = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });

function openLegacyDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  const request = factory.open(DATABASE_NAME, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
  return promisify(request);
}

/** Writes one legacy record, as a pre-deploy tab left it behind. */
export async function writeLegacyOutbox(
  indexedDB: IDBFactory,
  input: LegacyOutboxInput,
): Promise<void> {
  const db = await openLegacyDatabase(indexedDB);
  try {
    const { deploymentUrl, userId, workspaceId } = input.profile;
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(
      {
        ...input.profile,
        tabId: input.tabId,
        outbox: input.outbox ?? [],
        rejected: input.rejected ?? [],
        optimistic: input.optimistic ?? [],
      },
      [deploymentUrl, userId, workspaceId, input.tabId],
    );
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
  } finally {
    db.close();
  }
}

/** How many legacy records the database still holds (0 when it was never created). */
export async function countLegacyOutboxes(indexedDB: IDBFactory): Promise<number> {
  const existing = await indexedDB.databases();
  if (!existing.some((database) => database.name === DATABASE_NAME)) return 0;
  const db = await openLegacyDatabase(indexedDB);
  try {
    const keys = await promisify(
      db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys(),
    );
    return keys.length;
  } finally {
    db.close();
  }
}

/** Holds the Web Lock a still-open pre-deploy tab would hold, until `release()`. */
export async function holdLegacyTabLock(
  locks: LockManagerLike,
  input: Pick<LegacyOutboxInput, "profile" | "tabId">,
): Promise<{ release(): void }> {
  const { deploymentUrl, userId, workspaceId } = input.profile;
  const name = `rumik-outbox:${JSON.stringify([deploymentUrl, userId, workspaceId, input.tabId])}`;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await new Promise<void>((acquired) => {
    void locks.request(name, {}, () => {
      acquired();
      return held;
    });
  });
  return { release };
}
