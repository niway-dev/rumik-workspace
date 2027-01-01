import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./config";
import { writePrivateFile } from "./private";
import type { Runtime } from "./runtime";

export const REGISTRY_URL = "https://registry.npmjs.org/rumik-cli/latest";
export const CHECK_TTL_MS = 24 * 60 * 60 * 1000;
export const FAILURE_BACKOFF_MS = 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 1500;
export const EXIT_WAIT_MS = 300;
const MAX_BODY_BYTES = 256 * 1024;

export const UPGRADE_COMMAND = "bun add -g rumik-cli@latest (or npm i -g rumik-cli@latest)";

export type UpdateCache = {
  checkedAt: number | null;
  failedAt: number | null;
  latest: string | null;
};

const EMPTY: UpdateCache = { checkedAt: null, failedAt: null, latest: null };

type Version = { core: [number, number, number]; pre: string | null };

export function parseVersion(value: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    value.trim(),
  );
  if (match === null) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ?? null,
  };
}

/** True when `current` is an older release than `latest`; false when either is not a version. */
export function isOlder(current: string, latest: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(latest);
  if (a === null || b === null) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return (a.core[i] ?? 0) < (b.core[i] ?? 0);
  }
  if (a.pre === null) return false;
  if (b.pre === null) return true;
  return comparePre(a.pre, b.pre) < 0;
}

function comparePre(a: string, b: string): number {
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx !== null && ny !== null) return nx - ny;
    if (nx !== null) return -1;
    if (ny !== null) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function isEnvDisabled(value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  return v !== undefined && v !== "" && v !== "0" && v !== "false";
}

/** `RUMIK_NO_UPDATE_CHECK` or `DO_NOT_TRACK`: no registry request at all, not even from `doctor`. */
export function updateCheckDisabled(rt: Runtime): boolean {
  return isEnvDisabled(rt.env.RUMIK_NO_UPDATE_CHECK) || isEnvDisabled(rt.env.DO_NOT_TRACK);
}

export function updateCachePath(rt: Runtime): string {
  return join(configDir(rt), "update-check.json");
}

const stamp = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function readUpdateCache(rt: Runtime): UpdateCache | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(updateCachePath(rt), "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { checkedAt, failedAt, latest } = raw as Record<string, unknown>;
    return {
      checkedAt: stamp(checkedAt),
      failedAt: stamp(failedAt),
      latest: typeof latest === "string" && parseVersion(latest) !== null ? latest : null,
    };
  } catch {
    return null;
  }
}

export function writeUpdateCache(rt: Runtime, cache: UpdateCache): void {
  try {
    mkdirSync(configDir(rt), { recursive: true, mode: 0o700 });
    writePrivateFile(updateCachePath(rt), `${JSON.stringify(cache)}\n`);
  } catch {
    return;
  }
}

function within(at: number | null, window: number, now: number): boolean {
  return at !== null && now >= at && now - at < window;
}

/** The version npm's `latest` tag names, or `null` on any failure. Never rejects. */
export async function fetchLatestVersion(rt: Runtime, signal: AbortSignal): Promise<string | null> {
  try {
    const res = await (rt.registryFetch ?? fetch)(REGISTRY_URL, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) return null;
    const version = (JSON.parse(text) as { version?: unknown } | null)?.version;
    return typeof version === "string" && parseVersion(version) !== null ? version : null;
  } catch {
    return null;
  }
}

/** Asks the registry once, with the timeout, and records the answer or the failure in the cache. */
async function refresh(
  rt: Runtime,
  previous: UpdateCache | null,
  controller: AbortController,
): Promise<string | null> {
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  (timer as { unref?: () => void }).unref?.();
  try {
    const latest = await fetchLatestVersion(rt, controller.signal);
    const base = previous ?? EMPTY;
    writeUpdateCache(
      rt,
      latest === null
        ? { ...base, failedAt: rt.now() }
        : { checkedAt: rt.now(), failedAt: null, latest },
    );
    return latest;
  } finally {
    clearTimeout(timer);
  }
}

function suppressedBy(argv: string[]): boolean {
  const end = argv.indexOf("--");
  const args = end === -1 ? argv : argv.slice(0, end);
  const first = args[0];
  return (
    first === undefined ||
    first === "help" ||
    first === "doctor" ||
    args.some((arg) => arg === "--json" || arg === "--help" || arg === "-h")
  );
}

/** Whether this run may ask the registry and print the notice. See docs/features/cli.md, Decisions. */
export function shouldCheckForUpdate(argv: string[], rt: Runtime): boolean {
  if (rt.installed !== true || parseVersion(rt.version) === null) return false;
  if (updateCheckDisabled(rt)) return false;
  if ((rt.env.CI ?? "") !== "" || (rt.env.GITHUB_ACTIONS ?? "") !== "") return false;
  if (rt.stderr.isTTY !== true) return false;
  return !suppressedBy(argv);
}

export function updateNotice(current: string, latest: string): string {
  return `A newer rumik is available: ${current} -> ${latest}. Update with: ${UPGRADE_COMMAND}\n`;
}

export type UpdateCheck = { finish(): Promise<void> };

/**
 * Starts the passive check next to the command: at most one request a day, a failure backs off
 * for an hour, and `finish` waits at most `EXIT_WAIT_MS` after the command before it prints.
 * Never throws; `null` when this run stays silent.
 */
export function startUpdateCheck(argv: string[], rt: Runtime): UpdateCheck | null {
  try {
    if (!shouldCheckForUpdate(argv, rt)) return null;
    const cache = readUpdateCache(rt);
    const now = rt.now();
    const print = (latest: string | null) => {
      if (latest !== null && isOlder(rt.version, latest)) {
        rt.stderr.write(updateNotice(rt.version, latest));
      }
    };
    if (
      cache !== null &&
      (within(cache.checkedAt, CHECK_TTL_MS, now) ||
        within(cache.failedAt, FAILURE_BACKOFF_MS, now))
    ) {
      return {
        async finish() {
          try {
            print(cache.latest);
          } catch {
            return;
          }
        },
      };
    }
    const controller = new AbortController();
    const pending = refresh(rt, cache, controller).catch(() => null);
    return {
      async finish() {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const late = new Promise<"late">((resolve) => {
            timer = setTimeout(() => resolve("late"), EXIT_WAIT_MS);
          });
          const answer = await Promise.race([pending, late]);
          if (answer === "late") {
            controller.abort();
            print(cache?.latest ?? null);
          } else {
            print(answer ?? cache?.latest ?? null);
          }
        } catch {
          return;
        } finally {
          clearTimeout(timer);
        }
      },
    };
  } catch {
    return null;
  }
}

export type VersionCheck = { status: "ok" | "warn" | "skipped"; detail: string };

/** The `version` row of `rumik doctor`: a live request, which also refreshes the cache. */
export async function doctorVersionCheck(rt: Runtime): Promise<VersionCheck> {
  if (parseVersion(rt.version) === null) {
    return { status: "skipped", detail: `rumik ${rt.version} is not a released version` };
  }
  if (updateCheckDisabled(rt)) {
    return {
      status: "skipped",
      detail: `rumik ${rt.version}; RUMIK_NO_UPDATE_CHECK or DO_NOT_TRACK is set`,
    };
  }
  const latest = await refresh(rt, readUpdateCache(rt), new AbortController()).catch(() => null);
  if (latest === null) {
    return {
      status: "skipped",
      detail: `rumik ${rt.version}; could not reach the npm registry`,
    };
  }
  return isOlder(rt.version, latest)
    ? {
        status: "warn",
        detail: `rumik ${rt.version} is installed; ${latest} is the latest. Update with: ${UPGRADE_COMMAND}`,
      }
    : { status: "ok", detail: `rumik ${rt.version} (latest on npm: ${latest})` };
}
