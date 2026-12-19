import { describe, expect, it, vi } from "vitest";
import { createDocFromNote, newSpawnIds } from "./spawn-doc";

describe("createDocFromNote", () => {
  it("creates one workspace document with its first body in a single mutation", async () => {
    const mutation = vi.fn(async (_ref: unknown, _args: unknown) => ({ key: "DOC-7" }));
    const ids = newSpawnIds();
    const content = { type: "doc", content: [] };
    const result = await createDocFromNote({ mutation } as never, {
      workspaceId: "w1",
      title: "Plan",
      content,
      ids,
    });
    expect(result).toEqual({ docId: ids.docId, key: "DOC-7" });
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0]?.[1]).toMatchObject({
      workspaceId: "w1",
      scopeKey: "ws",
      title: "Plan",
      content,
      ...ids,
    });
  });

  it("sends the same ids on a retry so a lost response replays instead of duplicating", async () => {
    const mutation = vi
      .fn()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ key: "DOC-7" });
    const ids = newSpawnIds();
    const input = { workspaceId: "w1", title: "Plan", content: {}, ids };
    await expect(createDocFromNote({ mutation } as never, input)).rejects.toThrow("network");
    await createDocFromNote({ mutation } as never, input);
    const [first, second] = mutation.mock.calls.map((call) => call[1]);
    expect(second).toMatchObject({ docId: first.docId, operationId: first.operationId });
  });

  it("makes fresh ids for each proposal", () => {
    expect(newSpawnIds().docId).not.toBe(newSpawnIds().docId);
  });
});
