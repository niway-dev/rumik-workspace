/**
 * `bun run env:sync-convex`: copies the values tagged `rumik-api` in Infisical `dev` into the
 * environment of your Convex dev deployment, with `convex env set` run from `packages/convex-api`.
 *
 * It uses the logged-in Convex CLI and always passes `--deployment dev`, so it can only reach your
 * personal dev deployment; it refuses to run when `CONVEX_DEPLOY_KEY` is set, because a deploy key
 * would override that target. Each value goes through stdin, never through a command line, and
 * the script prints key names only. Running it twice changes nothing: a key whose value already
 * matches is reported unchanged and not set again.
 *
 * Inventory of keys, folders and tags: docs/features/env-config.md.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  INSTALL_HELP,
  checkSession,
  fetchFolders,
  isWorkspaceId,
  spawnRunner,
  workspaceIdOf,
  type Runner,
} from "./infisical";

export const CONVEX_TAG = "rumik-api";
export const CONVEX_PACKAGE = "packages/convex-api";
const SETUP_HELP = `run \`bun run --cwd ${CONVEX_PACKAGE} dev:setup\` to create your dev deployment, then retry.`;
const LOGIN_HELP = "run `npx convex login`, then retry.";

export type SyncOptions = {
  infisical: Runner;
  convex: Runner;
  /** Absolute path of `packages/convex-api`. */
  convexDir: string;
  workspaceId: string | null;
  processEnv: Record<string, string | undefined>;
  log: (line: string) => void;
  sleep: (ms: number) => void;
  hasCli: () => boolean;
};

/** `{ key, value }` pairs from the JSON export of every folder; a key in two folders is an error. */
export function mergeJson(
  results: { folder: string; text: string }[],
): { values: Map<string, string> } | { error: string } {
  const values = new Map<string, string>();
  const origin = new Map<string, string>();
  for (const { folder, text } of results) {
    let items: unknown;
    try {
      items = JSON.parse(text.trim() === "" ? "[]" : text);
    } catch {
      return { error: `Infisical returned output that is not JSON for ${folder}.` };
    }
    if (!Array.isArray(items)) return { error: `Infisical returned no list for ${folder}.` };
    for (const item of items as { key?: unknown; value?: unknown }[]) {
      if (typeof item.key !== "string" || typeof item.value !== "string") continue;
      if (origin.has(item.key)) {
        return {
          error: `duplicate key ${item.key} in ${origin.get(item.key)}, ${folder}. A key may live in one folder only.`,
        };
      }
      origin.set(item.key, folder);
      values.set(item.key, item.value);
    }
  }
  return { values };
}

/** The deployment `convex dev` configured, from `packages/convex-api/.env.local`. */
export function configuredDeployment(convexDir: string): string | null {
  const path = join(convexDir, ".env.local");
  if (!existsSync(path)) return null;
  const line = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("CONVEX_DEPLOYMENT="));
  if (!line) return null;
  return line
    .slice("CONVEX_DEPLOYMENT=".length)
    .replace(/\s+#.*$/, "")
    .replace(/^['"]|['"]$/g, "");
}

const DEV = ["--deployment", "dev"];

/** Returns the process exit code. */
export function sync(options: SyncOptions): number {
  const { infisical, convex, log, processEnv } = options;
  const fail = (message: string) => {
    log(`error: ${message}`);
    return 1;
  };

  if (processEnv.CONVEX_DEPLOY_KEY) {
    return fail(
      "CONVEX_DEPLOY_KEY is set in this shell. It would pick the target deployment instead of your dev one; unset it and retry.",
    );
  }
  const deployment = configuredDeployment(options.convexDir);
  if (deployment === null)
    return fail(`${CONVEX_PACKAGE} has no Convex dev deployment yet: ${SETUP_HELP}`);
  if (!deployment.startsWith("dev:")) {
    return fail(
      `${CONVEX_PACKAGE}/.env.local points at ${deployment}, not a dev deployment. Only dev is synced; ${SETUP_HELP}`,
    );
  }
  if (!isWorkspaceId(options.workspaceId)) {
    return fail(
      "`.infisical.json` has no real `workspaceId` yet. Put the Infisical project id there.",
    );
  }
  if (!options.hasCli()) return fail(INSTALL_HELP);
  const session = checkSession(infisical, processEnv);
  if (session !== null) return fail(session);

  const probe = convex(["env", "list", "--names-only", ...DEV]);
  if (probe.exitCode !== 0 || probe.timedOut) {
    return fail(`the Convex CLI could not read ${deployment}: ${LOGIN_HELP}`);
  }

  const fetched = fetchFolders({
    run: infisical,
    env: "dev",
    tag: CONVEX_TAG,
    format: "json",
    sleep: options.sleep,
  });
  if ("error" in fetched) return fail(fetched.error);
  const merged = mergeJson(fetched.results);
  if ("error" in merged) return fail(merged.error);
  if (merged.values.size === 0) {
    return fail(`no secrets matched tag ${CONVEX_TAG} in Infisical dev. Tag them in Infisical.`);
  }

  log(`Convex dev deployment ${deployment.slice("dev:".length)}:`);
  for (const [name, value] of merged.values) {
    const current = convex(["env", "get", name, ...DEV]);
    if (current.exitCode === 0 && current.stdout.replace(/\r?\n$/, "") === value) {
      log(`  ${name.padEnd(24)} unchanged`);
      continue;
    }
    const set = convex(["env", "set", name, ...DEV], { stdin: value });
    if (set.exitCode !== 0) {
      return fail(
        `convex env set ${name} failed (exit ${set.exitCode}). Check \`npx convex login\` and retry.`,
      );
    }
    log(`  ${name.padEnd(24)} set`);
  }
  return 0;
}

if (import.meta.main) {
  if (process.argv.length > 2) {
    process.stderr.write(
      "error: env:sync-convex takes no arguments; it only syncs your dev deployment.\n",
    );
    process.exit(1);
  }
  const repoRoot = join(import.meta.dir, "..");
  const convexDir = join(repoRoot, CONVEX_PACKAGE);
  process.exit(
    sync({
      infisical: spawnRunner(["infisical"], repoRoot),
      convex: spawnRunner(["bunx", "convex"], convexDir),
      convexDir,
      workspaceId: workspaceIdOf(repoRoot),
      processEnv: process.env,
      log: (line) => process.stdout.write(`${line}\n`),
      sleep: (ms) => Bun.sleepSync(ms),
      hasCli: () => Bun.which("infisical") !== null,
    }),
  );
}
