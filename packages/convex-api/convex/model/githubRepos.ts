import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseWriter, Scheduler } from "convex/server";
import { internal } from "../_generated/api";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { ensureDefaultRules } from "../lib/githubDefaultRules";
import { liveInstallations } from "../lib/githubInstallations";
import { rateLimit } from "../lib/rateLimits";
import type { Access, Sys } from "../lib/guard";
import { requireMemberActor, requireTeamManager } from "./access";
import type { ReadCtx } from "./shared";

type RepoWriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  scheduler: Scheduler;
  sys: Pick<Sys, "db">;
};

export type AvailableRepo = {
  repoExternalId: string;
  repoFullName: string;
  defaultBranch: string;
  isPrivate: boolean;
  syncedAt: number;
};

export type RepoLinkView = {
  id: string;
  teamId: string;
  repoExternalId: string;
  repoFullName: string;
  defaultBranch: string;
  createdAt: number;
};

/** Repository linking is a lead's or an admin's act: an admin, or a lead of at least one team. */
function requireRepoManager(access: Access): void {
  if (!access.isAdmin && access.leadTeamIds.size === 0) {
    throw appError("FORBIDDEN", "Team lead or admin role required");
  }
}

/**
 * Asks GitHub for every installation's repositories again (the cache `linkRepo` validates against).
 * Owner, admin or a team lead. The read runs in the background; the cache fills a moment later.
 */
export async function refreshInstallationRepos(
  ctx: RepoWriteCtx,
  access: Access,
  _input: unknown,
): Promise<null> {
  requireMemberActor(access);
  requireRepoManager(access);
  const installations = await liveInstallations(ctx.db, access.workspaceId);
  if (installations.length === 0)
    throw appError("NOT_FOUND", "No GitHub installation in this workspace");
  // See docs/features/github-integration.md (repository list) for the budget per installation.
  const now = Date.now();
  let scheduled = 0;
  let retryAt = Number.POSITIVE_INFINITY;
  for (const installation of installations) {
    const limit = await rateLimit(ctx.sys, {
      name: "githubRepoRefresh",
      key: installation.id,
      throws: false,
    });
    if (!limit.ok) {
      retryAt = Math.min(retryAt, limit.retryAt ?? now);
      continue;
    }
    await ctx.scheduler.runAfter(0, internal.githubActions.syncInstallationRepos, {
      installationLogicalId: installation.id,
    });
    scheduled++;
  }
  if (scheduled === 0) {
    throw appError("RATE_LIMITED", "The repository list was refreshed too often; try again later", {
      retryAfterMs: Math.max(0, retryAt - now),
    });
  }
  return null;
}

/**
 * The repositories the workspace's installations can reach, from the cache (never a live GitHub
 * call), by name. Owner, admin or a team lead: the list names private repositories.
 */
export async function listAvailableRepos(
  ctx: ReadCtx,
  access: Access,
  _input: unknown,
): Promise<AvailableRepo[]> {
  requireMemberActor(access);
  requireRepoManager(access);
  // See docs/features/github-integration.md (repository list) for why a repository can appear twice.
  const rows = new Map<string, Doc<"installationRepos">>();
  for (const installation of await liveInstallations(ctx.db, access.workspaceId)) {
    const cached = await ctx.sys.db
      .query("installationRepos")
      .withIndex("by_ws_installation", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("installationLogicalId", installation.id),
      )
      .collect();
    for (const row of cached) {
      const known = rows.get(row.repoExternalId);
      if (known === undefined || known.syncedAt < row.syncedAt) rows.set(row.repoExternalId, row);
    }
  }
  return [...rows.values()]
    .map((row) => ({
      repoExternalId: row.repoExternalId,
      repoFullName: row.repoFullName,
      defaultBranch: row.defaultBranch,
      isPrivate: row.isPrivate,
      syncedAt: row.syncedAt,
    }))
    .sort((a, b) => a.repoFullName.localeCompare(b.repoFullName));
}

/**
 * Links a repository to a team, which limits the team's rules to the repositories it linked (with
 * none, every connected repository counts). Admin or the team's lead. The repository must be in
 * the cache of one of the workspace's own installations (so a repo id typed by hand cannot name someone else's), and
 * one team links a repository once; one repository may serve several teams.
 */
export async function linkRepo(
  ctx: RepoWriteCtx,
  access: Access,
  input: { teamId?: string; repoExternalId?: string },
): Promise<{ repoLinkId: string }> {
  requireMemberActor(access);
  if (typeof input?.teamId !== "string" || typeof input.repoExternalId !== "string") {
    throw appError("VALIDATION", "teamId and repoExternalId are required");
  }
  const team = await ctx.db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", input.teamId!))
    .first();
  if (team === null || team.workspaceId !== access.workspaceId || team.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "Team not found");
  }
  requireTeamManager(access, team.id);
  const live = new Set(
    (await liveInstallations(ctx.db, access.workspaceId)).map((installation) => installation.id),
  );
  if (live.size === 0) throw appError("NOT_FOUND", "No GitHub installation in this workspace");
  const cached = (
    await ctx.sys.db
      .query("installationRepos")
      .withIndex("by_ws_repo", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("repoExternalId", input.repoExternalId!),
      )
      .collect()
  )
    .filter((row) => live.has(row.installationLogicalId))
    .sort((a, b) => b.syncedAt - a.syncedAt)[0];
  if (cached === undefined) {
    throw appError("VALIDATION", "This repository is not available to a connected GitHub account", {
      field: "repoExternalId",
    });
  }
  const existing = await ctx.db
    .query("repoLinks")
    .withIndex("by_ws_repo", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("repoExternalId", cached.repoExternalId),
    )
    .collect();
  if (existing.some((link) => link.teamId === team.id && link.archivedAt === undefined)) {
    throw appError("CONFLICT", "This repository is already linked to the team.", {
      field: "githubRepo",
    });
  }
  const now = Date.now();
  const id = newLogicalId();
  await ctx.db.insert("repoLinks", {
    id,
    workspaceId: access.workspaceId,
    teamId: team.id,
    installationLogicalId: cached.installationLogicalId,
    provider: "github",
    repoExternalId: cached.repoExternalId,
    repoFullName: cached.repoFullName,
    defaultBranch: cached.defaultBranch,
    createdBy: access.actor,
    createdAt: now,
    updatedAt: now,
  });
  await ensureDefaultRules(ctx.db, {
    workspaceId: access.workspaceId,
    teamId: team.id,
    actor: access.actor,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.repo_linked",
    ...auditActorOf(access),
    target: { kind: "repo_link", id },
    outcome: "success",
    metadata: {
      teamId: team.id,
      repoLinkId: id,
      repoExternalId: cached.repoExternalId,
    },
  });
  return { repoLinkId: id };
}

/**
 * Admin or the team's lead: archives a repository link. Once the last one is gone, every connected
 * repository counts again.
 */
export async function unlinkRepo(
  ctx: RepoWriteCtx,
  access: Access,
  input: { repoLinkId?: string },
): Promise<null> {
  requireMemberActor(access);
  if (typeof input?.repoLinkId !== "string") {
    throw appError("VALIDATION", "repoLinkId is required");
  }
  const link = await ctx.db
    .query("repoLinks")
    .withIndex("by_logical_id", (q) => q.eq("id", input.repoLinkId!))
    .first();
  if (link === null || link.workspaceId !== access.workspaceId || link.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "Repository link not found");
  }
  requireTeamManager(access, link.teamId);
  await ctx.db.patch(link._id, { archivedAt: Date.now(), updatedAt: Date.now() });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.repo_unlinked",
    ...auditActorOf(access),
    target: { kind: "repo_link", id: link.id },
    outcome: "success",
    metadata: {
      teamId: link.teamId,
      repoLinkId: link.id,
      repoExternalId: link.repoExternalId,
    },
  });
  return null;
}

/** The team's active repository links, for the team's readers (the row policy hides other teams'). */
export async function listRepoLinks(
  ctx: ReadCtx,
  access: Access,
  input: { teamId?: string },
): Promise<RepoLinkView[]> {
  requireMemberActor(access);
  if (typeof input?.teamId !== "string") throw appError("VALIDATION", "teamId is required");
  const rows = await ctx.db
    .query("repoLinks")
    .withIndex("by_ws_team", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", input.teamId!),
    )
    .collect();
  return rows
    .filter((row) => row.archivedAt === undefined)
    .map((row) => ({
      id: row.id,
      teamId: row.teamId,
      repoExternalId: row.repoExternalId,
      repoFullName: row.repoFullName,
      defaultBranch: row.defaultBranch,
      createdAt: row.createdAt,
    }))
    .sort((a, b) => a.repoFullName.localeCompare(b.repoFullName));
}
