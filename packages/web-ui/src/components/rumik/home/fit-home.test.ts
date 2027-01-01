import { describe, expect, it } from "vitest";
import { fitHome, fitOwnList, type HomeFitCounts } from "./fit-home";

const normalCounts: HomeFitCounts = {
  list: 7,
  unassigned: 6,
  updated: 8,
  private: 6,
  inbox: 8,
  docs: 4,
  agents: 2,
};

const totalShown = (fit: ReturnType<typeof fitHome>) =>
  fit.list.shown +
  fit.unassigned.shown +
  fit.updated.shown +
  fit.private.shown +
  fit.inbox.shown +
  fit.docs.shown;

describe("fitHome", () => {
  it("fits the five plan sizes", () => {
    const min = fitHome({
      width: 800,
      height: 540,
      counts: { ...normalCounts, agents: 0 },
    });
    expect(min.layout).toBe("two");
    expect(min.stacked).toBe(false);
    expect(min.tall).toBe(false);
    expect(min.rowHeight).toBe(32);
    expect(min.rightColumnWidth).toBe(280);
    expect(min.note).toEqual({ tall: false, height: 56, boxHeight: 36 });
    expect(min.columns).toBe("minmax(0, 1fr) 280px");
    expect(min.used.left).toBeLessThanOrEqual(540);
    expect(min.used.right).toBeLessThanOrEqual(540);

    const compact = fitHome({
      width: 900,
      height: 600,
      counts: { ...normalCounts, agents: 0 },
    });
    expect(compact.layout).toBe("two");
    expect(compact.rowHeight).toBe(32);
    expect(compact.rightColumnWidth).toBe(316);
    expect(compact.docs.shown).toBe(0);

    const mid = fitHome({
      width: 1000,
      height: 720,
      counts: normalCounts,
    });
    expect(mid.layout).toBe("two");
    expect(mid.tall).toBe(true);
    expect(mid.rowHeight).toBe(36);
    expect(mid.rightColumnWidth).toBe(316);
    expect(mid.note.tall).toBe(false);
    expect(mid.used.left).toBeLessThanOrEqual(720);
    expect(mid.used.right).toBeLessThanOrEqual(720);

    const wide = fitHome({
      width: 1280,
      height: 800,
      counts: normalCounts,
    });
    expect(wide.layout).toBe("three");
    expect(wide.tall).toBe(true);
    expect(wide.rowHeight).toBe(36);
    expect(wide.rightColumnWidth).toBeNull();
    expect(wide.columns).toBe("minmax(0, 1.55fr) minmax(0, 1fr) minmax(0, 1fr)");
    expect(wide.note).toEqual({ tall: true, height: 152, boxHeight: 132 });
    expect(wide.used.left).toBeLessThanOrEqual(800);
    expect(wide.used.middle).toBeLessThanOrEqual(800);
    expect(wide.used.right).toBeLessThanOrEqual(800);

    const large = fitHome({
      width: 1440,
      height: 900,
      counts: normalCounts,
    });
    expect(large.layout).toBe("three");
    expect(large.rowHeight).toBe(36);
    expect(large.note.tall).toBe(true);
    expect(large.docs.shown).toBe(4);
    expect(large.used.left).toBeLessThanOrEqual(900);
    expect(large.used.middle).toBeLessThanOrEqual(900);
    expect(large.used.right).toBeLessThanOrEqual(900);
    expect(large.overlayWidth).toBe(520);
    expect(compact.overlayWidth).toBe(400);
    expect(min.overlayWidth).toBe(360);
  });

  it("clamps the own list at k = 0 and k = 1", () => {
    expect(fitOwnList(5, 0)).toEqual({ shown: 0, more: 5 });
    expect(fitOwnList(5, 1)).toEqual({ shown: 0, more: 5 });
    expect(fitOwnList(5, 2)).toEqual({ shown: 1, more: 4 });
    expect(fitOwnList(0, 0)).toEqual({ shown: 0, more: 0 });
    expect(fitOwnList(1, 1)).toEqual({ shown: 1, more: 0 });
  });

  it("reduces by 48 px without cutting a row", () => {
    const counts: HomeFitCounts = { ...normalCounts, agents: 0 };
    const full = fitHome({ width: 900, height: 600, counts });
    const reduced = fitHome({ width: 900, height: 552, counts });
    expect(reduced.used.left).toBeLessThanOrEqual(552);
    expect(reduced.used.right).toBeLessThanOrEqual(552);
    expect(full.used.left).toBeLessThanOrEqual(600);
    expect(full.used.right).toBeLessThanOrEqual(600);
    expect(totalShown(reduced)).toBeLessThanOrEqual(totalShown(full));
    const rightRows = (fit: typeof full) => fit.inbox.shown + fit.private.shown + fit.docs.shown;
    expect(rightRows(reduced)).toBeLessThan(rightRows(full));
  });

  it("scales every size with the root font, showing fewer rows at 150 %", () => {
    const base = fitHome({ width: 1400, height: 1020, counts: normalCounts });
    const scaled = fitHome({
      width: 1400,
      height: 1020,
      counts: normalCounts,
      rootFontSize: 24,
    });
    expect(scaled.scale).toBe(1.5);
    expect(scaled.rowHeight).toBe(base.rowHeight * 1.5);
    expect(scaled.sizes.inboxRow).toBe(base.sizes.inboxRow * 1.5);
    expect(totalShown(scaled)).toBeLessThan(totalShown(base));
    expect(scaled.used.left).toBeLessThanOrEqual(1020);
    expect(scaled.used.middle).toBeLessThanOrEqual(1020);
    expect(scaled.used.right).toBeLessThanOrEqual(1020);

    const cramped = fitHome({
      width: 900,
      height: 600,
      counts: normalCounts,
      rootFontSize: 24,
    });
    expect(cramped.layout).toBe("stacked");
  });

  it("stacks below 800 px wide or 460 px tall, capping every block at five rows", () => {
    const narrow = fitHome({ width: 799, height: 700, counts: normalCounts });
    expect(narrow.layout).toBe("stacked");
    expect(narrow.stacked).toBe(true);
    expect(narrow.list.shown).toBe(5);
    expect(narrow.list.more).toBe(2);
    expect(narrow.unassigned.shown).toBe(5);
    expect(narrow.updated.shown).toBe(5);
    expect(narrow.private.shown).toBe(5);
    expect(narrow.inbox.shown).toBe(5);
    expect(narrow.docs.shown).toBe(4);
    expect(narrow.overlayWidth).toBeNull();

    const short = fitHome({ width: 900, height: 459, counts: normalCounts });
    expect(short.layout).toBe("stacked");
    expect(short.stacked).toBe(true);
    expect(short.rowHeight).toBe(32);
    expect(short.inbox.shown).toBe(5);
  });

  it("hides Unassigned and Updated under two rows, and docs under two", () => {
    const fit = fitHome({
      width: 900,
      height: 520,
      counts: {
        list: 0,
        unassigned: 6,
        updated: 8,
        private: 4,
        inbox: 2,
        docs: 4,
        agents: 0,
      },
    });
    expect(fit.unassigned.shown === 0 || fit.unassigned.shown >= 2).toBe(true);
    expect(fit.updated.shown === 0 || fit.updated.shown >= 2).toBe(true);
    expect(fit.docs.shown === 0 || fit.docs.shown >= 2).toBe(true);
    const many = fitHome({
      width: 900,
      height: 760,
      counts: { ...normalCounts, agents: 0, unassigned: 2, updated: 4 },
    });
    expect(many.unassigned.shown).toBe(2);
    expect(many.updated.shown).toBeGreaterThanOrEqual(2);
  });

  it("shows a single Unassigned or Updated issue only when one row fits", () => {
    const base = {
      list: 9,
      unassigned: 0,
      updated: 0,
      private: 0,
      inbox: 0,
      docs: 0,
      agents: 0,
    };
    const unassigned = fitHome({
      width: 900,
      height: 460,
      counts: { ...base, unassigned: 1 },
    });
    expect(unassigned.unassigned.shown).toBe(1);
    expect(unassigned.used.left).toBeLessThanOrEqual(460);
    const updated = fitHome({
      width: 900,
      height: 460,
      counts: { ...base, updated: 1 },
    });
    expect(updated.updated.shown).toBe(1);
    expect(updated.used.left).toBeLessThanOrEqual(460);
    const tooShort = fitHome({
      width: 900,
      height: 460,
      counts: { ...base, list: 10, unassigned: 1 },
    });
    expect(tooShort.unassigned.shown).toBe(0);
  });

  it("keeps at least three private rows or one empty line", () => {
    const fit = fitHome({
      width: 900,
      height: 520,
      counts: { ...normalCounts, private: 6, agents: 0 },
    });
    expect(fit.private.shown).toBeGreaterThanOrEqual(3);
    const empty = fitHome({
      width: 900,
      height: 520,
      counts: { ...normalCounts, private: 0, agents: 0 },
    });
    expect(empty.private.shown).toBe(0);
    expect(empty.used.right).toBeLessThanOrEqual(520);
  });

  it("never shows more than the height across random valid boxes and counts", () => {
    let seed = 42;
    const next = (max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };
    for (let i = 0; i < 400; i += 1) {
      const width = 800 + next(1200);
      const height = 460 + next(1000);
      const rootFontSize = next(2) === 0 ? 16 : 24;
      const counts: HomeFitCounts = {
        list: next(20),
        unassigned: next(20),
        updated: next(20),
        private: next(20),
        inbox: next(20),
        docs: next(10),
        agents: next(5),
        startHere: next(5),
      };
      if (counts.startHere === 0) delete counts.startHere;
      const fit = fitHome({ width, height, counts, rootFontSize });
      if (fit.stacked) continue;
      expect(
        fit.used.left,
        JSON.stringify({ width, height, rootFontSize, counts }),
      ).toBeLessThanOrEqual(height + 1e-6);
      expect(fit.used.middle).toBeLessThanOrEqual(height + 1e-6);
      expect(fit.used.right).toBeLessThanOrEqual(height + 1e-6);
      expect(fit.list.shown).toBeLessThanOrEqual(counts.list);
      expect(fit.unassigned.shown).toBeLessThanOrEqual(counts.unassigned);
      expect(fit.updated.shown).toBeLessThanOrEqual(counts.updated);
      expect(fit.private.shown).toBeLessThanOrEqual(counts.private);
      expect(fit.inbox.shown).toBeLessThanOrEqual(counts.inbox);
      expect(fit.docs.shown).toBeLessThanOrEqual(Math.min(counts.docs, 4));
      if (fit.unassigned.shown > 0) {
        expect(fit.unassigned.shown).toBeGreaterThanOrEqual(Math.min(2, counts.unassigned));
      }
      if (fit.updated.shown > 0) {
        expect(fit.updated.shown).toBeGreaterThanOrEqual(Math.min(2, counts.updated));
      }
      if (fit.docs.shown > 0) {
        expect(fit.docs.shown).toBeGreaterThanOrEqual(Math.min(2, counts.docs));
      }
    }
  });
});
