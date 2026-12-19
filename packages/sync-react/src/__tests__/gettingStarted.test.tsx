import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { SyncContextProvider, useGettingStarted } from "../index";

/** A replica with the `ws` and `user:M` scopes downloaded, and an engine that records writes. */
function harness(prefs: Record<string, unknown> | null) {
  const store = new MemoryLocalStore();
  const writes: { fn: string; args: Record<string, unknown>; scopeKey: string }[] = [];
  const listeners = new Set<() => void>();
  const tableListeners = new Set<(tables: readonly string[]) => void>();
  const emit = (changed: readonly string[]) => {
    tableListeners.forEach((listener) => listener(changed));
    listeners.forEach((listener) => listener());
  };
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeTables: (listener: (changed: readonly string[]) => void) => {
      tableListeners.add(listener);
      return () => tableListeners.delete(listener);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    write: async (input: {
      fn: string;
      args: Record<string, unknown>;
      scopeKey: string;
      operationId: string;
      optimistic?: LocalRow;
    }) => {
      writes.push({ fn: input.fn, args: input.args, scopeKey: input.scopeKey });
      await store.enqueue(
        {
          operationId: input.operationId,
          fn: input.fn,
          args: input.args,
          scopeKey: input.scopeKey,
          createdAt: 0,
          attempts: 0,
        },
        input.optimistic,
      );
      emit(input.optimistic ? ["$outbox", input.optimistic.table] : ["$outbox"]);
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const seed = async () => {
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:M"] });
    await store.applyBatch({
      upserts: [{ table: "workspaces", id: "W", scopeKey: "ws", rev: 1, data: { id: "W" } }],
      deletes: [],
      cursor: { scopeKey: "ws", seq: 1 },
    });
    await store.applyBatch({
      upserts:
        prefs === null
          ? []
          : [
              {
                table: "memberPrefs",
                id: "M",
                scopeKey: "user:M",
                rev: 1,
                data: { id: "M", memberId: "M", scopeKey: "user:M", rev: 1, ...prefs },
              },
            ],
      deletes: [],
      cursor: { scopeKey: "user:M", seq: 1 },
    });
  };
  return { writes, wrapper, seed };
}

describe("useGettingStarted (AC2)", () => {
  it("reports absent for a member whose row has no gettingStarted", async () => {
    const { wrapper, seed } = harness({ pins: [] });
    await seed();
    const { result } = renderHook(() => useGettingStarted(), { wrapper });
    await waitFor(() => expect(result.current.state).toEqual({ status: "absent" }));
  });

  it("reads the stored progress and writes a merged optimistic row", async () => {
    const { wrapper, seed, writes } = harness({
      pins: [],
      gettingStarted: {
        role: "engineering",
        done: ["workspace", "teams"],
        skipped: ["agent"],
        hidden: false,
        boardTipsDone: false,
        startedAt: 7,
      },
    });
    await seed();
    const { result } = renderHook(() => useGettingStarted(), { wrapper });
    await waitFor(() => expect(result.current.state.status).toBe("ready"));

    await act(() => result.current.update({ done: ["agent"], hidden: true }));
    expect(writes).toEqual([
      {
        fn: "memberPrefs:updateMemberPrefs",
        args: expect.objectContaining({
          workspaceId: "W",
          gettingStarted: { done: ["agent"], hidden: true },
        }),
        scopeKey: "user:M",
      },
    ]);
    await waitFor(() =>
      expect(result.current.state).toEqual({
        status: "ready",
        progress: {
          role: "engineering",
          done: ["workspace", "teams", "agent"],
          skipped: [],
          hidden: true,
          boardTipsDone: false,
          startedAt: 7,
        },
      }),
    );
  });

  it("seeds the object on a row that had none", async () => {
    const { wrapper, seed } = harness(null);
    await seed();
    const { result } = renderHook(() => useGettingStarted(), { wrapper });
    await waitFor(() => expect(result.current.state).toEqual({ status: "absent" }));
    await act(() => result.current.update({ done: ["keys"] }));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    if (result.current.state.status === "ready") {
      expect(result.current.state.progress.done).toEqual(["keys"]);
    }
  });
});
