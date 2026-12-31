import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RumikApiError, type WhoAmI } from "@rumik/agent-sdk";
import type { Ctx } from "./ctx";
import { usageError } from "./errors";
import type { Runtime } from "./runtime";
import { missingFlag } from "./suggest";

export const LINK_FILE = "rumik.json";

/** `rumik.json`: which workspace and team a repository belongs to. It never holds a URL or a key. */
export type RepoLink = {
  workspace: string;
  workspaceId: string;
  team: string;
  /** The default project of `issues create`. */
  project?: string;
  /** The default `--status` of `issues next`. */
  queue?: string;
};

export type FoundLink = { path: string; link: RepoLink };

function gitRoot(cwd: string): string | null {
  let dir = cwd;
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Where `rumik link` writes: the git root, else the working directory. */
export function linkTarget(rt: Runtime): string {
  return join(gitRoot(rt.cwd) ?? rt.cwd, LINK_FILE);
}

/** The nearest `rumik.json` from the working directory up to the git root, never above it. */
export function findLink(rt: Runtime): FoundLink | null {
  const root = gitRoot(rt.cwd) ?? rt.cwd;
  let dir = rt.cwd;
  for (;;) {
    const path = join(dir, LINK_FILE);
    if (existsSync(path)) return { path, link: parseLink(path) };
    if (dir === root) return null;
    dir = dirname(dir);
  }
}

function parseLink(path: string): RepoLink {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw broken(path, "it is not valid JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw broken(path, "it must hold one JSON object");
  }
  const row = raw as Record<string, unknown>;
  const text = (name: string): string | undefined => {
    const value = row[name];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || value.trim() === "") {
      throw broken(path, `"${name}" must be a non-empty string`);
    }
    return value.trim();
  };
  const required = (name: string): string => {
    const value = text(name);
    if (value === undefined) throw broken(path, `"${name}" is missing`);
    return value;
  };
  const project = text("project");
  const queue = text("queue");
  return {
    workspace: required("workspace"),
    workspaceId: required("workspaceId"),
    team: required("team"),
    ...(project === undefined ? {} : { project }),
    ...(queue === undefined ? {} : { queue }),
  };
}

function broken(path: string, why: string): RumikApiError {
  return usageError(
    `${path} is not a valid link: ${why}. Fix it, or delete it and run \`rumik link --team <KEY>\`.`,
    { field: "team", reason: "invalid_link" },
  );
}

/** Who the key is, from the cached context; a key without the `read` scope asks `whoami`. */
export async function identityOf(ctx: Ctx): Promise<WhoAmI> {
  try {
    return await ctx.client().context();
  } catch (error) {
    if (error instanceof RumikApiError && error.code === "FORBIDDEN") {
      return await ctx.client().whoami();
    }
    throw error;
  }
}

/** Refuses a key of another workspace: the link names a team that only means something in its own. */
export function assertSameWorkspace(found: FoundLink, who: WhoAmI): void {
  if (who.workspace.id === found.link.workspaceId) return;
  throw new RumikApiError({
    code: "FORBIDDEN",
    status: 0,
    reason: "link_workspace",
    message: `${found.path} links this repository to workspace "${found.link.workspace}", but the key belongs to "${who.workspace.slug}". Use a key of "${found.link.workspace}" (--profile <name>), or pass --team to name a team of "${who.workspace.slug}".`,
  });
}

export type TeamChoice = { team: string; link: RepoLink | null };

/** `--team`, else the team of `rumik.json`. See the link decisions in docs/features/cli.md. */
export async function resolveTeam(ctx: Ctx, example: string): Promise<TeamChoice> {
  const flag = ctx.opts.str("team");
  if (flag !== undefined && flag.trim() !== "") return { team: flag, link: null };
  const found = flag === undefined ? findLink(ctx.rt) : null;
  if (found === null) {
    throw await missingFlag(
      ctx,
      "team",
      `${example} (or run \`rumik link --team CORE\` once here)`,
    );
  }
  assertSameWorkspace(found, await identityOf(ctx));
  return { team: found.link.team, link: found.link };
}
