import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RumikApiError, type WhoAmI } from "@rumik/agent-sdk";
import type { Ctx } from "./ctx";
import { usageError } from "./errors";
import type { Runtime } from "./runtime";
import { missingFlag } from "./suggest";

export const LINK_FILE = "rumik.json";

// Never add a URL or a key: docs/features/cli.md (Decisions, rumik.json).
export type RepoLink = {
  workspace: string;
  workspaceId: string;
  team: string;
  project?: string;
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

// Never look above the git root: docs/features/cli.md (Decisions, rumik.json).
function nearestLink(rt: Runtime): string | null {
  const root = gitRoot(rt.cwd) ?? rt.cwd;
  let dir = rt.cwd;
  for (;;) {
    const path = join(dir, LINK_FILE);
    if (existsSync(path)) return path;
    if (dir === root) return null;
    dir = dirname(dir);
  }
}

export function findLink(rt: Runtime): FoundLink | null {
  const path = nearestLink(rt);
  return path === null ? null : { path, link: parseLink(path) };
}

export function linkTarget(rt: Runtime): string {
  return nearestLink(rt) ?? join(gitRoot(rt.cwd) ?? rt.cwd, LINK_FILE);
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

export async function identityOf(ctx: Ctx, options: { refresh?: boolean } = {}): Promise<WhoAmI> {
  try {
    return await ctx.client().context(options);
  } catch (error) {
    if (error instanceof RumikApiError && error.code === "FORBIDDEN") {
      return await ctx.client().whoami();
    }
    throw error;
  }
}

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

// See docs/features/cli.md (Decisions, rumik.json).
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
