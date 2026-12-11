import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  SyncContextProvider,
  issueKeyOf,
  useRejected,
  useReplicaRows,
  useScopeReady,
  useSyncEngine,
  useWarmScope,
} from "../index";

function fakeEngine(store: MemoryLocalStore) {
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    dismissRejected: async (operationId: string) => {
      await store.dismissRejected(operationId);
      listeners.forEach((listener) => listener());
    },
    stop: () => {},
  } as unknown as SyncEngine;
  return { engine, emit: () => listeners.forEach((listener) => listener()) };
}

const issue = (id: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:t1",
  rev: 1,
  data: { id, number: 1 },
});

function setup() {
  const store = new MemoryLocalStore();
  const { engine, emit } = fakeEngine(store);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { store, engine, emit, wrapper };
}

describe("sync hooks", () => {
  it("throws outside the provider", () => {
    expect(() => renderHook(() => useSyncEngine())).toThrow(/SyncContextProvider/);
  });

  it("reads rows after the first read and follows engine events", async () => {
    const { store, emit, wrapper } = setup();
    const { result } = renderHook(() => useReplicaRows("issues", { scopeKey: "team:t1" }), {
      wrapper,
    });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual([]));
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    act(() => emit());
    await waitFor(() => expect(result.current).toHaveLength(1));
  });

  it("reports warm and ready scopes apart: ready needs a cursor", async () => {
    const { store, emit, wrapper } = setup();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "team:t1"] });
    const { result } = renderHook(
      () => ({
        warm: useWarmScope("team:t1"),
        ready: useScopeReady("team:t1"),
        cold: useWarmScope("team:t2"),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).toEqual({ warm: true, ready: false, cold: false }));
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:t1", seq: 3 } });
    act(() => emit());
    await waitFor(() => expect(result.current.ready).toBe(true));
  });

  it("stays undefined, not false, until the first sync stored an access state", async () => {
    const { store, emit, wrapper } = setup();
    const { result } = renderHook(
      () => ({ warm: useWarmScope("team:t1"), ready: useScopeReady("team:t1") }),
      { wrapper },
    );
    // Give the first read time to finish: "not read yet" and "unknown" must look the same, never false.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current).toEqual({ warm: undefined, ready: undefined });
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    act(() => emit());
    await waitFor(() => expect(result.current).toEqual({ warm: false, ready: false }));
  });

  it("lists rejected items and dismisses them through the engine", async () => {
    const { store, wrapper } = setup();
    const item = {
      operationId: "op1",
      fn: "issues:updateIssue",
      args: { patch: { title: "x" } },
      scopeKey: "team:t1",
      createdAt: 1,
      attempts: 0,
    };
    await store.enqueue(item);
    await store.reject(item, "FORBIDDEN", "No", 2);
    const { result } = renderHook(() => useRejected(), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(() => result.current.dismiss("op1"));
    await waitFor(() => expect(result.current.items).toHaveLength(0));
  });

  it("signOutLocal empties the replica", async () => {
    const { store, wrapper } = setup();
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    const { result } = renderHook(() => useSyncEngine(), { wrapper });
    await result.current.signOutLocal();
    expect(await store.listRows("issues")).toEqual([]);
  });
});

describe("issueKeyOf", () => {
  const workspace = { data: { issuePrefix: "NIW" } };
  it("joins the prefix and the number", () => {
    expect(issueKeyOf({ data: { number: 12 } }, workspace)).toBe("NIW-12");
  });
  it("is null while the workspace row is missing", () => {
    expect(issueKeyOf({ data: { number: 12 } }, undefined)).toBeNull();
    expect(issueKeyOf({ data: { number: 12 } }, null)).toBeNull();
  });
  it("is null for an issue the server has not numbered", () => {
    expect(issueKeyOf({ data: { number: null } }, workspace)).toBeNull();
    expect(issueKeyOf({ data: {} }, workspace)).toBeNull();
  });
});
