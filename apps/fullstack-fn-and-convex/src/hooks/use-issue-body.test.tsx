import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import { SyncContextProvider } from "@rumik/sync-react";

const live = { data: undefined as unknown, refetch: vi.fn(), enabled: undefined as unknown };
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { enabled?: boolean }) => {
    live.enabled = options.enabled;
    return live;
  },
}));

import { useIssueBody } from "./use-issue-body";

function setup(engine: Partial<Record<"openBody" | "syncOnce", ReturnType<typeof vi.fn>>>) {
  const full = {
    subscribe: () => () => {},
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    stop: () => {},
    openBody: vi.fn(async () => null),
    syncOnce: vi.fn(async () => {}),
    ...engine,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={full as unknown as SyncEngine} store={new MemoryLocalStore()}>
      {children}
    </SyncContextProvider>
  );
  return { full, wrapper };
}

describe("useIssueBody", () => {
  it("reads a warm team's body from the engine and never enables the live query", async () => {
    const openBody = vi.fn(async () => ({ rev: 3, content: { type: "doc" } }));
    const { wrapper } = setup({ openBody });
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: true }),
      { wrapper },
    );
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toEqual({ rev: 3, content: { type: "doc" } }));
    expect(openBody).toHaveBeenCalledWith("i1");
    expect(live.enabled).toBe(false);
  });

  it("reads an admin's non-member team through the live query and never the engine", () => {
    live.data = { rev: 2, content: { type: "doc", live: true } };
    const { full, wrapper } = setup({});
    const { result } = renderHook(
      () => useIssueBody({ workspaceId: "w", issueId: "i1", warm: false }),
      { wrapper },
    );
    expect(result.current.data).toEqual({ rev: 2, content: { type: "doc", live: true } });
    expect(live.enabled).toBe(true);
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
});
