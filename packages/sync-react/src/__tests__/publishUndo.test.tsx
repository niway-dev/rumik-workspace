import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider, usePublishUndo, type PublishUndoDoc } from "../index";
import type { DocMergeClient } from "../doc-merge-deps";

const DOC: PublishUndoDoc = { id: "d1", title: "Plan" };
const HOUR = 60 * 60_000;

async function setup(
  options: {
    doc?: PublishUndoDoc | null;
    available?: { until: number } | null;
    online?: boolean;
    device?: boolean;
    flush?: string;
    refuse?: unknown;
  } = {},
) {
  const store = new MemoryLocalStore();
  if (options.device === true) {
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "team:t1",
      baseBodyRev: 1,
      baseContent: { type: "doc" },
      draftContent: { type: "doc" },
      updatedAt: 1,
    });
  }
  const order: string[] = [];
  const mutation = vi.fn(async (ref: unknown, _args: unknown) => {
    order.push(getFunctionName(ref as never));
    if (options.refuse !== undefined) throw options.refuse;
    return { rev: 2, otEpoch: 3 };
  });
  const engine = {
    subscribe: () => () => {},
    syncOnce: vi.fn(async () => void order.push("sync")),
  } as unknown as SyncEngine;
  const events = { onUndone: vi.fn(), onFailed: vi.fn() };
  const editor = {
    current: {
      flush: async () => {
        order.push("flush");
        return options.flush ?? "clean";
      },
    },
  };
  const { result } = renderHook(
    () =>
      usePublishUndo({
        client: { mutation } as unknown as DocMergeClient,
        workspaceId: "w1",
        doc: options.doc === undefined ? DOC : options.doc,
        available:
          options.available === undefined ? { until: Date.now() + HOUR } : options.available,
        online: options.online ?? true,
        editor,
        flushDevice: async () => void order.push("device"),
        describeError: () => "Something failed.",
        ...events,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SyncContextProvider engine={engine} store={store}>
          {children}
        </SyncContextProvider>
      ),
    },
  );
  return { result, mutation, order, ...events };
}

afterEach(() => vi.useRealTimers());

describe("usePublishUndo", () => {
  it("saves the typed text, undoes the publish, then pulls the replica", async () => {
    const x = await setup({ available: { until: Date.now() + HOUR } });
    act(() => x.result.current.action!.onUndo());
    await waitFor(() => expect(x.order).toEqual(["flush", "device", "docs:undoPublish", "sync"]));
    expect(x.mutation.mock.calls[0]![1]).toMatchObject({ workspaceId: "w1", docId: "d1" });
    expect(x.onUndone).toHaveBeenCalledWith(DOC);
    expect(x.onFailed).not.toHaveBeenCalled();
  });

  it("offers nothing when the server says it cannot be undone", async () => {
    expect((await setup({ available: null })).result.current.action).toBeUndefined();
    expect((await setup({ doc: null })).result.current.action).toBeUndefined();
  });

  it("stops offering it when the window ends, with no new answer from the server", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const x = await setup({ available: { until: Date.now() + HOUR } });
    act(() => void vi.advanceTimersByTime(HOUR - 1000));
    expect(x.result.current.action).toBeDefined();
    act(() => void vi.advanceTimersByTime(1000));
    expect(x.result.current.action).toBeUndefined();
  });

  it("is disabled offline, and the notice's Undo says why", async () => {
    const x = await setup({ online: false });
    expect(x.result.current.action!.disabledReason).toBe("Undoing a publish needs a connection.");
    act(() => x.result.current.undo(DOC));
    await waitFor(() =>
      expect(x.onFailed).toHaveBeenCalledWith("Undoing a publish needs a connection."),
    );
    expect(x.mutation).not.toHaveBeenCalled();
  });

  it("undoes a doc that is no longer on screen without touching the open editor", async () => {
    const x = await setup({ doc: { id: "d2", title: "Other" } });
    act(() => x.result.current.undo(DOC));
    await waitFor(() => expect(x.order).toEqual(["docs:undoPublish", "sync"]));
  });

  it("does not run over text that could not be saved or offline edits", async () => {
    const blocked = await setup({ flush: "blocked" });
    act(() => blocked.result.current.undo(DOC));
    await waitFor(() =>
      expect(blocked.onFailed).toHaveBeenCalledWith(
        "Save or reload your edits before undoing the publish.",
      ),
    );
    const device = await setup({ device: true });
    act(() => device.result.current.undo(DOC));
    await waitFor(() =>
      expect(device.onFailed).toHaveBeenCalledWith(
        "This device holds offline edits of it. Publish or discard them first.",
      ),
    );
    expect(blocked.mutation).not.toHaveBeenCalled();
    expect(device.mutation).not.toHaveBeenCalled();
  });

  it.each([
    ["UNDO_UNAVAILABLE", "This publish can no longer be undone."],
    ["UNPUBLISHED_DRAFT", "Publish or discard your unpublished changes first."],
    ["other", "Something failed."],
  ])("says why the server refused: %s", async (reason, words) => {
    const x = await setup({ refuse: new ConvexError({ code: "CONFLICT", reason }) });
    act(() => x.result.current.undo(DOC));
    await waitFor(() => expect(x.onFailed).toHaveBeenCalledWith(words));
    expect(x.onUndone).not.toHaveBeenCalled();
  });

  it("sends one undo for a double click", async () => {
    const x = await setup();
    act(() => {
      x.result.current.undo(DOC);
      x.result.current.undo(DOC);
    });
    await waitFor(() => expect(x.onUndone).toHaveBeenCalledTimes(1));
    expect(x.mutation).toHaveBeenCalledTimes(1);
  });
});
