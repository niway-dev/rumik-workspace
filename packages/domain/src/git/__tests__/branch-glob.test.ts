import { describe, expect, it } from "vitest";
import { MAX_BRANCH_GLOB_LENGTH, matchBranchGlob, validateBranchGlob } from "../branch-glob";

describe("matchBranchGlob", () => {
  it.each([
    ["main", "main", true],
    ["main", "main2", false],
    ["release/*", "release/1.0", true],
    ["release/*", "release/1.0/hotfix", false],
    ["release/**", "release/1.0/hotfix", true],
    ["release/**", "release/", true],
    ["**", "a/b/c", true],
    ["*", "a/b", false],
    ["*", "", true],
    ["feat/?", "feat/a", true],
    ["feat/?", "feat/", false],
    ["feat/?", "feat//", false],
    ["feat/*/done", "feat/x/done", true],
    ["feat/*/done", "feat/x/y/done", false],
    ["feat/**/done", "feat/x/y/done", true],
    ["a*b*c", "aXbYc", true],
    ["a*b*c", "aXbY", false],
    ["", "", true],
    ["", "a", false],
    ["a.b", "aXb", false],
    ["[a]+(b)", "[a]+(b)", true],
  ])("%s vs %s is %s", (pattern, branch, expected) => {
    expect(matchBranchGlob(pattern, branch)).toBe(expected);
  });

  it("stays fast on a pattern that makes a regular expression backtrack", () => {
    const pattern = "*a".repeat(60) + "b";
    const branch = "a".repeat(5_000);
    const start = performance.now();
    expect(matchBranchGlob(pattern, branch)).toBe(false);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("validateBranchGlob", () => {
  it("accepts an ordinary glob", () => {
    expect(validateBranchGlob("release/**")).toBeNull();
  });

  it("refuses empty, long, whitespace and control characters", () => {
    expect(validateBranchGlob("")).not.toBeNull();
    expect(validateBranchGlob("a".repeat(MAX_BRANCH_GLOB_LENGTH))).toBeNull();
    expect(validateBranchGlob("a".repeat(MAX_BRANCH_GLOB_LENGTH + 1))).not.toBeNull();
    expect(validateBranchGlob("a b")).not.toBeNull();
    expect(validateBranchGlob("a\tb")).not.toBeNull();
    expect(validateBranchGlob("a\u0000b")).not.toBeNull();
  });
});
