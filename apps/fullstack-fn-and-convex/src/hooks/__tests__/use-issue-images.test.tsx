import { renderHook } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { generateUploadUrl, action } = vi.hoisted(() => ({
  generateUploadUrl: vi.fn(),
  action: vi.fn(),
}));
vi.mock("convex/react", () => ({
  useMutation: () => generateUploadUrl,
  useConvex: () => ({ action }),
}));

import { useImageUpload } from "../use-issue-images";

const file = new File([new Uint8Array(4)], "shot.png", { type: "image/png" });
const target = { workspaceId: "ws1", teamId: "t1", rootKind: "issue", rootId: "i1" };

beforeEach(() => {
  generateUploadUrl
    .mockReset()
    .mockResolvedValue({ uploadUrl: "https://up.test/u", attachmentId: "att-1" });
  action.mockReset().mockResolvedValue({ attachmentId: "a1", contentType: "image/png", size: 4 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ storageId: "s1" }), { status: 200 })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("useImageUpload (web)", () => {
  it("asks for a URL, posts the bytes, then finalizes against the issue's team (AC16)", async () => {
    const { result } = renderHook(() => useImageUpload("ws1", "t1"));
    await expect(result.current(file, "i1")).resolves.toBe("a1");
    expect(generateUploadUrl).toHaveBeenCalledWith({
      ...target,
      size: 4,
      contentType: "image/png",
      sha256: expect.any(String),
      fileName: "shot.png",
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://up.test/u",
      expect.objectContaining({ method: "POST", body: file }),
    );
    expect(getFunctionName(action.mock.calls[0]![0])).toBe("attachments:finalize");
    expect(action.mock.calls[0]![1]).toEqual({ ...target, attachmentId: "att-1", storageId: "s1" });
  });

  it("shows the server's copy for a refusal and a plain message for a local one", async () => {
    action.mockRejectedValueOnce(
      new ConvexError({
        code: "VALIDATION",
        message: "An issue holds at most 25 images",
        reason: "full",
      }),
    );
    const { result } = renderHook(() => useImageUpload("ws1", "t1"));
    await expect(result.current(file, "i1")).rejects.toThrow(/25 images/);
    const gif = new File([new Uint8Array(4)], "x.svg", { type: "image/svg+xml" });
    await expect(result.current(gif, "i1")).rejects.toThrow(/PNG, JPEG, GIF and WebP/);
    expect(generateUploadUrl).toHaveBeenCalledTimes(1);
  });
});
