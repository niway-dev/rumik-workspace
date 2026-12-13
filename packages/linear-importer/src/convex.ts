import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Runs the importer's internal Convex functions through the logged-in Convex CLI with
 * `--deployment dev`, the same way `scripts/env-sync-convex.ts` reaches a developer's own dev
 * deployment. No deploy key is read or needed, and the target can only be the dev deployment.
 */

export type ExecResult = { exitCode: number; stdout: string; stderr: string };
export type Exec = (cmd: string[], cwd: string) => Promise<ExecResult>;

export type ConvexRunner = {
  run<T>(fn: string, args: unknown): Promise<T>;
};

/** `CONVEX_DEPLOYMENT=dev:<name>` from `packages/convex-api/.env.local`, or `null`. */
export function configuredDeployment(convexDir: string): string | null {
  const path = join(convexDir, ".env.local");
  if (!existsSync(path)) return null;
  const line = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("CONVEX_DEPLOYMENT="));
  if (line === undefined) return null;
  return line
    .slice("CONVEX_DEPLOYMENT=".length)
    .split("#")[0]!
    .trim()
    .replace(/^["']|["']$/g, "");
}

/**
 * The reason the importer must not run, or `null` when the target is a personal dev deployment.
 * A deploy key would override `--deployment dev` and could point at production.
 */
export function refuseTarget(
  convexDir: string,
  env: Record<string, string | undefined>,
): string | null {
  if (env.CONVEX_DEPLOY_KEY !== undefined && env.CONVEX_DEPLOY_KEY !== "") {
    return "CONVEX_DEPLOY_KEY is set and would override --deployment dev; unset it and retry.";
  }
  const deployment = configuredDeployment(convexDir);
  if (deployment === null) {
    return `${join(convexDir, ".env.local")} names no deployment; run \`bun run dev:convex:setup\` first.`;
  }
  if (!deployment.startsWith("dev:")) {
    return `The configured deployment "${deployment}" is not a dev deployment; the importer only runs against dev.`;
  }
  return null;
}

/** The JSON a `convex run` printed: the whole output, or what follows leading log lines. */
export function parseRunOutput<T>(stdout: string): T {
  const text = stdout.trim();
  try {
    return JSON.parse(text) as T;
  } catch {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const start = lines[i]!.trimStart()[0];
      if (start === "{" || start === "[" || start === '"') {
        try {
          return JSON.parse(lines.slice(i).join("\n")) as T;
        } catch {
          // keep looking for a later start
        }
      }
    }
    throw new Error(`Could not read the Convex output as JSON: ${text.slice(0, 200)}`);
  }
}

export function createConvexRunner(options: { convexDir: string; exec: Exec }): ConvexRunner {
  return {
    async run<T>(fn: string, args: unknown): Promise<T> {
      const result = await options.exec(
        ["bunx", "convex", "run", "--deployment", "dev", fn, JSON.stringify(args)],
        options.convexDir,
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `convex run ${fn} failed (exit ${result.exitCode}):\n${result.stderr.trim()}`,
        );
      }
      return parseRunOutput<T>(result.stdout);
    },
  };
}

export const bunExec: Exec = async (cmd, cwd) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};

/**
 * Splits `items` into batches in order. A batch stays under `maxBytes` of JSON (a command line
 * argument has a size limit) and `maxItems`; one item larger than `maxBytes` goes alone.
 */
export function chunkItems<T>(items: T[], maxBytes: number, maxItems: number): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    const bytes = new TextEncoder().encode(JSON.stringify(item)).length;
    if (current.length > 0 && (size + bytes > maxBytes || current.length >= maxItems)) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += bytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}
