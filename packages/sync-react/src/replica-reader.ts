import type { ILocalStore } from "@rumik/domain/repositories";

/** The part of the sync engine the reader follows: it re-reads after every engine event. */
export type ReaderEngine = { subscribe(listener: () => void): () => void };

export const rowsKey = (table: string, scopeKey?: string) => `rows|${table}|${scopeKey ?? "*"}`;
export const rowKey = (table: string, id: string) => `row|${table}|${id}`;
export const warmKey = (scopeKey: string) => `warm|${scopeKey}`;
export const readyKey = (scopeKey: string) => `ready|${scopeKey}`;
export const scopesKey = () => "scopes|*";
export const rejectedKey = () => "rejected|*";

type Entry = {
  count: number;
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
 * dropped with its last; each engine event re-reads the held keys and replaces an entry only when
 * the result's JSON changed, so unchanged snapshots keep their identity. An event during a read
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
  acquire(key: string, read: () => Promise<unknown>): () => void {
    let entry = this.entries.get(key);
    if (entry === undefined) {
      entry = {
        count: 0,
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

  private followEngine(): void {
    this.unsubscribeEngine ??= this.engine.subscribe(() => {
      for (const entry of this.entries.values()) void this.refresh(entry);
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
