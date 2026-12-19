import { describe, expect, it } from "vitest";
import {
  applyGettingStartedPatch,
  checklistView,
  gettingStartedPatchSchema,
  orderItems,
  readGettingStarted,
  type GettingStarted,
} from "../index";

const seeded = (over: Partial<GettingStarted> = {}): GettingStarted => ({
  done: ["workspace", "teams"],
  skipped: [],
  hidden: false,
  boardTipsDone: false,
  startedAt: 10,
  ...over,
});

describe("applyGettingStartedPatch", () => {
  it("seeds the object on the first write and stamps startedAt", () => {
    expect(applyGettingStartedPatch(null, { role: "design", done: ["workspace"] }, 42)).toEqual({
      role: "design",
      done: ["workspace"],
      skipped: [],
      hidden: false,
      boardTipsDone: false,
      startedAt: 42,
    });
  });

  it("adds to done and skipped as unions, so two devices both land", () => {
    const a = applyGettingStartedPatch(seeded(), { done: ["keys"] }, 0);
    const b = applyGettingStartedPatch(a, { done: ["issue", "keys"], skipped: ["agent"] }, 0);
    expect(b.done).toEqual(["workspace", "teams", "keys", "issue"]);
    expect(b.skipped).toEqual(["agent"]);
    expect(b.startedAt).toBe(10);
  });

  it("drops an item from skipped once it is done, and never re-skips a done item", () => {
    const skipped = applyGettingStartedPatch(seeded(), { skipped: ["github"] }, 0);
    const done = applyGettingStartedPatch(skipped, { done: ["github"] }, 0);
    expect(done.skipped).toEqual([]);
    expect(applyGettingStartedPatch(done, { skipped: ["github"] }, 0).skipped).toEqual([]);
  });

  it("overwrites the scalars and clears the role with null", () => {
    const next = applyGettingStartedPatch(
      seeded({ role: "product" }),
      { hidden: true, boardTipsDone: true },
      0,
    );
    expect(next).toMatchObject({ role: "product", hidden: true, boardTipsDone: true });
    expect(applyGettingStartedPatch(next, { role: null }, 0).role).toBeUndefined();
  });
});

describe("gettingStartedPatchSchema", () => {
  it("rejects an unknown item, an unknown role and an unknown key", () => {
    expect(gettingStartedPatchSchema.safeParse({ done: ["coffee"] }).success).toBe(false);
    expect(gettingStartedPatchSchema.safeParse({ role: "ceo" }).success).toBe(false);
    expect(gettingStartedPatchSchema.safeParse({ startedAt: 1 }).success).toBe(false);
    expect(gettingStartedPatchSchema.safeParse({ done: ["issue"], hidden: true }).success).toBe(
      true,
    );
  });
});

describe("readGettingStarted", () => {
  it("returns null without a value and keeps the known items of a newer one", () => {
    expect(readGettingStarted(undefined)).toBeNull();
    expect(
      readGettingStarted({ done: ["issue", "future"], skipped: ["agent"], startedAt: 5 }),
    ).toEqual({
      done: ["issue"],
      skipped: ["agent"],
      hidden: false,
      boardTipsDone: false,
      startedAt: 5,
    });
  });
});

describe("orderItems and checklistView", () => {
  it("puts done items first and the open ones in role order", () => {
    expect(orderItems(seeded({ role: "engineering" }))).toEqual([
      "workspace",
      "teams",
      "agent",
      "github",
      "keys",
      "invite",
      "issue",
    ]);
    expect(orderItems(seeded())).toEqual([
      "workspace",
      "teams",
      "invite",
      "keys",
      "issue",
      "agent",
      "github",
    ]);
  });

  it("counts derived items as done and lists the ones to latch", () => {
    const view = checklistView(seeded({ skipped: ["agent"] }), { agent: true, issue: false });
    expect(view.toLatch).toEqual(["agent"]);
    expect(view.doneCount).toBe(3);
    expect(view.rows.find((row) => row.id === "agent")).toEqual({
      id: "agent",
      done: true,
      skipped: false,
    });
    expect(view.complete).toBe(false);
  });

  it("is complete when every item is done", () => {
    const all = seeded({
      done: ["workspace", "teams", "invite", "keys", "issue", "agent", "github"],
    });
    expect(checklistView(all)).toMatchObject({ doneCount: 7, total: 7, complete: true });
  });
});
