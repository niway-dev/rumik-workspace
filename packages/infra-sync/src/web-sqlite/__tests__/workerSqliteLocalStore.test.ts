import { describe, expect, it, vi } from "vitest";
import { WorkerClosedError } from "../errors";
import { NewerSchemaError } from "../errors";
import { RPC_METHODS, isRpcMethod, serializeError } from "../protocol";
import type { WorkerEvent, WorkerRequest } from "../worker-protocol";
import { WorkerSqliteLocalStore } from "../worker-sqlite-local-store";

function setup() {
  const posted: WorkerRequest[] = [];
  const flushes: (() => void)[] = [];
  const onChange = vi.fn();
  const store = new WorkerSqliteLocalStore(
    { postMessage: (request) => posted.push(request as WorkerRequest) },
    {
      onChange,
      schedule: (run) => {
        flushes.push(run);
        return () => {};
      },
    },
  );
  const answer = (id: number, value: unknown): WorkerEvent => ({
    type: "result",
    id,
    ok: true,
    value,
  });
  return { store, posted, flushes, onChange, answer };
}

describe("WorkerSqliteLocalStore", () => {
  it("sends each call to the worker and resolves it with the worker's answer", async () => {
    const { store, posted, answer } = setup();
    const rows = store.listRows("issues", { scopeKey: "team:A" });
    expect(posted).toEqual([
      { type: "call", id: 1, method: "listRows", args: ["issues", { scopeKey: "team:A" }] },
    ]);
    expect(store.handleEvent(answer(1, []))).toBe(true);
    expect(await rows).toEqual([]);
  });

  it("does not consume lifecycle events", () => {
    const { store } = setup();
    expect(store.handleEvent({ type: "ready" })).toBe(false);
  });

  it("emits one coalesced event for the tables that changed in a frame", async () => {
    const { store, flushes, onChange, answer } = setup();
    const batch = store.applyBatch({
      upserts: [{ table: "issues", id: "1", scopeKey: "team:A", rev: 1, data: {} }],
      deletes: [{ table: "labels", id: "2" }],
      cursor: { scopeKey: "team:A", seq: 3 },
    });
    const enqueue = store.enqueue(
      { operationId: "op", fn: "f", args: {}, scopeKey: "team:A", createdAt: 1, attempts: 0 },
      { table: "issues", id: "1", scopeKey: "team:A", rev: 1, data: {} },
    );
    store.handleEvent(answer(1, undefined));
    store.handleEvent(answer(2, undefined));
    await Promise.all([batch, enqueue]);
    expect(onChange).not.toHaveBeenCalled();
    expect(flushes).toHaveLength(1);
    flushes[0]?.();
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(new Set(onChange.mock.calls[0]?.[0])).toEqual(
      new Set(["issues", "labels", "$cursors", "$outbox"]),
    );
  });

  it("reports a checked batch only when the worker committed it", async () => {
    const { store, flushes, onChange, answer } = setup();
    const batch = {
      upserts: [{ table: "issues", id: "1", scopeKey: "team:A", rev: 1, data: {} }],
      deletes: [],
      cursors: [{ scopeKey: "team:A", seq: 3 }],
    };
    const refused = store.applyBatchChecked(batch, "t");
    store.handleEvent(answer(1, { committed: false }));
    expect(await refused).toEqual({ committed: false });
    expect(flushes).toHaveLength(0);

    const committed = store.applyBatchChecked(batch, "t");
    store.handleEvent(answer(2, { committed: true }));
    await committed;
    flushes[0]?.();
    expect(new Set(onChange.mock.calls[0]?.[0])).toEqual(new Set(["issues", "$cursors"]));
  });

  it("reports nothing for reads or failed writes", async () => {
    const { store, flushes, onChange } = setup();
    const read = store.listOutbox();
    const write = store.removeOutbox("op");
    store.handleEvent({ type: "result", id: 1, ok: true, value: [] });
    store.handleEvent({
      type: "result",
      id: 2,
      ok: false,
      error: serializeError(new Error("boom")),
    });
    await read;
    await expect(write).rejects.toThrow("boom");
    flushes.forEach((run) => run());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("sends worker-only draft replacements and reports the draft table changed", async () => {
    const { store, posted, flushes, onChange, answer } = setup();
    const doc = {
      docId: "doc-1",
      scopeKey: "team:A",
      baseBodyRev: 1,
      baseContent: { type: "doc", content: [] },
      draftContent: { type: "doc", content: [] },
      updatedAt: 10,
    };
    const note = {
      noteId: "note-1",
      scopeKey: "user:m1",
      baseBodyRev: 1,
      baseContent: { type: "doc", content: [] },
      draftContent: { type: "doc", content: [] },
      updatedAt: 10,
    };
    const replaceDoc = store.replaceOfflineDraft(doc);
    const replaceNote = store.replaceOfflineNoteDraft(note);
    expect(posted).toEqual([
      { type: "call", id: 1, method: "replaceOfflineDraft", args: [doc] },
      { type: "call", id: 2, method: "replaceOfflineNoteDraft", args: [note] },
    ]);
    store.handleEvent(answer(1, undefined));
    store.handleEvent(answer(2, undefined));
    await Promise.all([replaceDoc, replaceNote]);
    flushes[0]?.();
    expect(new Set(onChange.mock.calls[0]?.[0])).toEqual(
      new Set(["$offlineDrafts", "$offlineNoteDrafts"]),
    );
  });

  it("keeps draft replacement worker-only, off the follower RPC surface", () => {
    expect(RPC_METHODS).not.toContain("replaceOfflineDraft");
    expect(RPC_METHODS).not.toContain("replaceOfflineNoteDraft");
    expect(isRpcMethod("replaceOfflineDraft")).toBe(false);
    expect(isRpcMethod("replaceOfflineNoteDraft")).toBe(false);
  });

  it("rebuilds NewerSchemaError from the worker", async () => {
    const { store } = setup();
    const call = store.getCursors();
    store.handleEvent({
      type: "result",
      id: 1,
      ok: false,
      error: serializeError(new NewerSchemaError(4, 1)),
    });
    await expect(call).rejects.toBeInstanceOf(NewerSchemaError);
  });

  it("fails calls in flight and later calls once the worker is gone", async () => {
    const { store } = setup();
    const inFlight = store.listOutbox();
    store.fail();
    await expect(inFlight).rejects.toBeInstanceOf(WorkerClosedError);
    await expect(store.listOutbox()).rejects.toBeInstanceOf(WorkerClosedError);
  });

  it("refuses clear(): sign-out wipes folders under the lock", async () => {
    const { store } = setup();
    await expect(store.clear()).rejects.toThrow(/sign-out wipes/);
  });
});
