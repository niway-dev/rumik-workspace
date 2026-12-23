import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

  it("never sends a published doc into the member's drafts", async () => {
    await move("ws", "user:m1");
    await move("team:t1", "user:m1");
    expect(mutation).not.toHaveBeenCalled();
    expect(syncOnce).not.toHaveBeenCalled();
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

describe("useDocsActions.createDoc with a title (desktop)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => vi.useRealTimers());

  /** The doc id of each attempt: the first response is lost, the second arrives. */
  const attempts = async (wait: number) => {
    mutation.mockRejectedValueOnce(new Error("lost")).mockResolvedValue({ key: "DOC-7" });
    const { result } = renderHook(() => useDocsActions("w1"));
    const spec = () => result.current.createDoc({ scopeKey: "user:m1", title: "Spec" });
    await expect(spec()).rejects.toThrow("lost");
    vi.advanceTimersByTime(wait);
    await spec();
    return mutation.mock.calls.map((call) => (call[1] as { docId: string }).docId);
  };

  it("retries a lost response with the same doc within five minutes", async () => {
    const [first, second] = await attempts(5 * 60_000);
    expect(second).toBe(first);
  });

  it("makes a new doc for the same title after five minutes", async () => {
    const [first, second] = await attempts(5 * 60_000 + 1);
    expect(second).not.toBe(first);
  });
});
