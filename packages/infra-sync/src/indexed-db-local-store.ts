/// <reference lib="dom" />
import type { LocalRow, OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "./memory-local-store";

const DATABASE_NAME = "rumik-web-outbox";
const STORE_NAME = "outboxes";
const SIGN_OUT_CHANNEL = "rumik-outbox-sign-out";

/** Who a stored outbox belongs to. All three are part of the IndexedDB key. */
export type OutboxProfile = { deploymentUrl: string; userId: string; workspaceId: string };

/** The part of `navigator.locks` this store uses. */
export type LockManagerLike = {
  request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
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
  /** Called after a tab that was still open when this one started has closed and been adopted. */
  onAdopted?: () => void;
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

/**
 * Resolves with the release function once the lock is held; the lock lasts until it is called.
 * Releasing resolves when the browser reports the lock free, so a tab that waits for it can be
 * sure its record is adoptable.
 */
function holdLock(locks: LockManagerLike, name: string): Promise<() => Promise<void>> {
  return new Promise((granted, failed) => {
    const done: Promise<void> = locks
      .request(
        name,
        {},
        () =>
          new Promise<void>((release) => {
            granted(() => {
              release();
              return done.catch(() => undefined);
            });
          }),
      )
      .then(() => undefined);
    done.catch((error: unknown) => failed(error));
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
  /** Set by `close()` once its turn in the queue comes: later writes are skipped. */
  private closed = false;
  private closing = false;
  private closePromise: Promise<void> | null = null;
  /** Set by sign-out here or in another tab: nothing is written or adopted any more. */
  private retired = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** Pending requests for the lock of a tab that is still open, by lock name. */
  private watching = new Map<string, AbortController>();

  private constructor(
    private readonly db: IDBDatabase,
    private readonly profile: OutboxProfile,
    private readonly tabId: string,
    private readonly locks: LockManagerLike,
    private readonly releaseLock: () => Promise<void>,
    private readonly onPersistError: (error: unknown) => void,
    private readonly onAdopted: () => void,
    private readonly signOutChannel: BroadcastChannel | null,
  ) {
    super();
    if (signOutChannel !== null) {
      signOutChannel.onmessage = (event: MessageEvent) => {
        const data = event.data as { deploymentUrl?: string; userId?: string; tabId?: string };
        if (
          data.tabId === this.tabId ||
          data.deploymentUrl !== this.profile.deploymentUrl ||
          data.userId !== this.profile.userId
        ) {
          return;
        }
        // Another tab signed this member out: its session is gone, so this tab's queue can never
        // be pushed, and it must not write the member's text back to disk.
        this.retire();
        // A write this tab made after the signing-out tab deleted its records re-created this
        // tab's record; delete it too.
        void this.run(async () => {
          await this.forget();
          if (this.closed) return;
          await this.deleteOwnRecord();
        }, undefined);
      };
    }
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
    let releaseLock: () => Promise<void>;
    try {
      releaseLock = await holdLock(
        locks,
        lockName([profile.deploymentUrl, profile.userId, profile.workspaceId, tabId]),
      );
    } catch (error) {
      db.close();
      throw error;
    }
    // Sign-out still clears this tab without the channel; only the other tabs are not told.
    let channel: BroadcastChannel | null = null;
    try {
      channel =
        typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(SIGN_OUT_CHANNEL);
    } catch {
      channel = null;
    }
    // Node keeps a process alive for an open channel; a browser has no `unref`.
    (channel as unknown as { unref?: () => void } | null)?.unref?.();
    const store = new IndexedDbLocalStore(
      db,
      profile,
      tabId,
      locks,
      releaseLock,
      options.onPersistError ?? ((error) => console.error("Outbox persistence failed", error)),
      options.onAdopted ?? (() => {}),
      channel,
    );
    if (options.adoptOnOpen !== false) await store.adoptOrphans();
    return store;
  }

  /**
   * Takes over the outbox, rejected list and optimistic rows of every tab of this profile whose
   * lock is free. Returns how many tabs were adopted; the caller runs a sync round when it is not
   * 0. A tab that is still open is watched instead: when it closes it is adopted and `onAdopted`
   * runs, so a queue is not stranded until the next time this tab is shown.
   */
  adoptOrphans(): Promise<number> {
    return this.run(async () => {
      let adopted = 0;
      for (const key of await this.foreignKeys()) {
        if (this.closing || this.stopped) break;
        try {
          const taken = await this.locks.request(
            lockName(key),
            { ifAvailable: true },
            async (lock) => (lock === null ? null : this.adopt(key)),
          );
          if (taken === null) this.watch(key);
          else if (taken) adopted += 1;
        } catch (error) {
          // The records adopted so far are already in this tab: report them, and stop here.
          this.onPersistError(error);
          break;
        }
      }
      return this.retired || this.closing ? 0 : adopted;
    }, 0);
  }

  /**
   * Writes everything asked of the store before this call, then stops writing and releases this
   * tab's lock. What is stored stays for the next tab to adopt.
   */
  close(): Promise<void> {
    this.closePromise ??= this.shutDown();
    return this.closePromise;
  }

  private async shutDown(): Promise<void> {
    this.closing = true;
    this.stopWatching();
    await this.run(async () => {
      // A sign-out heard while this close was waiting behind a write: that write may have put the
      // record back after the signing-out tab deleted it, and the delete queued by the message
      // would run after the database is closed.
      if (this.retired) await this.deleteOwnRecord();
      this.closed = true;
      this.db.close();
    }, undefined);
    // Open until the queue is empty, so a sign-out heard during the close is still acted on.
    this.signOutChannel?.close();
    await this.releaseLock();
  }

  private async deleteOwnRecord(): Promise<void> {
    const tx = this.db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(this.key);
    await finished(tx);
  }

  override enqueue(item: OutboxItem, optimistic?: LocalRow): Promise<void> {
    return this.write(
      super.enqueue(item, optimistic).then(() => {
        if (optimistic !== undefined) this.optimistic.set(item.operationId, copy(optimistic));
      }),
    );
  }

  override removeOutbox(operationId: string): Promise<void> {
    return this.write(
      super.removeOutbox(operationId).then(() => {
        this.optimistic.delete(operationId);
      }),
    );
  }

  override bumpAttempts(operationId: string): Promise<number> {
    return this.write(super.bumpAttempts(operationId));
  }

  override reject(
    item: OutboxItem,
    code: string,
    message: string,
    rejectedAt: number,
  ): Promise<void> {
    return this.write(
      super.reject(item, code, message, rejectedAt).then(() => {
        this.optimistic.delete(item.operationId);
      }),
    );
  }

  override dismissRejected(operationId: string): Promise<void> {
    return this.write(super.dismissRejected(operationId));
  }

  override purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    // In the queue, behind any adoption in flight: an adoption finishing later would put the
    // purged scope's items and rows back.
    const purged = this.run(
      () =>
        super.purgeScope(scopeKey, rejectedAt).then(() => {
          const queued = new Set(this.outbox.map((item) => item.operationId));
          for (const operationId of this.optimistic.keys()) {
            if (!queued.has(operationId)) this.optimistic.delete(operationId);
          }
        }),
      undefined,
    );
    return this.write(purged);
  }

  /**
   * Sign-out: empties the replica and deletes every stored outbox of this deployment and user, in
   * every workspace and tab, so the next member of this browser reads none of it. Then this store
   * writes and adopts nothing more, and the member's other open tabs are told to do the same. It
   * runs after any adoption already in flight, so that adoption cannot refill the replica.
   */
  override async clear(): Promise<void> {
    this.retire();
    try {
      this.signOutChannel?.postMessage({ ...this.profile, tabId: this.tabId });
    } catch {
      // A channel that was closed with the store: this tab's own records are still deleted below.
    }
    await this.run(async () => {
      await this.forget();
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

  /** No write goes to disk any more. */
  private get stopped(): boolean {
    return this.closed || this.retired;
  }

  private retire(): void {
    this.retired = true;
    this.stopWatching();
  }

  private stopWatching(): void {
    for (const controller of this.watching.values()) controller.abort();
  }

  /** Empties the in-memory replica (rows, outbox, rejected list, optimistic rows). */
  private async forget(): Promise<void> {
    await super.clear();
    this.optimistic.clear();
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

  /** Writes a record as this tab's, or deletes it when the tab owes and holds nothing. */
  private putOwn(objectStore: IDBObjectStore, record: StoredOutbox): void {
    if (record.outbox.length === 0 && record.rejected.length === 0) {
      objectStore.delete(this.key);
    } else {
      objectStore.put(record, this.key);
    }
  }

  /**
   * Queues the write of this tab's record right now, behind the in-memory change it follows, and
   * resolves with that change's result once the record is on disk. Queuing in the same tick as the
   * call is what lets `close()` flush a change that was asked for just before it: the write is
   * ahead of the close in the queue. A rejected change (a bad row) writes nothing new.
   */
  private async write<T>(change: Promise<T>): Promise<T> {
    const settled = change.then(
      () => true,
      () => false,
    );
    const persisted = this.run(async () => {
      if (!(await settled) || this.stopped) return;
      const tx = this.db.transaction(STORE_NAME, "readwrite");
      this.putOwn(tx.objectStore(STORE_NAME), this.snapshot());
      await finished(tx);
    }, undefined);
    const value = await change;
    await persisted;
    return value;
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
    if (this.closing || this.stopped) return [];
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

  /** Waits for the lock of a tab that is still open, then adopts that tab once it is gone. */
  private watch(key: StoredKey): void {
    const name = lockName(key);
    if (this.watching.has(name) || this.closing || this.stopped) return;
    const controller = new AbortController();
    this.watching.set(name, controller);
    this.locks
      .request(name, { signal: controller.signal }, async () => {
        const adopted = await this.run(
          async () => (this.closing || this.stopped ? false : await this.adopt(key)),
          false,
        );
        if (adopted === true && !this.retired) this.onAdopted();
      })
      .catch(() => {
        // Aborted by `close()` or sign-out.
      })
      .finally(() => this.watching.delete(name));
  }

  /**
   * Moves one foreign record into this tab in one transaction: the merged record is written and
   * the foreign one deleted together, so the items are never in two records, nor in none. The
   * memory is changed only after the transaction committed: an aborted one leaves the items in the
   * foreign record and out of this tab, so no other tab can adopt and push them twice.
   */
  private async adopt(key: StoredKey): Promise<boolean> {
    const tx = this.db.transaction(STORE_NAME, "readwrite");
    const objectStore = tx.objectStore(STORE_NAME);
    const foreign = (await promisify(objectStore.get(key))) as StoredOutbox | undefined;
    if (foreign === undefined) return false;
    // (an empty foreign record is still deleted below)
    const queued = new Set(this.outbox.map((item) => item.operationId));
    const added = copy(foreign.outbox.filter((item) => !queued.has(item.operationId)));
    const held = new Set(this.rejected.map((item) => item.operationId));
    const addedRejected = copy(foreign.rejected.filter((item) => !held.has(item.operationId)));
    const addedRows = new Map(foreign.optimistic);
    const record = this.snapshot();
    record.outbox.push(...added);
    record.rejected.push(...addedRejected);
    for (const item of added) {
      const row = addedRows.get(item.operationId);
      if (row !== undefined) record.optimistic.push([item.operationId, copy(row)]);
    }
    this.putOwn(objectStore, record);
    objectStore.delete(key);
    await finished(tx);
    this.outbox.push(...added);
    this.rejected.push(...addedRejected);
    const changed = added.length > 0 || addedRejected.length > 0;
    // The adopted rows go back oldest write first, and never over a newer row this tab queued.
    for (const item of [...added].sort((a, b) => a.createdAt - b.createdAt)) {
      const row = addedRows.get(item.operationId);
      if (row === undefined) continue;
      this.optimistic.set(item.operationId, copy(row));
      const superseded = this.outbox.some((other) => {
        const otherRow = this.optimistic.get(other.operationId);
        return (
          other.createdAt > item.createdAt &&
          otherRow?.table === row.table &&
          otherRow.id === row.id
        );
      });
      // A row the server has since moved past is not shown again: the push would conflict.
      const current = await this.getRow(row.table, row.id);
      const stale = current !== null && current.rev > row.rev;
      if (!superseded && !stale) this.putRow(copy(row));
    }
    return changed;
  }
}
