import { scopeKey, type ScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { appendOperationWith, type Access } from "../lib/guard";
import { moveImportedIssue } from "../lib/importedPeople";
import { syncIssueDocLinks } from "../lib/issueDocLinks";
import { canWrite } from "../lib/policy";
import { toLogicalRow } from "../lib/rootKinds";
import {
  completionFor,
  loadIssue,
  nextSortKey,
  operationMeta,
  type OperationMeta,
  workspaceOf,
} from "./issues";
import { archiveLeaseRow, findLeaseRow } from "./leases";
import { findReplay, requireLogicalId, type WriteCtx } from "./shared";
import { loadTeam } from "./teams";
import { formatIssueKey } from "../lib/issueKey";

type Named = { id: string; name: string };

/**
 * What a move changed, by display name next to the ids. It rides in the `enter` operation (the
 * clients drop it from the row) so the activity reads without the source team's rows, which a
 * reader of the new team cannot fetch and a renamed or deleted status would no longer name.
 */
export type MoveSummary = {
  fromTeam: Named;
  toTeam: Named;
  status: { from: Named | null; to: Named };
  labels?: { mapped: { from: Named; to: Named }[]; dropped: Named[] };
  project?: { dropped: Named };
  sprint?: { dropped: { id: string } };
  assignee?: { dropped: Named };
  specDoc?: { dropped: { id: string } };
  docs?: { dropped: { id: string }[] };
  lease?: { expired: true };
};

export type MoveResult = { rev: number; key: string; teamId: string };

/** An active member, or an owner or admin, can read the destination: only they keep the assignee. */
async function assigneeKeepsAccess(
  ctx: WriteCtx,
  access: Access,
  memberId: string,
  teamId: string,
): Promise<{ keep: boolean; name: string }> {
  const member = await ctx.db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null) return { keep: false, name: memberId };
  let keep = member.status === "active";
  if (keep && member.role === "member") {
    const membership = await ctx.db
      .query("teamMembers")
      .withIndex("by_ws_team_member", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("teamId", teamId).eq("memberId", memberId),
      )
      .first();
    keep = membership !== null && membership.archivedAt === undefined;
  }
  return { keep, name: member.status === "removed" ? "Former member" : member.displayName };
}

/**
 * Moves an issue to another team in one mutation. The row keeps its logical id and key; comments,
 * links and history stay with it (a child inherits its root's scope), so the writes are the row,
 * an `exit` in the old scope, an `enter` in the new one and, when the issue has a body, one
 * `pointer`: a constant number whatever the issue holds. The caller must be a member of both teams.
 *
 * Status maps to the destination's first status of the same category (else its default), team
 * labels to the destination's label of the same name, and the sprint is dropped. A project of the
 * old team and an assignee who cannot read the destination are cleared. An unexpired lease holder
 * refuses the move (`leased`); the issue's lease row is archived in the old scope with it (a lease
 * row never changes scope), and `lease.expired` records a holder that had run out. `sortKey`
 * is fresh at the end of the destination, since fractional keys of two teams could collide.
 * `specDocId` is cleared and `docIds` loses its unreadable docs when the destination team cannot
 * read them (not `ws`, not its own scope, no active grant to it).
 */
export async function applyIssueMove(
  ctx: WriteCtx,
  access: Access,
  input: { issue: Doc<"issues">; toTeam: Doc<"teams"> },
  meta: OperationMeta,
): Promise<MoveResult> {
  const { issue, toTeam } = input;
  const fromScope = issue.scopeKey as ScopeKey;
  const toScope = scopeKey.team(toTeam.id);
  if (!canWrite(access, fromScope) || !canWrite(access, toScope)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  if (fromScope === toScope) {
    throw appError("VALIDATION", "The issue is already in this team", { field: "toTeamId" });
  }
  if (issue.deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
  if (issue.archivedAt !== undefined) throw appError("CONFLICT", "The issue is archived");

  const now = Date.now();
  const leaseRow = await findLeaseRow(ctx, access, issue.id);
  if (leaseRow?.holder !== undefined && leaseRow.holder.expiresAt > now) {
    throw appError("CONFLICT", "An agent holds a lease on this issue", { reason: "leased" });
  }

  const fromTeam = await loadTeam(ctx, access, issue.teamId);
  const rev = issue.rev + 1;
  // `set` is what the row gets (`undefined` clears a field); `cleared` lists the fields that go.
  const set: Record<string, unknown> = {
    scopeKey: toScope,
    teamId: toTeam.id,
    rev,
    updatedAt: now,
    updatedBy: meta.actor,
  };
  const cleared: string[] = [];
  const clear = (field: string) => {
    set[field] = undefined;
    cleared.push(field);
  };
  const named = (row: { id: string; name: string }): Named => ({ id: row.id, name: row.name });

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
  status ??= destStatuses.find((s) => s.id === toTeam.defaultStatusId) ?? destStatuses[0];
  if (status === undefined) {
    throw appError("VALIDATION", "The destination team has no statuses", { field: "toTeamId" });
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
  const summary: MoveSummary = {
    fromTeam: named(fromTeam),
    toTeam: named(toTeam),
    status: { from: oldStatus === null ? null : named(oldStatus), to: named(status) },
  };

  // Assignee: kept only for an active owner or admin, or an active member of the destination.
  if (issue.assigneeMemberId !== undefined) {
    const { keep, name } = await assigneeKeepsAccess(
      ctx,
      access,
      issue.assigneeMemberId,
      toTeam.id,
    );
    if (!keep) {
      clear("assigneeMemberId");
      if (issue.takenAt !== undefined) clear("takenAt");
      summary.assignee = { dropped: { id: issue.assigneeMemberId, name } };
    }
  }

  // Labels: workspace labels stay; a team label becomes the destination's label of the same name.
  if (issue.labelIds.length > 0) {
    const destLabels = await ctx.db
      .query("labels")
      .withIndex("by_ws_scope", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("scopeKey", toScope),
      )
      .collect();
    const labelIds: string[] = [];
    const mapped: { from: Named; to: Named }[] = [];
    const dropped: Named[] = [];
    for (const id of issue.labelIds) {
      const label = await ctx.db
        .query("labels")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first();
      if (label === null || label.workspaceId !== access.workspaceId) {
        dropped.push({ id, name: id });
      } else if (label.scopeKey === scopeKey.ws()) {
        labelIds.push(id);
      } else if (label.scopeKey === fromScope) {
        const target = destLabels.find(
          (row) => row.name.toLowerCase() === label.name.toLowerCase(),
        );
        if (target === undefined) {
          dropped.push(named(label));
        } else {
          if (!labelIds.includes(target.id)) labelIds.push(target.id);
          mapped.push({ from: named(label), to: named(target) });
        }
      } else {
        dropped.push(named(label));
      }
    }
    if (mapped.length > 0 || dropped.length > 0) {
      set.labelIds = labelIds;
      summary.labels = { mapped, dropped };
    }
  }

  // Project: a project of the old team goes; a workspace project stays.
  if (issue.projectId !== undefined) {
    const project = await ctx.db
      .query("projects")
      .withIndex("by_logical_id", (q) => q.eq("id", issue.projectId!))
      .first();
    if (project === null || (project.scopeKey !== scopeKey.ws() && project.scopeKey !== toScope)) {
      clear("projectId");
      summary.project = {
        dropped: project === null ? { id: issue.projectId, name: issue.projectId } : named(project),
      };
    }
  }

  // Sprint: it belongs to one team, so it always goes. The parent stays: a parent may be in
  // another team, and the client shows it only to a reader of that team.
  if (issue.sprintId !== undefined) {
    clear("sprintId");
    summary.sprint = { dropped: { id: issue.sprintId } };
  }

  // Spec doc: kept only when every member of the destination team can read it.
  if (
    issue.specDocId !== undefined &&
    !(await ctx.sys.teamCanReadDoc(issue.specDocId, toTeam.id))
  ) {
    clear("specDocId");
    summary.specDoc = { dropped: { id: issue.specDocId } };
  }

  let nextDocIds: string[] | undefined;
  if (issue.docIds !== undefined && issue.docIds.length > 0) {
    const kept: string[] = [];
    const dropped: { id: string }[] = [];
    for (const id of issue.docIds) {
      if (await ctx.sys.teamCanReadDoc(id, toTeam.id)) kept.push(id);
      else dropped.push({ id });
    }
    if (dropped.length > 0) {
      nextDocIds = kept.length > 0 ? kept : undefined;
      if (nextDocIds === undefined) clear("docIds");
      else set.docIds = nextDocIds;
      summary.docs = { dropped };
    }
  }

  // Lease: an unexpired holder refused the move above; an expired one is cleared with it, and the
  // row (empty or not) is archived in the old scope.
  if (leaseRow !== null) {
    if (leaseRow.holder !== undefined) summary.lease = { expired: true };
    await archiveLeaseRow(ctx, access, leaseRow, meta);
  }

  set.sortKey = await nextSortKey(ctx, access, toTeam.id);
  await ctx.db.patch(issue._id, set);
  await moveImportedIssue(ctx.sys.db, access.workspaceId, issue.id, toTeam.id);
  if (summary.docs !== undefined) {
    await syncIssueDocLinks(ctx.sys.db, access.workspaceId, issue.id, nextDocIds ?? []);
  }

  // The `enter` patch is the row in the `bootstrapScope` shape; a cleared field rides as `null`.
  const after: Record<string, unknown> = { ...issue, ...set };
  for (const field of cleared) delete after[field];
  const enterPatch = {
    ...toLogicalRow("issues", after),
    ...Object.fromEntries(cleared.map((field) => [field, null])),
    move: summary,
  };

  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: `${meta.operationId}:exit`,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "exit",
    scopeKey: fromScope,
    fromScopeKey: fromScope,
    rootKind: "issue",
    rootId: issue.id,
    rootRev: rev,
    entityKind: "issue",
    entityId: issue.id,
    patch: {},
  });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "enter",
    scopeKey: toScope,
    fromScopeKey: fromScope,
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
    const { seq } = await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
      source: meta.source,
      onBehalfOf: meta.onBehalfOf,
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

  const workspace = await workspaceOf(ctx, access);
  return { rev, key: formatIssueKey(workspace.issuePrefix, issue.number), teamId: toTeam.id };
}

export async function moveIssue(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; issueId: string; toTeamId: string },
): Promise<MoveResult> {
  const issue = await loadIssue(ctx, access, input.issueId);
  const toTeam = await loadTeam(ctx, access, input.toTeamId);
  if (!canWrite(access, issue.scopeKey) || !canWrite(access, scopeKey.team(toTeam.id))) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  // A retry finds the `enter` of the first call (its team is the answer), whatever the issue
  // became since: the same id with another target or another kind of call is `CONFLICT`.
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "enter",
    rootKind: "issue",
    rootId: input.issueId,
    scopeKey: scopeKey.team(toTeam.id),
  });
  if (replay !== null) {
    const workspace = await workspaceOf(ctx, access);
    return {
      rev: replay.rootRev ?? 0,
      key: formatIssueKey(workspace.issuePrefix, issue.number),
      teamId: toTeam.id,
    };
  }
  requireLogicalId(input.operationId, "operationId");
  return await applyIssueMove(
    ctx,
    access,
    { issue, toTeam },
    operationMeta(access, input.operationId),
  );
}
