import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyDocDraft, createCopySchedule, type DraftCopyDeps } from "../private-draft";

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

class Gone extends Error {}

/** The server's drafts: `saveDocDraft` is conditional on `expectedSavedAt`, like the real one. */
function server() {
  const drafts = new Map<string, { savedAt: number; content: unknown; open: boolean }>();
  let clock = 100;
  let ids = 0;
  const deps: DraftCopyDeps = {
    saveDocDraft: async (input) => {
      const stored = drafts.get(input.changesetId);
      if (stored === undefined) {
        if (input.expectedSavedAt !== undefined) throw new Gone("DRAFT_MOVED");
      } else if (!stored.open || stored.savedAt !== input.expectedSavedAt) {
        throw new Gone("DRAFT_MOVED");
      }
      clock += 1;
      drafts.set(input.changesetId, { savedAt: clock, content: input.content, open: true });
      return { changesetId: input.changesetId, savedAt: clock };
    },
    newId: () => `cs-${++ids}`,
    isDraftGone: (error) => error instanceof Gone,
  };
  return { deps, drafts };
}

const input = { docId: "d1", baseRev: 1, baseContent: doc("base") };

describe("copyDocDraft", () => {
  it("creates a draft, then keeps writing to the one the text comes from", async () => {
    const t = server();
    const first = await copyDocDraft(t.deps, { ...input, content: doc("one"), from: null });
    const second = await copyDocDraft(t.deps, { ...input, content: doc("two"), from: first.ref });
    expect(second.ref.changesetId).toBe(first.ref.changesetId);
    expect(second.forked).toBe(false);
    expect([...t.drafts.values()].map((draft) => draft.content)).toEqual([doc("two")]);
  });

  it("keeps both texts when another device saved the draft meanwhile", async () => {
    const t = server();
    const mine = await copyDocDraft(t.deps, { ...input, content: doc("start"), from: null });
    await copyDocDraft(t.deps, { ...input, content: doc("other device"), from: mine.ref });
    const late = await copyDocDraft(t.deps, { ...input, content: doc("this"), from: mine.ref });
    expect(late.forked).toBe(true);
    expect(late.ref.changesetId).not.toBe(mine.ref.changesetId);
    expect([...t.drafts.values()].map((draft) => draft.content)).toEqual([
      doc("other device"),
      doc("this"),
    ]);
  });

  it("keeps the text as a new draft when its draft was published or discarded", async () => {
    const t = server();
    const mine = await copyDocDraft(t.deps, { ...input, content: doc("one"), from: null });
    t.drafts.get(mine.ref.changesetId)!.open = false;
    const next = await copyDocDraft(t.deps, { ...input, content: doc("two"), from: mine.ref });
    expect(next.forked).toBe(true);
    expect(t.drafts.get(next.ref.changesetId)?.content).toEqual(doc("two"));
  });

  it("passes on a refusal that a new draft would not solve", async () => {
    const t = server();
    const denied = new Error("No write access to this document");
    t.deps.saveDocDraft = async () => {
      throw denied;
    };
    await expect(copyDocDraft(t.deps, { ...input, content: doc("one"), from: null })).rejects.toBe(
      denied,
    );
  });
});

describe("createCopySchedule", () => {
  beforeEach(() => void vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    const runs: number[] = [];
    const start = Date.now();
    const schedule = createCopySchedule({
      run: async () => void runs.push((Date.now() - start) / 1000),
    });
    return { schedule, runs };
  };

  it("copies 30 seconds after the last keystroke", async () => {
    const { schedule, runs } = setup();
    schedule.typed();
    await vi.advanceTimersByTimeAsync(10_000);
    schedule.typed();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toEqual([40]);
  });

  it("copies once a minute while the typing does not stop, never per keystroke", async () => {
    const { schedule, runs } = setup();
    for (let second = 0; second < 300; second += 2) {
      schedule.typed();
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(runs).toEqual([60, 120, 180, 240, 300]);
  });

  it("waits a minute between two timed copies with short pauses", async () => {
    const { schedule, runs } = setup();
    schedule.typed();
    await vi.advanceTimersByTimeAsync(30_000);
    schedule.typed();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(runs).toEqual([30]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runs).toEqual([30, 90]);
  });

  it("copies at once on a blur, and not again when nothing was typed since", async () => {
    const { schedule, runs } = setup();
    schedule.typed();
    await schedule.flush();
    await schedule.flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toEqual([0]);
  });

  it("does nothing more once cancelled", async () => {
    const { schedule, runs } = setup();
    schedule.typed();
    schedule.cancel();
    await schedule.flush();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(runs).toEqual([]);
  });
});
