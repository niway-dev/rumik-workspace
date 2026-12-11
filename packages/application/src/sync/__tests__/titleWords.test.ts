import { describe, expect, it } from "vitest";
import fixture from "./titleWords.fixture.json";
import { titleWords } from "../title-words";

describe("titleWords", () => {
  it("matches the shared fixture", () => {
    expect(fixture.inputs.map(titleWords)).toEqual(fixture.expected);
  });

  it("returns no words for an empty or punctuation-only text", () => {
    expect(titleWords("")).toEqual([]);
    expect(titleWords("  -- !! ")).toEqual([]);
  });
});
