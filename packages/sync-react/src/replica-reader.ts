import type { ILocalStore } from "@rumik/domain/repositories";

/**
 * The part of the sync engine the reader follows. Without `subscribeTables` it re-reads every held
 * key after every engine event. With it the reader re-reads only the keys that depend on a table
 * the event names (`"*"` means any table), so a `store-changed(["issues"])` from the leader never
 * makes a follower read statuses, labels or teams.
 */
export type ReaderEngine = {
  subscribe(listener: () => void): () => void;
  subscribeTables?(listener: (tables: readonly string[]) => void): () => void;
};

/** The meta tables the store's own changes name; see `META_TABLES` in infra-sync. */
const ACCESS_TABLE = "$access";
const CURSORS_TABLE = "$cursors";
const REJECTED_TABLE = "$rejected";
const OFFLINE_DRAFTS_TABLE = "$offlineDrafts";
/** Offline note drafts: written by the note actions, which name this table to the readers. */
export const OFFLINE_NOTE_DRAFTS_TABLE = "$offlineNoteDrafts";

/** The tables a key's read depends on; `undefined` for a key this reader does not know. */
function tablesOfKey(key: string): readonly string[] | undefined {
  const [kind, table] = key.split("|");
  switch (kind) {
    case "rows":
    case "row":
      return table === undefined ? undefined : [table];
    case "warm":
      return [ACCESS_TABLE];
    case "ready":
    case "scopes":
      return [ACCESS_TABLE, CURSORS_TABLE];
    case "rejected":
      return [REJECTED_TABLE];
    case "drafts":
      return [OFFLINE_DRAFTS_TABLE];
    case "orphans":
      return [ACCESS_TABLE, CURSORS_TABLE, OFFLINE_DRAFTS_TABLE, "docs"];
    case "noteDrafts":
      return [OFFLINE_NOTE_DRAFTS_TABLE];
    case "noteOrphans":
      return [ACCESS_TABLE, CURSORS_TABLE, OFFLINE_NOTE_DRAFTS_TABLE, "notes"];
    default:
      return undefined;
  }
}

export const rowsKey = (table: string, scopeKey?: string) => `rows|${table}|${scopeKey ?? "*"}`;
export const rowKey = (table: string, id: string) => `row|${table}|${id}`;
export const warmKey = (scopeKey: string) => `warm|${scopeKey}`;
export const readyKey = (scopeKey: string) => `ready|${scopeKey}`;
export const scopesKey = () => "scopes|*";
export const rejectedKey = () => "rejected|*";
/** `docId` omitted: every draft. */
export const draftsKey = (docId?: string) => `drafts|${docId ?? "*"}`;
export const orphansKey = () => "orphans|*";
/** `noteId` omitted: every note draft. */
export const noteDraftsKey = (noteId?: string) => `noteDrafts|${noteId ?? "*"}`;
export const noteOrphansKey = () => "noteOrphans|*";

type Entry = {
  count: number;
  /** The tables the read depends on; `undefined` refreshes on every table event. */
  tables: ReadonlySet<string> | undefined;
  read: () => Promise<unknown>;
  value: unknown;
  serialized: string | undefined;
  inFlight: boolean;
  /** An event arrived while a read was in flight: read once more when it completes. */
  again: boolean;
};

/**
 * Store reads are async and `useSyncExternalStore` wants a synchronous snapshot, so the reader
 * keeps the last result of every key a hook holds. A key is registered by its first holder and
 * dropped with its last; each engine event (or, with `subscribeTables`, each table event) re-reads
 * the affected held keys and replaces an entry only when the result's JSON changed, so unchanged
 * snapshots keep their identity. An event during a read
 * triggers one more read after it, and the result of the older read is not published.
 */
export class ReplicaReader {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private unsubscribeEngine: (() => void) | null = null;

  constructor(
    readonly store: ILocalStore,
    private readonly engine: ReaderEngine,
  ) {}

  /** `useSyncExternalStore`'s subscribe: stable for the reader's life. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The last result of `key`; `undefined` before its first read or when no hook holds it. */
  get(key: string): unknown {
    return this.entries.get(key)?.value;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Registers one holder of `key`. The returned release is idempotent. */
  acquire(
    key: string,
    read: () => Promise<unknown>,
    explicitTables?: readonly string[],
  ): () => void {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      const tables = explicitTables ?? tablesOfKey(key);
      entry = {
        count: 0,
        tables: tables === undefined ? undefined : new Set(tables),
        read,
        value: undefined,
        serialized: undefined,
        inFlight: false,
        again: false,
      };
      this.entries.set(key, entry);
      this.followEngine();
      void this.refresh(entry);
    }
    entry.count += 1;
    const held = entry;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held.count -= 1;
      if (held.count === 0 && this.entries.get(key) === held) {
        this.entries.delete(key);
        if (this.entries.size === 0) this.stopFollowing();
      }
    };
  }

  /**
   * Re-reads every held key that depends on one of `tables`. A write that went through the store
   * but not through the engine (an offline draft) calls it, because the engine has no event for it.
   */
  touch(tables: readonly string[]): void {
    for (const entry of this.entries.values()) {
      if (entry.tables === undefined || tables.some((table) => entry.tables?.has(table) === true)) {
        void this.refresh(entry);
      }
    }
  }

  private followEngine(): void {
    if (this.unsubscribeEngine !== null) return;
    const { subscribeTables } = this.engine;
    this.unsubscribeEngine =
      subscribeTables === undefined
        ? this.engine.subscribe(() => {
            for (const entry of this.entries.values()) void this.refresh(entry);
          })
        : subscribeTables.call(this.engine, (tables) => {
            const everything = tables.includes("*");
            for (const entry of this.entries.values()) {
              if (
                everything ||
                entry.tables === undefined ||
                tables.some((table) => entry.tables?.has(table) === true)
              ) {
                void this.refresh(entry);
              }
            }
          });
  }

  private stopFollowing(): void {
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
  }

  private async refresh(entry: Entry): Promise<void> {
    if (entry.inFlight) {
      entry.again = true;
      return;
    }
    entry.inFlight = true;
    try {
      do {
        entry.again = false;
        let result: unknown;
        try {
          result = await entry.read();
        } catch {
          // A failing store read keeps the last snapshot; the next event reads again.
          continue;
        }
        if (!this.isHeld(entry)) return;
        // A newer event is waiting: this result may already be stale, so the next read decides.
        if (entry.again) continue;
        const serialized = JSON.stringify(result) ?? "undefined";
        if (serialized !== entry.serialized) {
          entry.serialized = serialized;
          entry.value = result;
          // The copy guards against a listener that subscribes or unsubscribes while it runs.
          // oxlint-disable-next-line unicorn/no-useless-spread
          for (const listener of [...this.listeners]) listener();
        }
      } while (entry.again);
    } finally {
      entry.inFlight = false;
    }
  }

  private isHeld(entry: Entry): boolean {
    for (const held of this.entries.values()) if (held === entry) return true;
    return false;
  }
}
