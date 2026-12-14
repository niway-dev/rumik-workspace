import { describe, expect, it, vi } from "vitest";
import { isOtActive, saveBodyOverOt } from "./save-over-ot";

const input = { docId: "d", baseRev: 3, content: { type: "doc" } };
const otActive = { data: { code: "CONFLICT", reason: "OT_ACTIVE", otEpoch: 2, baseBodyRev: 3 } };

describe("saveBodyOverOt", () => {
  it("saves normally when no session is live", async () => {
    const save = vi.fn(async () => ({ rev: 4 }));
    const mergeIncoming = vi.fn();
    expect(await saveBodyOverOt(input, { save, mergeIncoming })).toEqual({ rev: 4 });
    expect(mergeIncoming).not.toHaveBeenCalled();
  });

  it("sends the content to mergeIncoming on OT_ACTIVE", async () => {
    const save = vi.fn(async () => {
      throw otActive;
    });
    const mergeIncoming = vi.fn(async () => ({ content: input.content }));
    expect(await saveBodyOverOt(input, { save, mergeIncoming })).toEqual({ rev: 3 });
    expect(mergeIncoming).toHaveBeenCalledWith({ baseBodyRev: 3, content: input.content });
  });

  it("hands the base text it merged against to mergeIncoming", async () => {
    const save = vi.fn(async () => {
      throw otActive;
    });
    const mergeIncoming = vi.fn(async () => ({ content: input.content }));
    const baseContent = { type: "doc", content: [] };
    await saveBodyOverOt({ ...input, baseContent }, { save, mergeIncoming });
    expect(mergeIncoming).toHaveBeenCalledWith({
      baseBodyRev: 3,
      content: input.content,
      baseContent,
    });
  });

  it("lets other conflicts and a merge conflict through to the caller", async () => {
    const stale = { data: { code: "CONFLICT" } };
    const save = vi.fn(async () => {
      throw stale;
    });
    await expect(saveBodyOverOt(input, { save, mergeIncoming: vi.fn() })).rejects.toBe(stale);
    const lost = { data: { code: "CONFLICT", reason: "MERGE_CONFLICT" } };
    const failing = vi.fn(async () => {
      throw otActive;
    });
    await expect(
      saveBodyOverOt(input, {
        save: failing,
        mergeIncoming: async () => {
          throw lost;
        },
      }),
    ).rejects.toBe(lost);
    expect(isOtActive(lost)).toBe(false);
  });
});
