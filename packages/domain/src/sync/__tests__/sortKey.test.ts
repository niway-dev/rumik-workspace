import { describe, expect, it } from "vitest";
import { compareSortKeys } from "../index";

describe("compareSortKeys", () => {
  it("orders base62 fractional keys by code unit, not locale collation", () => {
    expect(compareSortKeys("Zz", "a0")).toBeLessThan(0);
    expect(compareSortKeys("aZ", "aa")).toBeLessThan(0);
    expect(compareSortKeys("a0", "a0")).toBe(0);
    expect(compareSortKeys("a0", "Zz")).toBeGreaterThan(0);
  });
});
