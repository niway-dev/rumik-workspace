/**
 * What `env:pull` and `env:sync-convex` share: the Infisical folders, the CLI calls with their
 * timeouts and retries, and the dotenv parsing. Nothing here prints a value.
 *
 * Folders say what a leak enables; tags say who reads the value. The inventory of every key, its
 * folder and its tags is in docs/features/env-config.md.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Every Infisical folder that can hold a value. Adding a folder in Infisical means adding it
 * here: a tag filter over a folder that is not listed yields nothing instead of failing.
 */
export const FOLDERS = ["/public", "/auth", "/deploy", "/signing"] as const;

const ATTEMPTS = 3;
/** A stalled network call counts as a failed attempt instead of hanging the command. */
export const CALL_TIMEOUT_MS = 30_000;
/**
 * The session check is the first call. Without a session the CLI opens a browser login flow and
 * waits forever, so it gets a short timeout and no stdin.
 */
export const SESSION_TIMEOUT_MS = 10_000;
const NAME_LINE = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/;

export type RunResult = { exitCode: number; stdout: string; stderr: string; timedOut?: boolean };
export type Runner = (
  args: string[],
  options?: { timeoutMs?: number; stdin?: string },
) => RunResult;

export const INSTALL_HELP =
  "the Infisical CLI is not installed. Install it (macOS: `brew install infisical/get-cli/infisical`, other systems: https://infisical.com/docs/cli/overview), then run `infisical login` and retry.";
export const LOGIN_HELP =
  "Infisical has no valid session (or did not answer in time). Run `infisical login`, then retry.";
// The API answers 404 "Folder with path '/x' not found" for a folder that was never created.
const FOLDER_MISSING = /404[\s\S]*folder with path/i;
const LOGIN_PATTERN = /log(?:ged)?[ -]?in|authenticat|unauthori[sz]ed|expired|token/i;

/** An Infisical project id is a UUID; the committed placeholder is not one. */
export function isWorkspaceId(value: string | null | undefined): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value ?? "");
}

/** Assignments in dotenv text. A line that starts no assignment continues the previous value. */
export function parseDotenvEntries(text: string): { name: string; raw: string }[] {
  const entries: { name: string; raw: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = NAME_LINE.exec(line);
    if (match) entries.push({ name: match[1]!, raw: line });
    else if (entries.length > 0 && line !== "") entries[entries.length - 1]!.raw += `\n${line}`;
  }
  return entries;
}

export function mergeFolders(results: { folder: string; text: string }[]) {
  const seen = new Map<string, string[]>();
  const raws: string[] = [];
  const perFolder = new Map<string, number>();
  for (const { folder, text } of results) {
    const entries = parseDotenvEntries(text);
    perFolder.set(folder, entries.length);
    for (const { name, raw } of entries) {
      const folders = seen.get(name) ?? [];
      if (folders.length === 0) raws.push(raw);
      folders.push(folder);
      seen.set(name, folders);
    }
  }
  const duplicates = [...seen]
    .filter(([, folders]) => folders.length > 1)
    .map(([name, folders]) => ({ name, folders }));
  return { names: [...seen.keys()], raws, duplicates, perFolder };
}

export function exportArgs(
  env: string,
  folder: string,
  tag: string,
  format: "dotenv" | "json",
): string[] {
  return [
    "export",
    `--env=${env}`,
    `--path=${folder}`,
    "--tags",
    tag,
    `--format=${format}`,
    "--silent",
  ];
}

/**
 * Fails fast when there is no Infisical session. Skipped when `INFISICAL_TOKEN` is set, because a
 * machine identity token needs no user login.
 */
export function checkSession(run: Runner, env: Record<string, string | undefined>): string | null {
  if (env.INFISICAL_TOKEN) return null;
  const result = run(["user", "get", "token", "--plain", "--silent"], {
    timeoutMs: SESSION_TIMEOUT_MS,
  });
  return result.exitCode === 0 && !result.timedOut ? null : LOGIN_HELP;
}

/**
 * One export call per folder (the CLI has no `--recursive`), each with retries. A folder that
 * does not exist in Infisical yet is reported, not an error.
 */
export function fetchFolders(options: {
  run: Runner;
  env: string;
  tag: string;
  format: "dotenv" | "json";
  sleep: (ms: number) => void;
}): { results: { folder: string; text: string }[]; absent: Set<string> } | { error: string } {
  const { run, env, tag, format, sleep } = options;
  const results: { folder: string; text: string }[] = [];
  const absent = new Set<string>();
  for (const folder of FOLDERS) {
    let result: RunResult | undefined;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      result = run(exportArgs(env, folder, tag, format), { timeoutMs: CALL_TIMEOUT_MS });
      if (result.exitCode === 0) break;
      if (FOLDER_MISSING.test(result.stderr)) {
        absent.add(folder);
        result = { exitCode: 0, stdout: "", stderr: "" };
        break;
      }
      if (LOGIN_PATTERN.test(result.stderr)) return { error: LOGIN_HELP };
      if (attempt < ATTEMPTS) sleep(1000 * 2 ** (attempt - 1));
    }
    if (!result || result.exitCode !== 0) {
      return {
        error: `Infisical did not answer for ${folder} (exit ${result?.exitCode}). Check \`infisical login\` and your network, then retry.`,
      };
    }
    results.push({ folder, text: result.stdout });
  }
  return { results, absent };
}

/** Runs a CLI without a terminal: no stdin unless given, a timeout, captured output. */
export function spawnRunner(command: string[], cwd: string): Runner {
  return (args, options = {}) => {
    const result = Bun.spawnSync([...command, ...args], {
      cwd,
      stdin: options.stdin === undefined ? "ignore" : Buffer.from(options.stdin),
      timeout: options.timeoutMs ?? CALL_TIMEOUT_MS,
      stdout: "pipe",
      stderr: "pipe",
    });
    return {
      exitCode: result.exitCode ?? 1,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      timedOut: result.exitedDueToTimeout === true,
    };
  };
}

export function readJson(repoRoot: string, file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(repoRoot, file), "utf8"));
  } catch {
    return {};
  }
}

export function workspaceIdOf(repoRoot: string): string | null {
  const id = readJson(repoRoot, ".infisical.json").workspaceId;
  return typeof id === "string" ? id : null;
}
