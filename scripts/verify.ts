/**
 * `bun run verify` (every check) and `bun run verify:pr` (`--no-tests`): the one definition of green
 * (docs/features/ci-and-release.md). Runs each check in order, says which one is running, stops at
 * the first failure, and ends with a table of what ran and how long it took. In GitHub Actions the
 * same table goes to the run's summary page.
 *
 * Add or change a check in `CHECKS`, never in a workflow.
 *
 * `--part=<name>` runs one of `buildParts()`: the same checks split so that CI can run them on several
 * machines at once (.github/workflows/check-everything.yml). All parts together are `verify`.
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

/**
 * The suites that take nearly all the test time, each with the number of machines it is split
 * over. Every suite outside these and `CLI_SUITES` runs in the `other` part, so a new one is covered
 * without a change here.
 */
export const BIG_SUITES = [
  { part: "desktop", suite: "desktop-tauri", machines: 2 },
  { part: "web", suite: "fullstack-fn-and-convex", machines: 2 },
  { part: "web-ui", suite: "@rumik/web-ui", machines: 1 },
  { part: "convex", suite: "@rumik/convex-api", machines: 1 },
] as const;

/** Turbo filter: `rumik-cli` and the workspace packages it is built from. */
export const CLI_SUITES = "rumik-cli...";

/** The SDK bundled in `rumik-cli` against the server's real routes; the suite it lives in is not run. */
export const CLI_CONTRACT_TEST = "tests/agentSdkContract.test.ts";

/** All that a `rumik-cli` release runs; see docs/features/ci-and-release.md, Decisions. */
export const CLI_RELEASE_PARTS = ["checks", "cli"] as const;

// Test results get their own folder, so CI can save them per part without the package builds.
const TURBO_TEST = ["bun", "run", "turbo", "run", "test", "--cache-dir=.turbo/tests"];

/** The checks of `verify`, split by the machine that runs them in CI. */
export function buildParts(): Record<string, Check[]> {
  const named = (name: string) => CHECKS.find((check) => check.name === name)!;
  const builds = named("Package builds");
  const parts: Record<string, Check[]> = { checks: selectChecks(false) };
  for (const { part, suite, machines } of BIG_SUITES) {
    for (let index = 1; index <= machines; index += 1) {
      const shard = machines > 1 ? [`--shard=${index}/${machines}`] : [];
      parts[machines > 1 ? `${part}-${index}` : part] = [
        builds,
        {
          name: machines > 1 ? `Tests of ${suite} (${index} of ${machines})` : `Tests of ${suite}`,
          command: [...TURBO_TEST, `--filter=${suite}`, "--", "--maxWorkers=100%", ...shard],
          tests: true,
        },
      ];
    }
  }
  const smallSuites = (name: string, filters: readonly string[]): Check => ({
    name,
    command: [
      ...TURBO_TEST,
      "--concurrency=2",
      ...filters.map((filter) => `--filter=${filter}`),
      "--",
      "--maxWorkers=50%",
    ],
    tests: true,
  });
  parts.cli = [
    builds,
    smallSuites("Tests of rumik-cli and its packages", [CLI_SUITES]),
    {
      name: "Contract between the SDK and the server",
      command: [...TURBO_TEST, "--filter=@rumik/convex-api", "--", CLI_CONTRACT_TEST],
      tests: true,
    },
    named("Repository script tests"),
  ];
  parts.other = [
    builds,
    smallSuites("Tests of every other suite", [
      ...BIG_SUITES.map(({ suite }) => `!${suite}`),
      `!${CLI_SUITES}`,
    ]),
  ];
  return parts;
}

export function selectChecks(withTests: boolean): Check[] {
  return CHECKS.filter((check) => withTests || !check.tests);
}

/** The checks the command line asks for, or `undefined` when it is not valid. */
export function checksFor(args: readonly string[]): Check[] | undefined {
  const [option, ...rest] = args;
  if (rest.length > 0) return undefined;
  if (option === undefined) return selectChecks(true);
  if (option === "--no-tests") return selectChecks(false);
  const part = option.startsWith("--part=") ? option.slice("--part=".length) : "";
  const parts = buildParts();
  return Object.hasOwn(parts, part) ? parts[part] : undefined;
}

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
  const checks = checksFor(process.argv.slice(2));
  if (!checks) {
    console.error(
      `Usage: bun scripts/verify.ts [--no-tests | --part=<${Object.keys(buildParts()).join("|")}>]`,
    );
    process.exit(2);
  }
  const results = runChecks(checks, ([program, ...rest]) => {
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
