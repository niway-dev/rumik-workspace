import { describe, expect, test } from "bun:test";
import { CHECKS, markdownTable, runChecks, selectChecks } from "./verify";

const silent = () => {};

describe("verify", () => {
  test("verify runs every check; verify:pr leaves out only the tests", () => {
    expect(selectChecks(true)).toEqual([...CHECKS]);
    const skipped = CHECKS.filter((check) => !selectChecks(false).includes(check));
    expect(skipped.map(({ name }) => name)).toEqual([
      "App and package tests",
      "Repository script tests",
    ]);
  });

  test("names each check as it starts", () => {
    const lines: string[] = [];
    runChecks(
      [{ name: "Lint", command: ["bun", "run", "lint"] }],
      () => 0,
      (line) => lines.push(line),
    );
    expect(lines).toEqual(["\n=== [1/1] Lint: bun run lint"]);
  });

  test("stops at the first failure and reports the rest as not run", () => {
    const ran: string[] = [];
    const checks = ["a", "b", "c"].map((name) => ({ name, command: [name] }));
    const results = runChecks(
      checks,
      ([program]) => {
        ran.push(program!);
        return program === "b" ? 1 : 0;
      },
      silent,
    );
    expect(ran).toEqual(["a", "b"]);
    expect(results.map(({ status }) => status)).toEqual(["passed", "failed", "not run"]);
    expect(markdownTable(results)).toContain("| c | not run | - |");
  });
});
