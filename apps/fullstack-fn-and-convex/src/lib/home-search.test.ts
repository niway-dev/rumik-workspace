import { describe, expect, it } from "vitest";
import { parseHomeSearch } from "./home-search";

describe("Home search", () => {
  it("reads the list tab and the open issue, dropping unknown or empty values", () => {
    expect(parseHomeSearch({})).toEqual({});
    expect(parseHomeSearch({ filter: "assigned", peek: "i1" })).toEqual({
      filter: "assigned",
      peek: "i1",
    });
    expect(parseHomeSearch({ filter: "created", peek: "" })).toEqual({ filter: "created" });
    expect(parseHomeSearch({ filter: "other", peek: 4 })).toEqual({});
  });
});
