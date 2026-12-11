import { parseScopeKey, scopeKey, ScopeKeyError, type ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access, Sys } from "../lib/guard";
import { canWrite } from "../lib/policy";
import { toLogicalRow } from "../lib/rootKinds";
import { completionFor } from "./issues";

/**
 * The scopes a client keeps a replica of: `ws`, the caller's own `user:<memberId>` and `team:<id>`
 * for each team they belong to. An admin reads every team but only the ones they belong to are
 * warm; the rest keep using the live queries.
 */
export function warmScopes(access: Access): string[] {
  return [
    scopeKey.ws(),
    scopeKey.user(access.member.id),
    ...[...access.teamIds].sort().map((id) => scopeKey.team(id)),
  ];
}

type MoveCtx = { db: GenericDatabaseWriter<DataModel>; sys: Sys };

function parseOrNull(value: string) {
  try {
    return parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) return null;
    throw error;
  }
}

/**
 * Moves an issue root to another team scope in one mutation and writes its two operations: `exit`
 * in the old scope (so readers of the old scope drop the row) and `enter` in the new scope (the full
 * row). Only `issue` roots move today. The caller must write both scopes. The row keeps its logical
 * id and `sortKey`; its status maps to the destination team's status of the same category, and a
 * field that points outside the destination (assignee, labels, project, parent) is cleared.
 */
export async function changeRootScope(
  ctx: MoveCtx,
  access: Access,
  input: { rootKind: "issue"; rootId: string; toScopeKey: string },
): Promise<{ fromScopeKey: string; rev: number }> {
  if ((input.rootKind as string) !== "issue") {
    throw appError("VALIDATION", "Only an issue can change scope", { field: "rootKind" });
  }
  const issue = await ctx.db
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", input.rootId))
    .first();
  if (issue === null || issue.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Issue not found");
  }
  const fromScope = issue.scopeKey;

  const target = parseOrNull(input.toScopeKey);
  if (target === null || target.kind !== "team") {
    if (!canWrite(access, fromScope)) throw appError("FORBIDDEN", "No write access to this team");
    throw appError("VALIDATION", "toScopeKey must be a team scope", { field: "toScopeKey" });
  }
  const toTeam = await ctx.db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", target.teamId))
    .first();
  if (toTeam === null || toTeam.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Team not found");
  }
  if (!canWrite(access, fromScope) || !canWrite(access, input.toScopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  if (fromScope === input.toScopeKey) {
    throw appError("VALIDATION", "The issue is already in this team", { field: "toScopeKey" });
  }
  if (issue.archivedAt !== undefined) throw appError("CONFLICT", "The issue is archived");

  const now = Date.now();
  const rev = issue.rev + 1;
  const toScope = input.toScopeKey as ScopeKey;
  // `set` is what the row gets (`undefined` clears a field); `cleared` lists the fields that go.
  const set: Record<string, unknown> = {
    scopeKey: toScope,
    teamId: toTeam.id,
    rev,
    updatedAt: now,
  };
  const cleared: string[] = [];
  const clear = (field: string) => {
    set[field] = undefined;
    cleared.push(field);
  };

  // Status: the destination's lowest-position status of the old category, else its default.
  const oldStatus = await ctx.db
    .query("statuses")
    .withIndex("by_logical_id", (q) => q.eq("id", issue.statusId))
    .first();
  const destStatuses = await ctx.db
    .query("statuses")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", toTeam.id))
    .collect();
  let status: Doc<"statuses"> | undefined =
    oldStatus === null ? undefined : destStatuses.find((s) => s.category === oldStatus.category);
  if (status === undefined) {
    status =
      destStatuses.find((s) => s.id === toTeam.defaultStatusId) ?? destStatuses[0] ?? undefined;
  }
  if (status === undefined) {
    throw appError("VALIDATION", "The destination team has no statuses", { field: "toScopeKey" });
  }
  set.statusId = status.id;
  if (oldStatus === null || status.category !== oldStatus.category) {
    const completion = completionFor(status.category, now);
    const completedAt =
      completion.completedAt !== undefined ? (issue.completedAt ?? now) : undefined;
    const canceledAt = completion.canceledAt !== undefined ? (issue.canceledAt ?? now) : undefined;
    if (completedAt !== issue.completedAt) {
      if (completedAt === undefined) clear("completedAt");
      else set.completedAt = completedAt;
    }
    if (canceledAt !== issue.canceledAt) {
      if (canceledAt === undefined) clear("canceledAt");
      else set.canceledAt = canceledAt;
    }
  }

  // Assignee: kept only for an active admin or an active member of the destination team.
  if (issue.assigneeMemberId !== undefined) {
    const assignee = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", issue.assigneeMemberId!))
      .first();
    let keep = assignee !== null && assignee.status === "active";
    if (keep && assignee!.role === "member") {
      const membership = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_team_member", (q) =>
          q
            .eq("workspaceId", access.workspaceId)
            .eq("teamId", toTeam.id)
            .eq("memberId", issue.assigneeMemberId!),
        )
        .first();
      keep = membership !== null && membership.archivedAt === undefined;
    }
    if (!keep) clear("assigneeMemberId");
  }

  // Labels: workspace labels stay; a team label stays only when it lives in the destination scope.
  const labelIds: string[] = [];
  for (const id of issue.labelIds) {
    const label = await ctx.db
      .query("labels")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first();
    if (
      label !== null &&
      label.workspaceId === access.workspaceId &&
      (label.scopeKey === scopeKey.ws() || label.scopeKey === toScope)
    ) {
      labelIds.push(id);
    }
  }
  if (labelIds.length !== issue.labelIds.length) set.labelIds = labelIds;

  // A project or a parent in another scope is cleared (a `ws` project too).
  if (issue.projectId !== undefined) {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_logical_id", (q) => q.eq("id", issue.projectId!))
      .first();
    if (project === null || project.scopeKey !== toScope) clear("projectId");
  }
  if (issue.parentIssueId !== undefined) {
    const parent = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", issue.parentIssueId!))
      .first();
    if (parent === null || parent.scopeKey !== toScope) clear("parentIssueId");
  }

  await ctx.db.patch(issue._id, set);

  // The `enter` patch is the row in the `bootstrapScope` shape; a cleared field rides as `null`.
  const after: Record<string, unknown> = { ...issue, ...set };
  for (const field of cleared) delete after[field];
  const enterPatch = {
    ...toLogicalRow("issues", after),
    ...Object.fromEntries(cleared.map((field) => [field, null])),
  };

  await ctx.sys.appendOperation({
    kind: "exit",
    scopeKey: fromScope as ScopeKey,
    fromScopeKey: fromScope as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: {},
  });
  await ctx.sys.appendOperation({
    kind: "enter",
    scopeKey: toScope,
    fromScopeKey: fromScope as ScopeKey,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: enterPatch,
  });

  // A body's `headRev` is a `seq` of its scope's log, and each scope counts on its own: after the
  // move the old value could be higher than every pointer the new scope will log, and a client
  // would keep a stale body. A pointer in the new scope gives the body a head that belongs to it.
  const body = await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", issue.id))
    .first();
  if (body !== null) {
    const { seq } = await ctx.sys.appendOperation({
      kind: "pointer",
      scopeKey: toScope,
      rootKind: "issue",
      rootId: issue.id,
      rootRev: rev,
      entityKind: "body",
      entityId: issue.id,
      patch: { child: "body" },
    });
    await ctx.db.patch(body._id, { headRev: seq });
  }
  return { fromScopeKey: fromScope, rev };
}
