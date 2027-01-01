import { act, render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  SyncContextProvider,
  issueKeyOf,
  useIsSyncOffline,
  useRejected,
  useReplicaRows,
  useReplicaScopes,
  useRunningSprint,
  useScopeReady,
  useSyncEngine,
  useSyncPendingCount,
  useSyncStatusSelector,
  useWarmScope,
} from "../index";

function fakeEngine(store: MemoryLocalStore) {
  const listeners = new Set<() => void>();
  let status: SyncStatus = {
    state: "idle",
    pending: 0,
    rejected: 0,
    skippedOps: 0,
    lastSyncedAt: null,
  };
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    dismissRejected: async (operationId: string) => {
      await store.dismissRejected(operationId);
      listeners.forEach((listener) => listener());
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const setStatus = (patch: Partial<SyncStatus>) => {
    status = { ...status, ...patch };
  };
  return { engine, emit: () => listeners.forEach((listener) => listener()), setStatus };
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
  const { engine, emit, setStatus } = fakeEngine(store);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { store, engine, emit, setStatus, wrapper };
}

describe("sync hooks", () => {
  it("throws outside the provider", () => {
    expect(() => renderHook(() => useSyncEngine())).toThrow(/SyncContextProvider/);
  });

  it("selects only the sync status slice a component reads", () => {
    const { emit, setStatus, wrapper } = setup();
    let renders = 0;
    const { result, unmount } = renderHook(
      () => {
        renders += 1;
        return {
          offline: useIsSyncOffline(),
          pending: useSyncPendingCount(),
          error: useSyncStatusSelector((status) => status.errorCode ?? null),
        };
      },
      { wrapper },
    );
    expect(result.current).toEqual({ offline: false, pending: 0, error: null });
    expect(renders).toBe(1);

    // syncing ↔ idle does not change any slice this render reads: zero new renders.
    act(() => {
      setStatus({ state: "syncing" });
      emit();
    });
    act(() => {
      setStatus({ state: "idle" });
      emit();
    });
    expect(renders).toBe(1);

    act(() => {
      setStatus({ state: "offline" });
      emit();
    });
    expect(result.current.offline).toBe(true);
    expect(renders).toBe(2);

    act(() => {
      setStatus({ state: "syncing", pending: 3 });
      emit();
    });
    expect(result.current).toMatchObject({ offline: false, pending: 3 });
    expect(renders).toBe(3);

    act(() => {
      setStatus({ state: "idle", pending: 3, errorCode: "NETWORK" });
      emit();
    });
    expect(result.current).toEqual({ offline: false, pending: 3, error: "NETWORK" });
    expect(renders).toBe(4);

    // A status object change that leaves every selected slice equal does not render.
    act(() => {
      setStatus({ rejected: 2 });
      emit();
    });
    expect(renders).toBe(4);
    unmount();
  });

  it("useRunningSprint without a team neither reads rows nor starts a clock", async () => {
    const { store, wrapper } = setup();
    const listRows = vi.spyOn(store, "listRows");
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const { result } = renderHook(() => useRunningSprint(""), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe(false);
    expect(listRows).not.toHaveBeenCalled();
    expect(setIntervalSpy).not.toHaveBeenCalled();
    setIntervalSpy.mockRestore();
    listRows.mockRestore();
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

  it("keeps a shared key live for the remaining hook when another one unmounts", async () => {
    const { store, engine, emit } = setup();
    const seen: Record<string, number | undefined> = {};
    function Probe({ name }: { name: string }) {
      seen[name] = useReplicaRows("issues", { scopeKey: "team:t1" })?.length;
      return null;
    }
    function Tree({ both }: { both: boolean }) {
      return (
        <SyncContextProvider engine={engine} store={store}>
          <Probe name="a" />
          {both ? <Probe name="b" /> : null}
        </SyncContextProvider>
      );
    }
    const view = render(<Tree both />);
    await waitFor(() => expect(seen.a).toBe(0));
    view.rerender(<Tree both={false} />);
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    act(() => emit());
    await waitFor(() => expect(seen.a).toBe(1));
  });

  it("keeps reading its own key for the hook that stays when the first one changes key", async () => {
    const { store, engine, emit } = setup();
    const seen: Record<string, number | undefined> = {};
    function Probe({ name, scope }: { name: string; scope: string }) {
      seen[name] = useReplicaRows("issues", { scopeKey: scope })?.length;
      return null;
    }
    const tree = (scopeA: string) => (
      <SyncContextProvider engine={engine} store={store}>
        <Probe name="a" scope={scopeA} />
        <Probe name="b" scope="team:t1" />
      </SyncContextProvider>
    );
    const view = render(tree("team:t1"));
    await waitFor(() => expect(seen.b).toBe(0));
    // `a` acquired the shared key first; it now moves to another scope.
    view.rerender(tree("team:t2"));
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    act(() => emit());
    await waitFor(() => expect(seen.b).toBe(1));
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

  it("lists every warm scope and every ready one, and stays undefined before an access state", async () => {
    const { store, emit, wrapper } = setup();
    const { result } = renderHook(() => useReplicaScopes(), { wrapper });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current).toBeUndefined();

    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "team:t1", "team:t2"] });
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:t1", seq: 3 } });
    act(() => emit());
    await waitFor(() =>
      expect(result.current).toEqual({ warm: ["ws", "team:t1", "team:t2"], ready: ["team:t1"] }),
    );

    // A scope that left the access state is no longer warm, nor ready, even with a stored cursor.
    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t2"] });
    act(() => emit());
    await waitFor(() => expect(result.current).toEqual({ warm: ["ws", "team:t2"], ready: [] }));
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

describe("signOutLocal", () => {
  it("waits for the round in flight before it empties the replica", async () => {
    const store = new MemoryLocalStore();
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    let release: () => void = () => {};
    const inFlight = new Promise<void>((resolve) => {
      release = resolve;
    });
    const engine = {
      subscribe: () => () => {},
      getStatus: () => ({}),
      stop: () => {},
      idle: () => inFlight,
    } as unknown as SyncEngine;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SyncContextProvider engine={engine} store={store}>
        {children}
      </SyncContextProvider>
    );
    const { result } = renderHook(() => useSyncEngine(), { wrapper });
    const done = result.current.signOutLocal();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await store.listRows("issues")).toHaveLength(1);
    release();
    await done;
    expect(await store.listRows("issues")).toEqual([]);
  });
});

describe("signOutLocal override", () => {
  it("runs the app's sign-out instead of clearing the store (the web's OPFS replica wipes folders)", async () => {
    const store = new MemoryLocalStore();
    await store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    const engine = { subscribe: () => () => {}, getStatus: () => ({}) } as unknown as SyncEngine;
    const custom = vi.fn(async () => {});
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SyncContextProvider engine={engine} store={store} signOutLocal={custom}>
        {children}
      </SyncContextProvider>
    );
    const { result } = renderHook(() => useSyncEngine(), { wrapper });
    await result.current.signOutLocal();
    expect(custom).toHaveBeenCalledTimes(1);
    expect(await store.listRows("issues")).toHaveLength(1);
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
