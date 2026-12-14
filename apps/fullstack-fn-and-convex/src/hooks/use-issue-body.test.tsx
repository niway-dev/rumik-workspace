import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { sessionOverOpenBody } from "@/components/issues/__tests__/replicaFixtures";

const live = { data: undefined as unknown, refetch: vi.fn(), args: undefined as unknown };
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    // `["convexQuery", ref, args]`: the third item is `"skip"` when the subscription is off.
    live.args = options.queryKey[2];
    return live;
  },
}));

import { useIssueBody } from "./use-issue-body";

// `useSyncExternalStore` needs the same snapshot until something changes.
const IDLE_STATUS = { state: "idle", pending: 0, rejected: 0, skippedOps: 0, lastSyncedAt: null };

function setup(engine: Partial<Record<"openBody" | "syncOnce", ReturnType<typeof vi.fn>>>) {
  const full: Record<string, unknown> & { openBody: ReturnType<typeof vi.fn> } = {
    subscribe: () => () => {},
    getStatus: () => IDLE_STATUS,
    stop: () => {},
    openBody: vi.fn(async () => null),
    syncOnce: vi.fn(async () => {}),
    ...engine,
  };
  full.openBodySession = sessionOverOpenBody(
    full as unknown as { openBody: (id: string) => Promise<unknown> },
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={full as unknown as SyncEngine} store={new MemoryLocalStore()}>
      {children}
    </SyncContextProvider>
  );
  return { full, wrapper };
}

describe("useIssueBody", () => {
  it("reads a warm team's body from the engine and never subscribes to the live query", async () => {
    const openBody = vi.fn(async () => ({ rev: 3, content: { type: "doc" } }));
    const { wrapper } = setup({ openBody });
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: true }),
      { wrapper },
    );
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toEqual({ rev: 3, content: { type: "doc" } }));
    expect(openBody).toHaveBeenCalledWith("i1");
    expect(live.args).toBe("skip");
  });

  it("reads an admin's non-member team through the live query and never the engine", () => {
    live.data = { rev: 2, content: { type: "doc", live: true } };
    const { full, wrapper } = setup({});
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: false }),
      { wrapper },
    );
    expect(result.current.data).toEqual({ rev: 2, content: { type: "doc", live: true } });
    expect(live.args).toEqual({ workspaceId: "w", rootKind: "issue", rootId: "i1" });
    expect(full.openBody).not.toHaveBeenCalled();
  });

  it("pulls before it reopens the body on reload, and reports a failure without data", async () => {
    const openBody = vi
      .fn()
      .mockResolvedValueOnce({ rev: 1, content: "old" })
      .mockResolvedValueOnce({ rev: 2, content: "new" })
      .mockRejectedValueOnce(new Error("boom"));
    const syncOnce = vi.fn(async () => {});
    const { wrapper } = setup({ openBody, syncOnce });
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toEqual({ rev: 1, content: "old" }));

    let fresh: Awaited<ReturnType<typeof result.current.refetch>> | undefined;
    await act(async () => {
      fresh = await result.current.refetch();
    });
    expect(fresh).toEqual({ data: { rev: 2, content: "new" }, isError: false });
    // Reload must ask the server, never the stored copy.
    expect(openBody).toHaveBeenLastCalledWith("i1", { force: true });
    expect(syncOnce.mock.invocationCallOrder[0]!).toBeLessThan(
      openBody.mock.invocationCallOrder[1]!,
    );

    await act(async () => {
      fresh = await result.current.refetch();
    });
    expect(fresh).toEqual({ data: undefined, isError: true });
    // The editor keeps what it had: a failed reload must not blank the body.
    expect(result.current.data).toEqual({ rev: 2, content: "new" });
  });

  it("never returns the previous issue's body for a render of the next one", async () => {
    const openBody = vi.fn(async (id: string) => ({ rev: 1, content: id }));
    const { wrapper } = setup({ openBody });
    // Every render is recorded: the effect that resets the state runs after the first render.
    const renders: { issueId: string; data: unknown }[] = [];
    const { result, rerender } = renderHook(
      ({ issueId }) => {
        const value = useIssueBody({ workspaceId: "w", issueId, warm: true });
        renders.push({ issueId, data: value.data });
        return value;
      },
      { wrapper, initialProps: { issueId: "i1" } },
    );
    await waitFor(() => expect(result.current.data).toEqual({ rev: 1, content: "i1" }));
    rerender({ issueId: "i2" });
    await waitFor(() => expect(result.current.data).toEqual({ rev: 1, content: "i2" }));
    const crossed = renders.filter(
      (render) =>
        render.issueId === "i2" && (render.data as { content?: string })?.content === "i1",
    );
    expect(crossed).toEqual([]);
  });

  it("forgets the stored body after a save so the next open fetches", async () => {
    const store = new MemoryLocalStore();
    await store.applyBatch({
      upserts: [{ table: "bodies", id: "i1", scopeKey: "team:A", rev: 1, data: {} }],
      deletes: [],
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SyncContextProvider
        engine={
          {
            subscribe: () => () => {},
            getStatus: () => IDLE_STATUS,
            stop: () => {},
            openBody: async () => null,
            openBodySession: () => ({ close: () => {} }),
          } as unknown as SyncEngine
        }
        store={store}
      >
        {children}
      </SyncContextProvider>
    );
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: true }),
      { wrapper },
    );
    await act(async () => {
      await result.current.forget();
    });
    expect(await store.getRow("bodies", "i1")).toBeNull();
  });
});
