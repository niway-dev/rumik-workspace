import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mutation, action } = vi.hoisted(() => ({ mutation: vi.fn(), action: vi.fn() }));
vi.mock("@/features/sync/desktop-sync-provider", () => ({
  useConvexClient: () => ({ mutation, action }),
}));

import { useImageUpload } from "../use-issue-images";

const file = new File([new Uint8Array(4)], "shot.png", { type: "image/png" });

beforeEach(() => {
  mutation.mockReset().mockResolvedValue({ uploadUrl: "https://up.test/u", attachmentId: "att-1" });
  action.mockReset().mockResolvedValue({ attachmentId: "a1", contentType: "image/png", size: 4 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ storageId: "s1" }), { status: 200 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("useImageUpload (desktop)", () => {
  it("uploads over the sync provider's client in the server's three steps (AC16)", async () => {
    const { result } = renderHook(() => useImageUpload("ws1", "t1"));
    await expect(result.current(file, "i1")).resolves.toBe("a1");
    const target = { workspaceId: "ws1", teamId: "t1", rootKind: "issue", rootId: "i1" };
    expect(getFunctionName(mutation.mock.calls[0]![0])).toBe("attachments:generateUploadUrl");
    expect(mutation.mock.calls[0]![1]).toEqual({
      ...target,
      size: 4,
      contentType: "image/png",
      sha256: expect.any(String),
      fileName: "shot.png",
    });
    expect(getFunctionName(action.mock.calls[0]![0])).toBe("attachments:finalize");
    expect(action.mock.calls[0]![1]).toEqual({ ...target, attachmentId: "att-1", storageId: "s1" });
  });

  it("refuses when the workspace row is not available, without any request", async () => {
    const { result } = renderHook(() => useImageUpload(null, "t1"));
    await expect(result.current(file, "i1")).rejects.toThrow(/workspace/);
    expect(mutation).not.toHaveBeenCalled();
  });
});
