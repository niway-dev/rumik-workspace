import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mutation, syncOnce } = vi.hoisted(() => ({ mutation: vi.fn(), syncOnce: vi.fn() }));
vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useMutation: () => mutation,
}));
vi.mock("@rumik/sync-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@rumik/sync-react")>()),
  useSyncEngine: () => ({ engine: { syncOnce } }),
}));

import { useDocsActions } from "../use-docs-actions";

beforeEach(() => {
  mutation.mockReset();
  syncOnce.mockReset().mockResolvedValue(undefined);
});

describe("useDocsActions.createDoc with a title (web)", () => {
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
    return mutation.mock.calls.map((call) => (call[0] as { docId: string }).docId);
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
