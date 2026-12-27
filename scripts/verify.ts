/**
 * `bun run verify` (every check) and `bun run verify:pr` (`--no-tests`): the one definition of green
 * (docs/features/ci-and-release.md). Runs each check in order, says which one is running, stops at
 * the first failure, and ends with a table of what ran and how long it took. In GitHub Actions the
 * same table goes to the run's summary page.
 *
 * Add or change a check in `CHECKS`, never in a workflow.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export type Check = { name: string; command: readonly string[]; tests?: true };
export type Result = { name: string; status: "passed" | "failed" | "not run"; seconds: number };

export const CHECKS: readonly Check[] = [
  { name: "Lint", command: ["bun", "run", "lint"] },
  { name: "Formatting", command: ["bun", "run", "format:check"] },
  { name: "Generated env files", command: ["bun", "run", "env:check"] },
  { name: "Design tokens", command: ["bun", "run", "tokens:check"] },
  { name: "Package builds", command: ["bun", "run", "build", "--filter=./packages/*"] },
  { name: "Types", command: ["bun", "run", "check-types"] },
  { name: "App and package tests", command: ["bun", "run", "test:packages"], tests: true },
  { name: "Repository script tests", command: ["bun", "run", "test:scripts"], tests: true },
];

/** `verify:pr` is `verify` minus the tests, so the two cannot drift apart. */
export function selectChecks(withTests: boolean): Check[] {
  return CHECKS.filter((check) => withTests || !check.tests);
}

/** Runs the checks in order; after a failure the rest are reported as "not run". */
export function runChecks(
  checks: readonly Check[],
  run: (command: readonly string[]) => number,
  log: (line: string) => void = console.log,
  now: () => number = Date.now,
): Result[] {
  let failed = false;
  return checks.map(({ name, command }, index) => {
    if (failed) return { name, status: "not run", seconds: 0 };
    log(`\n=== [${index + 1}/${checks.length}] ${name}: ${command.join(" ")}`);
    const start = now();
    failed = run(command) !== 0;
    return { name, status: failed ? "failed" : "passed", seconds: (now() - start) / 1000 };
  });
}

export function markdownTable(results: readonly Result[]): string {
  const rows = results.map(
    ({ name, status, seconds }) =>
      `| ${name} | ${status} | ${status === "not run" ? "-" : `${seconds.toFixed(1)} s`} |`,
  );
  return ["| Check | Result | Time |", "| --- | --- | --- |", ...rows].join("\n");
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== "--no-tests");
  if (unknown.length > 0) {
    console.error(`Unknown argument: ${unknown.join(" ")}. The only option is --no-tests.`);
    process.exit(2);
  }
  const results = runChecks(selectChecks(!args.includes("--no-tests")), ([program, ...rest]) => {
    const child = spawnSync(program!, rest, { stdio: "inherit" });
    if (child.error) console.error(child.error.message);
    // Ctrl-C reaches the child too: stop here instead of reporting a failed check.
    if (child.signal === "SIGINT") process.exit(130);
    return child.status ?? 1;
  });
  const table = markdownTable(results);
  console.log(`\n${table}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Checks\n\n${table}\n`);
  }
  const failure = results.find(({ status }) => status === "failed");
  if (failure) {
    console.error(
      process.env.GITHUB_ACTIONS
        ? `::error title=Check failed::${failure.name}`
        : `\nCheck failed: ${failure.name}`,
    );
    process.exit(1);
  }
}
