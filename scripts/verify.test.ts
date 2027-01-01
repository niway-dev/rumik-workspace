import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BIG_SUITES,
  buildParts,
  CHECKS,
  checksFor,
  CLI_CONTRACT_TEST,
  CLI_RELEASE_PARTS,
  CLI_SUITES,
  markdownTable,
  runChecks,
  selectChecks,
} from "./verify";

const ROOT = join(import.meta.dir, "..");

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

describe("verify in parts", () => {
  const parts = buildParts();
  const commandsOf = (part: string) => parts[part]!.map(({ command }) => command.join(" "));

  test("every check that is not a test is in `checks`, and the script tests are in `cli`", () => {
    expect(parts.checks).toEqual(selectChecks(false));
    expect(commandsOf("cli")).toContain("bun run test:scripts");
  });

  test("a big suite runs whole across its machines, and `other` leaves out only those and the CLI's", () => {
    for (const { part, suite, machines } of BIG_SUITES) {
      const names = Object.keys(parts).filter((name) => name.replace(/-\d+$/, "") === part);
      expect(names).toHaveLength(machines);
      names.forEach((name, index) => {
        const command = commandsOf(name).at(-1)!;
        expect(command).toContain(` --filter=${suite} `);
        if (machines > 1) expect(command).toEndWith(` --shard=${index + 1}/${machines}`);
        else expect(command).not.toContain("--shard");
      });
    }
    const excluded = commandsOf("other").flatMap((line) => line.match(/(?<=--filter=!)\S+/g) ?? []);
    expect(excluded).toEqual([...BIG_SUITES.map(({ suite }) => suite), CLI_SUITES]);
    expect(commandsOf("cli").join("\n")).toContain(` --filter=${CLI_SUITES} `);
  });

  test("a CLI release checks the SDK against the server's routes", () => {
    expect(commandsOf("cli").some((line) => line.endsWith(` -- ${CLI_CONTRACT_TEST}`))).toBe(true);
    expect(existsSync(join(ROOT, "packages/convex-api", CLI_CONTRACT_TEST))).toBe(true);
  });

  test("the workflow runs exactly these parts, and only the CLI's for a CLI release", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/check-everything.yml"), "utf8");
    const [, cliOnly, all] =
      workflow.match(
        /^ +part: \$\{\{ fromJSON\(inputs\.cli-only && '(\[.+?\])' \|\| '(\[.+?\])'\) \}\}$/m,
      ) ?? [];
    expect(JSON.parse(all!)).toEqual(Object.keys(parts));
    expect(JSON.parse(cliOnly!)).toEqual([...CLI_RELEASE_PARTS]);
  });

  test("an unknown option or part is refused, never read as the full run", () => {
    expect(checksFor([])).toEqual([...CHECKS]);
    expect(checksFor(["--part=other"])).toEqual(parts.other!);
    for (const args of [["--part=nope"], ["--part="], ["--part=toString"], ["--part"], ["-x"]]) {
      expect(checksFor(args)).toBeUndefined();
    }
    expect(checksFor(["--no-tests", "--part=web-ui"])).toBeUndefined();
  });
});
