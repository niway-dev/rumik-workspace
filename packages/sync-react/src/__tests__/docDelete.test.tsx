import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider, useDocDelete, type DocDeleteDoc } from "../index";
import type { DocMergeClient } from "../doc-merge-deps";

const DOC: DocDeleteDoc = {
  id: "d1",
  key: "DOC-1",
  title: "Runbook",
  scopeKey: "team:t1",
  access: "write",
};

const draft = {
  docId: "d1",
  scopeKey: "team:t1",
  baseBodyRev: 1,
  baseContent: { type: "doc" },
  draftContent: { type: "doc" },
  updatedAt: 1,
};

async function setup(
  options: {
    doc?: DocDeleteDoc | null;
    online?: boolean;
    device?: boolean;
    grants?: { archivedAt?: number }[];
    grantsError?: unknown;
    refuse?: Partial<Record<"docs:deleteDoc" | "docs:restoreDoc", unknown>>;
  } = {},
) {
  const store = new MemoryLocalStore();
  if (options.device === true) await store.putOfflineDraft(draft);
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const queries: string[] = [];
  const client = {
    query: async (ref: unknown) => {
      queries.push(getFunctionName(ref as never));
      if (options.grantsError !== undefined) throw options.grantsError;
      return options.grants ?? [];
    },
    mutation: async (ref: unknown, args: Record<string, unknown>) => {
      const fn = getFunctionName(ref as never) as "docs:deleteDoc" | "docs:restoreDoc";
      const refusal = options.refuse?.[fn];
      if (refusal !== undefined) throw refusal;
      calls.push({ fn, args });
    },
  } as unknown as DocMergeClient;
  const engine = {
    subscribe: () => () => {},
    write: vi.fn(async () => {}),
    syncOnce: vi.fn(async () => {}),
  } as unknown as SyncEngine;
  const events = {
    onDeleted: vi.fn<(deleted: { docId: string; title: string; undo(): void }) => void>(),
    onFailed: vi.fn<(message: string) => void>(),
    onUndoFailed: vi.fn<(message: string) => void>(),
  };
  const { result } = renderHook(
    () =>
      useDocDelete({
        client,
        workspaceId: "w1",
        doc: options.doc === undefined ? DOC : options.doc,
        online: options.online ?? true,
        describeError: (error) =>
          error instanceof ConvexError ? String(error.data) : "Something failed.",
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
  const press = () => act(async () => result.current.action!.onDelete());
  return { result, store, calls, queries, events, press };
}

describe("useDocDelete", () => {
  it("deletes an unshared doc at once, and Undo restores it", async () => {
    const { result, calls, events, press } = await setup();

    await press();

    await waitFor(() => expect(events.onDeleted).toHaveBeenCalledTimes(1));
    expect(result.current.confirm.open).toBe(false);
    expect(calls).toEqual([
      {
        fn: "docs:deleteDoc",
        args: { workspaceId: "w1", docId: "d1", operationId: expect.any(String) },
      },
    ]);
    const [{ docId, title, undo }] = events.onDeleted.mock.calls[0]!;
    expect([docId, title]).toEqual(["d1", "Runbook"]);
    await act(async () => undo());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ fn: "docs:restoreDoc", args: { docId: "d1" } });
    expect(events.onUndoFailed).not.toHaveBeenCalled();
  });

  it("asks first when other teams can read it, and deletes only on confirm", async () => {
    const { result, calls, events, press } = await setup({ grants: [{}] });

    await press();

    await waitFor(() => expect(result.current.confirm.open).toBe(true));
    expect(result.current.confirm.title).toBe("Runbook");
    expect(calls).toEqual([]);

    await act(async () => result.current.confirm.onConfirm());
    await waitFor(() => expect(events.onDeleted).toHaveBeenCalledTimes(1));
    expect(result.current.confirm.open).toBe(false);
    expect(calls.map((call) => call.fn)).toEqual(["docs:deleteDoc"]);
  });

  it("deletes nothing when the question is closed", async () => {
    const { result, calls, press } = await setup({ grants: [{}] });
    await press();
    await waitFor(() => expect(result.current.confirm.open).toBe(true));

    await act(async () => result.current.confirm.onClose());

    expect(result.current.confirm.open).toBe(false);
    expect(calls).toEqual([]);
  });

  it("does not ask for a revoked share, nor read the shares of a private doc", async () => {
    const revoked = await setup({ grants: [{ archivedAt: 5 }] });
    await revoked.press();
    await waitFor(() => expect(revoked.events.onDeleted).toHaveBeenCalled());

    const mine = await setup({ doc: { ...DOC, scopeKey: "user:m1" } });
    await mine.press();
    await waitFor(() => expect(mine.events.onDeleted).toHaveBeenCalled());
    expect(mine.queries).toEqual([]);
  });

  it("deletes nothing when the shares cannot be read", async () => {
    const { calls, events, press } = await setup({ grantsError: new ConvexError("No access.") });

    await press();

    await waitFor(() => expect(events.onFailed).toHaveBeenCalledWith("No access."));
    expect(calls).toEqual([]);
  });

  it("says why it is off: read-only, offline, or offline edits on this device", async () => {
    const readOnly = await setup({ doc: { ...DOC, access: "view" } });
    expect(readOnly.result.current.action?.disabledReason).toBe(
      "Only people with full access to this doc can delete it.",
    );
    const offline = await setup({ online: false });
    expect(offline.result.current.action?.disabledReason).toBe(
      "Deleting a doc needs a connection.",
    );
    const device = await setup({ device: true });
    await waitFor(() =>
      expect(device.result.current.action?.disabledReason).toBe(
        "This device holds offline edits of it. Publish or discard them first.",
      ),
    );
    await device.press();
    expect(device.calls).toEqual([]);
  });

  it("refuses at the click when an offline draft appeared since the menu was drawn", async () => {
    const { store, calls, events, press } = await setup();
    await store.putOfflineDraft(draft);

    await press();

    await waitFor(() =>
      expect(events.onFailed).toHaveBeenCalledWith(
        "This device holds offline edits of it. Publish or discard them first.",
      ),
    );
    expect(calls).toEqual([]);
    expect(events.onDeleted).not.toHaveBeenCalled();
  });

  it("reports a refused delete", async () => {
    const { events, press } = await setup({
      refuse: { "docs:deleteDoc": new ConvexError("Too large to save.") },
    });

    await press();

    await waitFor(() => expect(events.onFailed).toHaveBeenCalledWith("Too large to save."));
    expect(events.onDeleted).not.toHaveBeenCalled();
  });

  it("says where the doc is when Undo fails", async () => {
    const { events, press } = await setup({
      refuse: { "docs:restoreDoc": new ConvexError("No access.") },
    });
    await press();
    await waitFor(() => expect(events.onDeleted).toHaveBeenCalled());

    await act(async () => events.onDeleted.mock.calls[0]![0].undo());

    await waitFor(() =>
      expect(events.onUndoFailed).toHaveBeenCalledWith(
        "Could not restore “Runbook”: No access. It is still in Trash.",
      ),
    );
  });

  it("has no action without a doc", async () => {
    const { result } = await setup({ doc: null });
    expect(result.current.action).toBeUndefined();
  });
});

describe("useDocDelete from a list row", () => {
  it("deletes a doc that is not open, asking first when other teams can read it", async () => {
    const { result, calls, events } = await setup({ doc: null, grants: [{}] });

    await act(async () => result.current.deleteDoc(DOC));
    await waitFor(() => expect(result.current.confirm.open).toBe(true));
    await act(async () => result.current.confirm.onConfirm());

    await waitFor(() => expect(events.onDeleted).toHaveBeenCalledTimes(1));
    expect(calls.map((call) => call.fn)).toEqual(["docs:deleteDoc"]);
  });

  it("refuses a doc with offline edits on this device and says why", async () => {
    const { result, calls, events } = await setup({ doc: null, device: true });
    await waitFor(() => expect(result.current.draftBlockOf("d1")).not.toBeNull());

    await act(async () => result.current.deleteDoc(DOC));

    expect(events.onFailed).toHaveBeenCalledWith(result.current.draftBlockOf("d1"));
    expect(calls).toEqual([]);
    expect(result.current.draftBlockOf("d2")).toBeNull();
  });
});
