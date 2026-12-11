/**
 * `bun run setup`: prepares local development on a new machine, from Infisical `dev`.
 *
 * 1. `env:pull` for every app that ships an `.env.schema` or `.env.example` and has a tag.
 * 2. `env:sync-convex`, which copies the Convex server values to your dev deployment.
 *
 * Every step runs even when an earlier one failed, and each failure prints the command that fixes
 * it (`infisical login`, `npx convex login`, `bun run --cwd packages/convex-api dev:setup`).
 * Re-run it after the fix: every step is idempotent.
 */
import { join } from "node:path";

import { pullableApps } from "./env-pull";

type Step = { label: string; command: string[] };

export function steps(repoRoot: string): Step[] {
  return [
    ...pullableApps(repoRoot).map((app) => ({
      label: `env:pull --app=${app}`,
      command: ["bun", "scripts/env-pull.ts", `--app=${app}`],
    })),
    { label: "env:sync-convex", command: ["bun", "scripts/env-sync-convex.ts"] },
  ];
}

if (import.meta.main) {
  const repoRoot = join(import.meta.dir, "..");
  const failed: string[] = [];
  for (const step of steps(repoRoot)) {
    process.stdout.write(`\n== ${step.label}\n`);
    const result = Bun.spawnSync(step.command, {
      cwd: repoRoot,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    if (result.exitCode !== 0) failed.push(step.label);
  }
  if (failed.length > 0) {
    process.stdout.write(
      `\nsetup is incomplete: ${failed.join(", ")} failed. Run the command each error names, then \`bun run setup\` again.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    "\nsetup done. Start with `bun run dev:convex` and `bun run dev:fullstack-convex`.\n",
  );
}
