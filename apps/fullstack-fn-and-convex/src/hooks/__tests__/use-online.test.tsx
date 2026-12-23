import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { useCanReachServer } from "../use-online";

afterEach(() => vi.restoreAllMocks());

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
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return {
    wrapper,
    setStatus(patch: Partial<SyncStatus>) {
      status = { ...status, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

describe("useCanReachServer", () => {
  it("reads browser online and the sync offline slice without conditional hooks", async () => {
    let online = true;
    vi.spyOn(window.navigator, "onLine", "get").mockImplementation(() => online);
    const { wrapper, setStatus } = harness();
    const { result } = renderHook(() => useCanReachServer(), { wrapper });
    expect(result.current).toBe(true);

    // Flipping browser connectivity used to skip the sync-status hook call on the next render.
    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    await waitFor(() => expect(result.current).toBe(false));

    online = true;
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(result.current).toBe(true));

    act(() => setStatus({ state: "offline" }));
    await waitFor(() => expect(result.current).toBe(false));

    act(() => setStatus({ state: "syncing" }));
    await waitFor(() => expect(result.current).toBe(true));
  });
});
