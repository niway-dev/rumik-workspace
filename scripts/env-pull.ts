/**
 * `bun run env:pull [--app=apps/<name>]`: generates `<app>/.env` from the Infisical `dev`
 * environment.
 *
 * Only the secrets carrying the app's tag (`APP_TAGS`) are requested, one Infisical CLI export call
 * per folder. The result is merged, checked against the keys the app declares in its `.env.schema`
 * (or `.env.example`), and written atomically with mode 600: a failure leaves the previous file
 * untouched. A tool such as the Convex CLI may own `<app>/.env.local`; this script never writes it,
 * and only reads its key names to warn when it hides a pulled key. Production values are never
 * written to a laptop file.
 *
 * It prints key names and counts, never a value. Inventory of keys, folders and tags:
 * docs/features/env-config.md.
 */
import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import {
  FOLDERS,
  INSTALL_HELP,
  checkSession,
  fetchFolders,
  isWorkspaceId,
  mergeFolders,
  parseDotenvEntries,
  spawnRunner,
  workspaceIdOf,
  type Runner,
} from "./infisical";

export { FOLDERS, isWorkspaceId, mergeFolders, parseDotenvEntries };
export type { RunResult, Runner } from "./infisical";

/**
 * The Infisical tag each app reads, by its folder. Tags use the app's short name, not the folder
 * name. An app that ships an `.env.schema` or `.env.example` must be listed here.
 */
export const APP_TAGS: Readonly<Record<string, string>> = {
  "apps/fullstack-fn-and-convex": "rumik-web",
  "apps/desktop-tauri": "rumik-desktop",
};

const CONTRACT_FILES = [".env.schema", ".env.example"] as const;

export type PullOptions = {
  run: Runner;
  /** Absolute path of the app that receives `.env`. */
  appDir: string;
  /** The same app relative to the repository root, for messages. */
  appLabel: string;
  /** Infisical tag that marks the secrets this app consumes. */
  tag: string;
  /** `workspaceId` from `.infisical.json`, or null when the file is missing. */
  workspaceId: string | null;
  required: readonly string[];
  env: string;
  processEnv: Record<string, string | undefined>;
  log: (line: string) => void;
  sleep: (ms: number) => void;
  hasCli: () => boolean;
};

export function parseArgs(
  argv: string[],
): { env: string; app: string | undefined } | { error: string } {
  let env = "dev";
  let app: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--env=")) env = arg.slice("--env=".length);
    else if (arg === "--env") env = argv[(i += 1)] ?? "";
    else if (arg.startsWith("--app=")) app = arg.slice("--app=".length);
    else if (arg === "--app") app = argv[(i += 1)] ?? "";
    else {
      return {
        error: `unknown argument ${arg}. Usage: bun run env:pull [--app=apps/<name>] [--env=dev]`,
      };
    }
  }
  if (env === "dev") return { env, app };
  if (env === "prod") {
    return {
      error:
        "refusing --env=prod: production values are never written to a laptop file. Production values reach the runtime through the GitHub `production` environment.",
    };
  }
  return { error: `unknown environment "${env}". Only dev can be pulled.` };
}

/** The contract file of an app (`.env.schema` first), or null when it has none yet. */
export function contractFile(appDir: string): string | null {
  const file = CONTRACT_FILES.find((name) => existsSync(join(appDir, name)));
  return file ? join(appDir, file) : null;
}

/** Apps in `APP_TAGS` that ship a contract file today, sorted. */
export function pullableApps(repoRoot: string): string[] {
  return Object.keys(APP_TAGS)
    .filter((label) => contractFile(join(repoRoot, label)) !== null)
    .sort();
}

/**
 * The app that receives `.env`: the given `apps/<name>` folder, or the only pullable app. With
 * several candidates the caller must say which one. An app listed in `APP_TAGS` without a contract
 * file yet (the desktop app before its `.env.example` lands) is not a candidate.
 */
export function resolveApp(
  repoRoot: string,
  app: string | undefined,
): { label: string; dir: string; tag: string } | { error: string } {
  const apps = pullableApps(repoRoot);
  const candidates = apps.join(", ") || "none";
  const found = (label: string) => ({ label, dir: join(repoRoot, label), tag: APP_TAGS[label]! });
  if (app === undefined) {
    if (apps.length === 1) return found(apps[0]!);
    return { error: `pass --app=apps/<name>. Apps that can be pulled: ${candidates}.` };
  }
  const label = app.replace(/^\.\//, "").replace(/\/+$/, "");
  if (apps.includes(label)) return found(label);
  if (APP_TAGS[label] === undefined && contractFile(join(repoRoot, label)) !== null) {
    return {
      error: `${label} has an env contract but no Infisical tag. Add it to APP_TAGS in scripts/env-pull.ts.`,
    };
  }
  return {
    error: `${app} is not an app with an .env.schema or .env.example. Apps that can be pulled: ${candidates}.`,
  };
}

/**
 * The keys a contract file declares as required. In an `.env.schema` an item is required unless
 * the comment block above it says `@optional` or `@required=false`, or the header sets
 * `@defaultRequired=false` and the item does not say `@required`. Every key of an `.env.example`
 * is required.
 */
export function requiredKeys(text: string, kind: "schema" | "example"): string[] {
  const lines = text.split(/\r?\n/);
  if (kind === "example") return parseDotenvEntries(text).map((entry) => entry.name);
  const headerEnd = lines.findIndex((line) => /^#\s*---\s*$/.test(line));
  const header = headerEnd === -1 ? "" : lines.slice(0, headerEnd).join("\n");
  const byDefault = !/@defaultRequired=false\b/.test(header);
  const keys: string[] = [];
  let block: string[] = [];
  for (const line of lines.slice(headerEnd + 1)) {
    if (line.startsWith("#")) {
      block.push(line);
      continue;
    }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line);
    if (match) {
      const comments = block.join("\n");
      const optional = /@optional\b|@required=false\b/.test(comments);
      const required = /@required(?:=true)?\b(?!=)/.test(comments);
      if (required || (byDefault && !optional)) keys.push(match[1]!);
    }
    block = [];
  }
  return keys;
}

export function requiredKeysOf(appDir: string): string[] {
  const file = contractFile(appDir);
  if (file === null) return [];
  return requiredKeys(
    readFileSync(file, "utf8"),
    file.endsWith(".env.schema") ? "schema" : "example",
  );
}

/** Writes through a unique owner-only temp file in the destination directory, then renames. */
function writeAtomically(path: string, content: string) {
  const temp = `${path}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (error) {
    if (existsSync(temp)) unlinkSync(temp);
    throw error;
  }
}

/** Returns the process exit code. */
export function pull(options: PullOptions): number {
  const { run, appDir, appLabel, tag, env, log, sleep } = options;
  const fail = (...lines: string[]) => {
    lines.forEach((line, index) => log(`${index === 0 ? "error: " : "       "}${line}`));
    log(`       ${appLabel}/.env was left untouched.`);
    return 1;
  };

  if (env !== "dev") return fail(`only the dev environment can be pulled (got "${env}").`);
  if (!isWorkspaceId(options.workspaceId)) {
    return fail(
      "`.infisical.json` has no real `workspaceId` yet. Put the Infisical project id there (Project Settings), then retry.",
    );
  }
  if (!options.hasCli()) return fail(INSTALL_HELP);
  const session = checkSession(run, options.processEnv);
  if (session !== null) return fail(session);

  const fetched = fetchFolders({ run, env, tag, format: "dotenv", sleep });
  if ("error" in fetched) return fail(fetched.error);

  const merged = mergeFolders(fetched.results);
  for (const folder of FOLDERS) {
    const count = merged.perFolder.get(folder) ?? 0;
    const state = fetched.absent.has(folder)
      ? "folder not found in Infisical"
      : count > 0
        ? `${count} variables`
        : "no secrets matched";
    log(`  ${folder.padEnd(12)} ${state}`);
  }
  const missing = options.required.filter((name) => !merged.names.includes(name));
  if (missing.length > 0) {
    return fail(
      ...missing.map((name) => `missing ${name} under tag ${tag} in Infisical ${env}.`),
      "Add it in its folder with that tag (inventory: docs/features/env-config.md), then retry.",
    );
  }
  if (merged.names.length === 0) {
    return fail(
      `no secrets matched tag ${tag} in ${env}. An untagged secret is absent rather than an error: tag it in Infisical.`,
    );
  }
  if (merged.duplicates.length > 0) {
    for (const { name, folders } of merged.duplicates) {
      log(`duplicate key ${name} in ${folders.join(", ")}`);
    }
    return fail("a key may live in one folder only. Remove the extra copies in Infisical.");
  }

  writeAtomically(join(appDir, ".env"), `${merged.raws.join("\n")}\n`);

  const localPath = join(appDir, ".env.local");
  const shadowed = existsSync(localPath)
    ? parseDotenvEntries(readFileSync(localPath, "utf8"))
        .map((entry) => entry.name)
        .filter((name) => merged.names.includes(name))
    : [];

  log("");
  log(`Wrote ${appLabel}/.env (mode 600), ${merged.names.length} variables from Infisical ${env}:`);
  for (const name of merged.names) log(`  ${name}`);
  if (shadowed.length > 0) {
    log(
      `warning: ${appLabel}/.env.local also sets ${shadowed.join(", ")}; .env.local wins over the pulled value. Remove the extra line unless it is intended.`,
    );
  }
  return 0;
}

if (import.meta.main) {
  const parsed = parseArgs(process.argv.slice(2));
  if ("error" in parsed) {
    process.stderr.write(`error: ${parsed.error}\n`);
    process.exit(1);
  }
  const repoRoot = join(import.meta.dir, "..");
  const app = resolveApp(repoRoot, parsed.app);
  if ("error" in app) {
    process.stderr.write(`error: ${app.error}\n`);
    process.exit(1);
  }
  process.exit(
    pull({
      run: spawnRunner(["infisical"], repoRoot),
      appDir: app.dir,
      appLabel: app.label,
      tag: app.tag,
      workspaceId: workspaceIdOf(repoRoot),
      required: requiredKeysOf(app.dir),
      env: parsed.env,
      processEnv: process.env,
      log: (line) => process.stdout.write(`${line}\n`),
      sleep: (ms) => Bun.sleepSync(ms),
      hasCli: () => Bun.which("infisical") !== null,
    }),
  );
}
