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
