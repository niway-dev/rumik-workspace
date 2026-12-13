import { describe, expect, it } from "vitest";
import { MAX_SEARCH_RESULTS, searchIssues } from "./issue-search";

const issue = (key: string | null, title: string, updatedAt = 1) => ({ key, title, updatedAt });

describe("searchIssues", () => {
  const items = [
    issue("RMK-1", "Sign in with a passkey", 10),
    issue("RMK-12", "Fix the sign-out redirect", 20),
    issue("RMK-2", "Board column ordering", 30),
    issue(null, "Unsynced draft about passkeys", 5),
  ];

  it("matches nothing for an empty or blank query", () => {
    expect(searchIssues(items, "")).toEqual([]);
    expect(searchIssues(items, "   ")).toEqual([]);
  });

  it("needs every query word to prefix some title word, in any order", () => {
    expect(searchIssues(items, "pass sign").map((i) => i.key)).toEqual(["RMK-1"]);
    expect(searchIssues(items, "passkey sig").map((i) => i.key)).toEqual(["RMK-1"]);
    expect(searchIssues(items, "sign nothing")).toEqual([]);
  });

  it("matches a prefix of a title word, never the middle of one", () => {
    expect(searchIssues(items, "ord").map((i) => i.key)).toEqual(["RMK-2"]);
    expect(searchIssues(items, "rdering")).toEqual([]);
  });

  it("is case-insensitive and treats a hyphen as a word break", () => {
    expect(searchIssues(items, "SIGN-OUT").map((i) => i.key)).toEqual(["RMK-12"]);
    expect(searchIssues(items, "BOARD").map((i) => i.key)).toEqual(["RMK-2"]);
  });

  it("matches the issue key, case-insensitively, by equality or prefix", () => {
    expect(searchIssues(items, "rmk-12").map((i) => i.key)).toEqual(["RMK-12"]);
    expect(searchIssues(items, "RMK-1").map((i) => i.key)).toEqual(["RMK-12", "RMK-1"]);
    expect(searchIssues(items, "rmk-3")).toEqual([]);
  });

  it("finds an issue without a key by its title only", () => {
    expect(searchIssues(items, "unsynced").map((i) => i.title)).toEqual([
      "Unsynced draft about passkeys",
    ]);
  });

  it("orders newest updatedAt first", () => {
    expect(searchIssues(items, "sign").map((i) => i.key)).toEqual(["RMK-12", "RMK-1"]);
  });

  it("caps the results", () => {
    const many = Array.from({ length: 80 }, (_, n) => issue(`RMK-${n + 1}`, "same title", n));
    const found = searchIssues(many, "same");
    expect(found).toHaveLength(MAX_SEARCH_RESULTS);
    expect(MAX_SEARCH_RESULTS).toBe(50);
    expect(found[0]!.updatedAt).toBe(79);
  });
});
