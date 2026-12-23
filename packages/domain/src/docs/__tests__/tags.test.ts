import { describe, expect, it } from "vitest";
import { normalizeDocTags } from "../tags";

describe("normalizeDocTags", () => {
  it("trims, lowercases and deduplicates in order, as the server stores them", () => {
    expect(normalizeDocTags([" Design ", "api", "design", "HR", ""])).toEqual([
      "design",
      "api",
      "hr",
    ]);
  });
});
