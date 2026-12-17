import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mutation, syncOnce } = vi.hoisted(() => ({ mutation: vi.fn(), syncOnce: vi.fn() }));
vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => ({ mutation }),
}));
vi.mock("@rumik/sync-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/sync-react")>()),
  useSyncEngine: () => ({ engine: { syncOnce } }),
}));

import { useDocsActions } from "../use-docs-actions";

beforeEach(() => {
  mutation.mockReset().mockResolvedValue({});
  syncOnce.mockReset().mockResolvedValue(undefined);
});

const move = async (from: string, to: string) => {
  const { result } = renderHook(() => useDocsActions("w1"));
  await result.current.moveDocScope("d1", from, to);
};

describe("useDocsActions.moveDocScope (desktop)", () => {
  it("moves between the workspace and a team through moveDoc, then pulls the replica", async () => {
    await move("team:t1", "ws");
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(getFunctionName(mutation.mock.calls[0]![0])).toBe("docs:moveDoc");
    expect(mutation.mock.calls[0]![1]).toMatchObject({
      workspaceId: "w1",
      docId: "d1",
      toScopeKey: "ws",
    });
    expect(syncOnce).toHaveBeenCalledTimes(1);
  });

  it("hides a published doc through moveDoc into the member's drafts", async () => {
    await move("ws", "user:m1");
    expect(getFunctionName(mutation.mock.calls[0]![0])).toBe("docs:moveDoc");
    expect(mutation.mock.calls[0]![1]).toMatchObject({ toScopeKey: "user:m1" });
  });

  it("publishes a private draft through publishDoc", async () => {
    await move("user:m1", "team:t1");
    expect(getFunctionName(mutation.mock.calls[0]![0])).toBe("docs:publishDoc");
    expect(mutation.mock.calls[0]![1]).toMatchObject({ docId: "d1", toScopeKey: "team:t1" });
  });

  it("writes nothing for the scope the doc is already in", async () => {
    await move("ws", "ws");
    expect(mutation).not.toHaveBeenCalled();
    expect(syncOnce).not.toHaveBeenCalled();
  });

  it("does not fail the move when the replica pull fails", async () => {
    syncOnce.mockRejectedValue(new Error("offline"));
    await expect(move("ws", "team:t1")).resolves.toBeUndefined();
  });
});
