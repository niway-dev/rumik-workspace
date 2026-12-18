import { describe, expect, it } from "vitest";
import { sortKeyForSlot } from "./rank";

describe("sortKeyForSlot", () => {
  it("returns a first key for an empty column", () => {
    expect(sortKeyForSlot([], 0)).toBe("a0");
  });

  it("puts a card at the top strictly before the first key", () => {
    const key = sortKeyForSlot(["a1", "a2"], 0);
    expect(key < "a1").toBe(true);
  });

  it("puts a card in the middle strictly between its neighbours", () => {
    const key = sortKeyForSlot(["a0", "a1", "a2"], 2);
    expect(key > "a1" && key < "a2").toBe(true);
  });

  it("puts a card at the bottom strictly after the last key", () => {
    const key = sortKeyForSlot(["a0", "a1"], 2);
    expect(key > "a1").toBe(true);
  });

  it("clamps an out-of-range slot", () => {
    expect(sortKeyForSlot(["a0", "a1"], 99) > "a1").toBe(true);
    expect(sortKeyForSlot(["a0", "a1"], -3) < "a0").toBe(true);
  });

  it("skips a draft create, which has no key, when it picks the neighbours", () => {
    // Drafts sit above the live cards: slot 1 is between the draft and the first live card.
    const key = sortKeyForSlot(["", "a0", "a1"], 1);
    expect(key < "a0").toBe(true);
  });

  it("does not throw when both neighbours hold the same key", () => {
    const key = sortKeyForSlot(["a0", "a0", "a0"], 1);
    expect(key > "a0").toBe(true);
  });

  it("goes after an equal run and below the next greater key", () => {
    const key = sortKeyForSlot(["a0", "a0", "a1"], 1);
    expect(key > "a0" && key < "a1").toBe(true);
  });

  it("recovers from neighbours that are out of order", () => {
    const key = sortKeyForSlot(["a5", "a2", "a9"], 1);
    expect(key > "a5" && key < "a9").toBe(true);
  });
});
