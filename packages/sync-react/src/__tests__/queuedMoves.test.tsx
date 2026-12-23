import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider, useQueuedMoves } from "../index";

function harness() {
  const store = new MemoryLocalStore();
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
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const emit = () => listeners.forEach((listener) => listener());
  const setStatus = (patch: Partial<SyncStatus>) => {
    status = { ...status, ...patch };
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { wrapper, emit, setStatus };
}

describe("useQueuedMoves selectors", () => {
  it("ignores syncing ↔ idle ticks and still tracks queued cards while offline", () => {
    const { wrapper, emit, setStatus } = harness();
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useQueuedMoves();
      },
      { wrapper },
    );
    expect(renders).toBe(1);
    expect(result.current.queuedIds.size).toBe(0);

    act(() => {
      setStatus({ state: "syncing" });
      emit();
    });
    act(() => {
      setStatus({ state: "idle" });
      emit();
    });
    expect(renders).toBe(1);

    // Online, markQueued does not badge the card.
    act(() => result.current.markQueued("i1"));
    expect(result.current.queuedIds.size).toBe(0);

    act(() => {
      setStatus({ state: "offline" });
      emit();
    });
    expect(renders).toBe(2);
    act(() => result.current.markQueued("i1"));
    expect(renders).toBe(3);
    expect(result.current.queuedIds.has("i1")).toBe(true);

    // The outbox drains (pending 1 → 0): queued badges clear.
    act(() => {
      setStatus({ state: "offline", pending: 1 });
      emit();
    });
    expect(renders).toBe(4);
    act(() => {
      setStatus({ state: "idle", pending: 0 });
      emit();
    });
    expect(result.current.queuedIds.size).toBe(0);
  });
});
