/// <reference lib="dom" />
import type { LocalRow, OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "./memory-local-store";

const DATABASE_NAME = "rumik-web-outbox";
const STORE_NAME = "outboxes";

/** Who a stored outbox belongs to. All three are part of the IndexedDB key. */
export type OutboxProfile = { deploymentUrl: string; userId: string; workspaceId: string };

/** The part of `navigator.locks` this store uses. */
export type LockManagerLike = {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T>;
};

export type IndexedDbLocalStoreOptions = OutboxProfile & {
  /** Defaults to the global `indexedDB`. */
  indexedDB?: IDBFactory;
  /** Defaults to `navigator.locks`. */
  locks?: LockManagerLike;
  /** Defaults to a random id. Tests pin it. */
  tabId?: string;
  /** Adopt the outboxes of closed tabs while opening. Defaults to `true`. */
  adoptOnOpen?: boolean;
  /** A failed IndexedDB write; the store keeps working in memory. Defaults to `console.error`. */
  onPersistError?: (error: unknown) => void;
};

/** One record per tab: what the tab still owes the server, and what the server refused. */
type StoredOutbox = OutboxProfile & {
  tabId: string;
  outbox: OutboxItem[];
  rejected: RejectedItem[];
  /** The optimistic row of a queued write, by the write's `operationId`. */
  optimistic: [operationId: string, row: LocalRow][];
};

type StoredKey = [deploymentUrl: string, userId: string, workspaceId: string, tabId: string];

function lockName(key: StoredKey): string {
  return `rumik-outbox:${JSON.stringify(key)}`;
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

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

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading the schema must not wait on this connection.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

/** Resolves with the release function once the lock is held; the lock lasts until it is called. */
function holdLock(locks: LockManagerLike, name: string): Promise<() => void> {
  return new Promise((granted, failed) => {
    locks
      .request(name, {}, () => new Promise<void>((release) => granted(release)))
      .catch((error: unknown) => failed(error));
  });
}

/**
 * The web replica: rows live in memory (they bootstrap again on every load), and what a reload
 * must not lose is written through to IndexedDB: the outbox, the rejected list and the optimistic
 * rows of the queued writes. The web is reliable, not offline: opening the web needs the network.
 *
 * Each tab owns one record under a tab id and holds a Web Lock named after it for as long as it
 * lives. A tab that finds the record of a tab whose lock is free (closed, reloaded or crashed)
 * adopts it. Two tabs never push the same queue; if a tab dies after a push but before the item
 * left its record, the adopter pushes it again and the server's `operationId` replay makes that a
 * no-op.
 */
export class IndexedDbLocalStore extends MemoryLocalStore {
  /** The optimistic row of every queued write, by `operationId`. */
  private optimistic = new Map<string, LocalRow>();
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly db: IDBDatabase,
    private readonly profile: OutboxProfile,
    private readonly tabId: string,
    private readonly locks: LockManagerLike,
    private readonly releaseLock: () => void,
    private readonly onPersistError: (error: unknown) => void,
  ) {
    super();
  }

  /** Opens the database, takes this tab's lock and adopts the outboxes of closed tabs. */
  static async open(options: IndexedDbLocalStoreOptions): Promise<IndexedDbLocalStore> {
    const factory = options.indexedDB ?? globalThis.indexedDB;
    const locks = options.locks ?? (globalThis.navigator?.locks as LockManagerLike | undefined);
    if (factory === undefined) throw new Error("IndexedDB is not available");
    if (locks === undefined) throw new Error("Web Locks are not available");
    const tabId = options.tabId ?? crypto.randomUUID();
    const profile = {
      deploymentUrl: options.deploymentUrl,
      userId: options.userId,
      workspaceId: options.workspaceId,
    };
    const db = await openDatabase(factory);
    let releaseLock: () => void;
    try {
      releaseLock = await holdLock(
        locks,
        lockName([profile.deploymentUrl, profile.userId, profile.workspaceId, tabId]),
      );
    } catch (error) {
      db.close();
      throw error;
    }
    const store = new IndexedDbLocalStore(
      db,
      profile,
      tabId,
      locks,
      releaseLock,
      options.onPersistError ?? ((error) => console.error("Outbox persistence failed", error)),
    );
    if (options.adoptOnOpen !== false) await store.adoptOrphans();
    return store;
  }

  /**
   * Takes over the outbox, rejected list and optimistic rows of every tab of this profile whose
   * lock is free. Returns how many tabs were adopted; the caller runs a sync round when it is not 0.
   */
  adoptOrphans(): Promise<number> {
    return this.run(async () => {
      let adopted = 0;
      for (const key of await this.foreignKeys()) {
        adopted += await this.locks.request(lockName(key), { ifAvailable: true }, async (lock) => {
          if (lock === null) return 0;
          return (await this.adopt(key)) ? 1 : 0;
        });
      }
      return adopted;
    }, 0);
  }

  /** Stops writing and releases this tab's lock. What is stored stays for the next tab to adopt. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.queue;
    this.db.close();
    this.releaseLock();
  }

  override async enqueue(item: OutboxItem, optimistic?: LocalRow): Promise<void> {
    await super.enqueue(item, optimistic);
    if (optimistic !== undefined) this.optimistic.set(item.operationId, copy(optimistic));
    await this.persist();
  }

  override async removeOutbox(operationId: string): Promise<void> {
    await super.removeOutbox(operationId);
    this.optimistic.delete(operationId);
    await this.persist();
  }

  override async bumpAttempts(operationId: string): Promise<number> {
    const attempts = await super.bumpAttempts(operationId);
    await this.persist();
    return attempts;
  }

  override async reject(
    item: OutboxItem,
    code: string,
    message: string,
    rejectedAt: number,
  ): Promise<void> {
    await super.reject(item, code, message, rejectedAt);
    this.optimistic.delete(item.operationId);
    await this.persist();
  }

  override async dismissRejected(operationId: string): Promise<void> {
    await super.dismissRejected(operationId);
    await this.persist();
  }

  override async purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    await super.purgeScope(scopeKey, rejectedAt);
    const queued = new Set(this.outbox.map((item) => item.operationId));
    for (const operationId of this.optimistic.keys()) {
      if (!queued.has(operationId)) this.optimistic.delete(operationId);
    }
    await this.persist();
  }

  /**
   * Sign-out: empties the replica and deletes every stored outbox of this deployment and user, in
   * every workspace and tab, so the next member of this browser reads none of it.
   */
  override async clear(): Promise<void> {
    await super.clear();
    this.optimistic.clear();
    await this.run(async () => {
      const tx = this.db.transaction(STORE_NAME, "readwrite");
      const objectStore = tx.objectStore(STORE_NAME);
      for (const key of await promisify(objectStore.getAllKeys())) {
        const stored = key as StoredKey;
        if (stored[0] === this.profile.deploymentUrl && stored[1] === this.profile.userId) {
          objectStore.delete(key);
        }
      }
      await finished(tx);
    }, undefined);
  }

  private get key(): StoredKey {
    return [this.profile.deploymentUrl, this.profile.userId, this.profile.workspaceId, this.tabId];
  }

  private snapshot(): StoredOutbox {
    return {
      ...this.profile,
      tabId: this.tabId,
      outbox: copy(this.outbox),
      rejected: copy(this.rejected),
      optimistic: [...this.optimistic].map(([id, row]) => [id, copy(row)]),
    };
  }

  /** Writes this tab's record, or deletes it when the tab owes and holds nothing. */
  private putOwn(objectStore: IDBObjectStore): void {
    const record = this.snapshot();
    if (record.outbox.length === 0 && record.rejected.length === 0) {
      objectStore.delete(this.key);
    } else {
      objectStore.put(record, this.key);
    }
  }

  private persist(): Promise<void> {
    return this.run(async () => {
      if (this.closed) return;
      const tx = this.db.transaction(STORE_NAME, "readwrite");
      this.putOwn(tx.objectStore(STORE_NAME));
      await finished(tx);
    }, undefined);
  }

  /** Runs one task at a time, in call order. A failure is reported and `fallback` is returned. */
  private run<T>(task: () => Promise<T>, fallback: T): Promise<T> {
    const next = this.queue.then(task).catch((error: unknown) => {
      this.onPersistError(error);
      return fallback;
    });
    this.queue = next;
    return next;
  }

  private async foreignKeys(): Promise<StoredKey[]> {
    if (this.closed) return [];
    const tx = this.db.transaction(STORE_NAME, "readonly");
    const keys = (await promisify(tx.objectStore(STORE_NAME).getAllKeys())) as StoredKey[];
    return keys.filter(
      (key) =>
        key[0] === this.profile.deploymentUrl &&
        key[1] === this.profile.userId &&
        key[2] === this.profile.workspaceId &&
        key[3] !== this.tabId,
    );
  }

  /**
   * Moves one foreign record into this tab in one transaction: the merged record is written and
   * the foreign one deleted together, so the items are never in two records, nor in none.
   */
  private async adopt(key: StoredKey): Promise<boolean> {
    const tx = this.db.transaction(STORE_NAME, "readwrite");
    const objectStore = tx.objectStore(STORE_NAME);
    const foreign = (await promisify(objectStore.get(key))) as StoredOutbox | undefined;
    if (foreign === undefined) return false;
    this.merge(foreign);
    this.putOwn(objectStore);
    objectStore.delete(key);
    await finished(tx);
    return true;
  }

  private merge(foreign: StoredOutbox): void {
    const queued = new Set(this.outbox.map((item) => item.operationId));
    const added = foreign.outbox.filter((item) => !queued.has(item.operationId));
    this.outbox.push(...copy(added));
    const rejected = new Set(this.rejected.map((item) => item.operationId));
    this.rejected.push(...copy(foreign.rejected.filter((item) => !rejected.has(item.operationId))));
    // The adopted rows go back oldest write first, and never over a newer row this tab queued.
    const rows = new Map(foreign.optimistic);
    for (const item of [...added].sort((a, b) => a.createdAt - b.createdAt)) {
      const row = rows.get(item.operationId);
      if (row === undefined || this.optimistic.has(item.operationId)) continue;
      this.optimistic.set(item.operationId, copy(row));
      const superseded = this.outbox.some((other) => {
        const otherRow = this.optimistic.get(other.operationId);
        return (
          other.createdAt > item.createdAt &&
          otherRow?.table === row.table &&
          otherRow.id === row.id
        );
      });
      if (!superseded) this.putRow(copy(row));
    }
  }
}
