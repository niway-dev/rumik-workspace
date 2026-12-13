import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { ReplicaReader, rowsKey, type ReaderEngine } from "../replica-reader";

const row = (id: string, title: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:t1",
  rev: 1,
  data: { id, title },
});

/** A fake engine: `emit()` is what the real engine does after a write or a round. */
function fakeEngine() {
  const listeners = new Set<() => void>();
  const engine: ReaderEngine = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { engine, emit: () => listeners.forEach((listener) => listener()), listeners };
}

/** `listRows` resolves only when the test says so: every call waits on its own gate. */
class DelayStore extends MemoryLocalStore {
  gates: Array<() => void> = [];
  calls = 0;
  override async listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]> {
    this.calls += 1;
    // Reads the rows now, so a later write does not change what this call answers.
    const snapshot = await super.listRows(table, filter);
    await new Promise<void>((resolve) => this.gates.push(resolve));
    return snapshot;
  }
  release(index: number) {
    this.gates[index]!();
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("replicaReader refcounts keys and keeps the latest read", () => {
  it("keeps a key while one hook uses it and drops it at zero", async () => {
    const { engine } = fakeEngine();
    const store = new MemoryLocalStore();
    const reader = new ReplicaReader(store, engine);
    const key = rowsKey("issues", "team:t1");
    const read = () => store.listRows("issues", { scopeKey: "team:t1" });

    const releaseA = reader.acquire(key, read);
    const releaseB = reader.acquire(key, read);
    await tick();
    expect(reader.has(key)).toBe(true);
    expect(reader.get(key)).toEqual([]);

    releaseA();
    expect(reader.has(key)).toBe(true);
    releaseA(); // a second release of the same handle changes nothing
    expect(reader.has(key)).toBe(true);
    releaseB();
    expect(reader.has(key)).toBe(false);
    expect(reader.get(key)).toBeUndefined();
  });

  it("returns undefined until the first read and keeps the snapshot identity while the data is equal", async () => {
    const { engine, emit } = fakeEngine();
    const store = new MemoryLocalStore();
    await store.applyBatch({ upserts: [row("i1", "A")], deletes: [] });
    const reader = new ReplicaReader(store, engine);
    const key = rowsKey("issues", "team:t1");
    reader.acquire(key, () => store.listRows("issues", { scopeKey: "team:t1" }));
    expect(reader.get(key)).toBeUndefined();
    await tick();
    const first = reader.get(key);
    expect(first).toHaveLength(1);
    emit();
    await tick();
    expect(reader.get(key)).toBe(first);
  });

  it("notifies subscribers only when a read changed the result", async () => {
    const { engine, emit } = fakeEngine();
    const store = new MemoryLocalStore();
    const reader = new ReplicaReader(store, engine);
    let notified = 0;
    reader.subscribe(() => (notified += 1));
    const key = rowsKey("issues", "team:t1");
    reader.acquire(key, () => store.listRows("issues", { scopeKey: "team:t1" }));
    await tick();
    const afterFirst = notified;
    emit();
    await tick();
    expect(notified).toBe(afterFirst);
    await store.applyBatch({ upserts: [row("i1", "A")], deletes: [] });
    emit();
    await tick();
    expect(notified).toBe(afterFirst + 1);
  });

  it("runs one more read when an event arrives mid-read, and the later read wins", async () => {
    const { engine, emit } = fakeEngine();
    const store = new DelayStore();
    const reader = new ReplicaReader(store, engine);
    const key = rowsKey("issues", "team:t1");
    reader.acquire(key, () => store.listRows("issues", { scopeKey: "team:t1" }));
    await tick();
    expect(store.calls).toBe(1); // read 1 is in flight, empty snapshot

    await store.applyBatch({ upserts: [row("i1", "A")], deletes: [] });
    emit(); // arrives while read 1 is in flight
    emit(); // many events during one read still cost only one more read
    await tick();
    expect(store.calls).toBe(1);

    store.release(0); // read 1 resolves with the stale (empty) snapshot
    await tick();
    expect(store.calls).toBe(2);
    expect(reader.get(key)).toBeUndefined(); // the stale result is not published

    store.release(1);
    await tick();
    expect(reader.get(key)).toEqual([row("i1", "A")]);
    expect(store.calls).toBe(2);
  });

  it("ignores the result of a read whose key was dropped", async () => {
    const { engine } = fakeEngine();
    const store = new DelayStore();
    const reader = new ReplicaReader(store, engine);
    const key = rowsKey("issues", "team:t1");
    const release = reader.acquire(key, () => store.listRows("issues", { scopeKey: "team:t1" }));
    await tick();
    release();
    store.release(0);
    await tick();
    expect(reader.has(key)).toBe(false);
    expect(reader.get(key)).toBeUndefined();
  });

  it("follows the engine only while a key is held", async () => {
    const { engine, listeners } = fakeEngine();
    const store = new MemoryLocalStore();
    const reader = new ReplicaReader(store, engine);
    expect(listeners.size).toBe(0);
    const release = reader.acquire(rowsKey("issues", "ws"), () => store.listRows("issues"));
    expect(listeners.size).toBe(1);
    release();
    expect(listeners.size).toBe(0);
  });

  it("ignores a read that finishes after its key was released", async () => {
    const { engine } = fakeEngine();
    const store = new DelayStore();
    const reader = new ReplicaReader(store, engine);
    const key = rowsKey("issues", "team:t1");
    let notified = 0;
    reader.subscribe(() => (notified += 1));

    const release = reader.acquire(key, () => store.listRows("issues", { scopeKey: "team:t1" }));
    await tick();
    release();
    store.release(0);
    await tick();

    // The hook is gone: its late answer must neither wake other readers nor revive the key.
    expect(notified).toBe(0);
    expect(reader.has(key)).toBe(false);
    expect(reader.get(key)).toBeUndefined();
  });
});

describe("replicaReader with table-scoped events", () => {
  /** An engine that reports changed tables; plain `subscribe` must not refresh anything. */
  function tableEngine() {
    const tableListeners = new Set<(tables: readonly string[]) => void>();
    const plain = new Set<() => void>();
    const engine: ReaderEngine = {
      subscribe(listener) {
        plain.add(listener);
        return () => plain.delete(listener);
      },
      subscribeTables(listener) {
        tableListeners.add(listener);
        return () => tableListeners.delete(listener);
      },
    };
    return {
      engine,
      emitTables: (tables: string[]) => tableListeners.forEach((listener) => listener(tables)),
      emitStatus: () => plain.forEach((listener) => listener()),
    };
  }

  it("re-reads only the keys that depend on a changed table", async () => {
    const { engine, emitTables, emitStatus } = tableEngine();
    const store = new MemoryLocalStore();
    const reader = new ReplicaReader(store, engine);
    const reads: Record<string, number> = {};
    const counted = (name: string) => async () => {
      reads[name] = (reads[name] ?? 0) + 1;
      return null;
    };
    reader.acquire(rowsKey("issues", "team:t1"), counted("issues"));
    reader.acquire(rowsKey("statuses"), counted("statuses"));
    reader.acquire("row|labels|l1", counted("label"));
    reader.acquire("warm|team:t1", counted("warm"));
    reader.acquire("ready|team:t1", counted("ready"));
    reader.acquire("scopes|*", counted("scopes"));
    reader.acquire("rejected|*", counted("rejected"));
    await tick();
    const initial = { ...reads };

    // A sync-status event is not a data event.
    emitStatus();
    await tick();
    expect(reads).toEqual(initial);

    emitTables(["issues", "$outbox"]);
    await tick();
    expect(reads).toEqual({ ...initial, issues: initial.issues! + 1 });

    emitTables(["$cursors"]);
    await tick();
    expect(reads.ready).toBe(initial.ready! + 1);
    expect(reads.scopes).toBe(initial.scopes! + 1);
    expect(reads.warm).toBe(initial.warm);

    emitTables(["$access"]);
    await tick();
    expect(reads.warm).toBe(initial.warm! + 1);

    emitTables(["$rejected"]);
    await tick();
    expect(reads.rejected).toBe(initial.rejected! + 1);
    expect(reads.statuses).toBe(initial.statuses);
    expect(reads.label).toBe(initial.label);
  });

  it("re-reads every held key on a change of any table", async () => {
    const { engine, emitTables } = tableEngine();
    const store = new MemoryLocalStore();
    const reader = new ReplicaReader(store, engine);
    let statuses = 0;
    let labels = 0;
    reader.acquire(rowsKey("statuses"), async () => ++statuses);
    reader.acquire(rowsKey("labels"), async () => ++labels);
    await tick();
    emitTables(["*"]);
    await tick();
    expect([statuses, labels]).toEqual([2, 2]);
  });

  it("re-reads a snapshot key only when one of its declared tables changes", async () => {
    const { engine, emitTables } = tableEngine();
    const reader = new ReplicaReader(new MemoryLocalStore(), engine);
    let reads = 0;
    reader.acquire("snapshot|prefs", async () => ++reads, ["$access", "$cursors", "memberPrefs"]);
    await tick();
    expect(reads).toBe(1);

    // Unrelated writes (such as syncMeta on every idle round or body caches) do not re-read it.
    emitTables(["syncMeta"]);
    emitTables(["bodies", "issues"]);
    await tick();
    expect(reads).toBe(1);

    emitTables(["memberPrefs"]);
    await tick();
    expect(reads).toBe(2);

    emitTables(["*"]);
    await tick();
    expect(reads).toBe(3);
  });

  it("stops listening when the last key is released", async () => {
    const { engine, emitTables } = tableEngine();
    const reader = new ReplicaReader(new MemoryLocalStore(), engine);
    let reads = 0;
    const release = reader.acquire(rowsKey("issues"), async () => ++reads);
    await tick();
    release();
    emitTables(["issues"]);
    await tick();
    expect(reads).toBe(1);
  });
});
