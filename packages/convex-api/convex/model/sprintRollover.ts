import type { Actor, ScopeKey } from "@rumik/domain/scope";
import { isFinishedCategory, isOpenSprint, nextSprint } from "@rumik/domain/sprints";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { appendOperationWith } from "../lib/guard";

/** Issues moved per mutation. A bigger sprint takes several scheduled batches. */
export const ROLLOVER_BATCH_SIZE = 50;

type Db = GenericDatabaseWriter<DataModel>;

export type RolloverResult = {
  /** The sprint is closed: every batch ran and `closedAt` is set. */
  done: boolean;
  /** Where the next batch starts (the `_creationTime` of the last issue read); `null` when `done`. */
  cursor: number | null;
  /** Issues this batch moved. */
  moved: number;
};

/** The open sprint the rollover targets: the earliest one that starts after `sprint` ends. */
async function resolveTarget(db: Db, sprint: Doc<"sprints">): Promise<Doc<"sprints"> | null> {
  const rows = await db
    .query("sprints")
    .withIndex("by_ws_team", (q) =>
      q.eq("workspaceId", sprint.workspaceId).eq("teamId", sprint.teamId),
    )
    .collect();
  return nextSprint(
    rows.filter((row) => row.id !== sprint.id),
    sprint,
  );
}

/**
 * One idempotent batch of closing a sprint, used by the manual close and the scheduled job alike.
 * It runs on the raw database: the caller (a lead, an admin or the system) has been authorized
 * already, and an admin who is not in the team could not write its issues through the guard.
 *
 * - The first call marks the sprint `closing` and fixes where unfinished issues go.
 * - Every call moves up to `ROLLOVER_BATCH_SIZE` unfinished issues of the sprint from `cursor` on.
 * - The call that reads the last issue sets `closedAt`.
 *
 * A sprint that is closed or archived changes nothing. A moved issue leaves the sprint's index
 * range, so starting again from the beginning after a failure skips what already moved.
 */
export async function runRolloverStep(
  db: Db,
  input: { sprintId: string; actor: Actor; cursor: number | null; operationId?: string },
): Promise<RolloverResult> {
  const sprint = await db
    .query("sprints")
    .withIndex("by_logical_id", (q) => q.eq("id", input.sprintId))
    .first();
  if (sprint === null) throw appError("NOT_FOUND", "Sprint not found");
  if (sprint.closedAt !== undefined || sprint.archivedAt !== undefined) {
    return { done: true, cursor: null, moved: 0 };
  }
  const source = input.actor.kind === "system" ? "system" : "app";
  const now = Date.now();

  // Start, or keep the target honest: a target that closed or was archived since is replaced.
  let rev = sprint.rev;
  let targetId = sprint.rolloverToSprintId;
  const current =
    targetId === undefined
      ? null
      : await db
          .query("sprints")
          .withIndex("by_logical_id", (q) => q.eq("id", targetId!))
          .first();
  const targetStillOpen = current !== null && isOpenSprint(current);
  if (sprint.closingAt === undefined || (targetId !== undefined && !targetStillOpen)) {
    targetId = (await resolveTarget(db, sprint))?.id;
    rev += 1;
    const set = {
      closingAt: sprint.closingAt ?? now,
      rolloverToSprintId: targetId,
      rev,
      updatedAt: now,
    };
    await db.patch(sprint._id, set);
    await appendOperationWith(db, sprint.workspaceId, input.actor, {
      ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
      source,
      kind: "update",
      scopeKey: sprint.scopeKey as ScopeKey,
      rootKind: "sprint",
      rootId: sprint.id,
      rootRev: rev,
      entityKind: "sprint",
      entityId: sprint.id,
      patch: {
        closingAt: set.closingAt,
        rolloverToSprintId: targetId ?? null,
        updatedAt: now,
      },
    });
  }

  const statuses = await db
    .query("statuses")
    .withIndex("by_ws_team", (q) =>
      q.eq("workspaceId", sprint.workspaceId).eq("teamId", sprint.teamId),
    )
    .collect();
  const categoryOf = new Map(statuses.map((status) => [status.id, status.category]));

  const batch = await db
    .query("issues")
    .withIndex("by_ws_sprint", (q) => {
      const range = q.eq("workspaceId", sprint.workspaceId).eq("sprintId", sprint.id);
      return input.cursor === null ? range : range.gt("_creationTime", input.cursor);
    })
    .take(ROLLOVER_BATCH_SIZE);

  let moved = 0;
  for (const issue of batch) {
    if (issue.archivedAt !== undefined || isFinishedCategory(categoryOf.get(issue.statusId))) {
      continue;
    }
    const issueRev = issue.rev + 1;
    await db.patch(issue._id, { sprintId: targetId, rev: issueRev, updatedAt: now });
    await appendOperationWith(db, issue.workspaceId, input.actor, {
      source,
      kind: "update",
      scopeKey: issue.scopeKey as ScopeKey,
      rootKind: "issue",
      rootId: issue.id,
      rootRev: issueRev,
      entityKind: "issue",
      entityId: issue.id,
      patch: { sprintId: targetId ?? null },
    });
    moved += 1;
  }

  if (batch.length === ROLLOVER_BATCH_SIZE) {
    return { done: false, cursor: batch[batch.length - 1]!._creationTime, moved };
  }

  const closedRev = rev + 1;
  await db.patch(sprint._id, { closedAt: now, rev: closedRev, updatedAt: now });
  await appendOperationWith(db, sprint.workspaceId, input.actor, {
    source,
    kind: "update",
    scopeKey: sprint.scopeKey as ScopeKey,
    rootKind: "sprint",
    rootId: sprint.id,
    rootRev: closedRev,
    entityKind: "sprint",
    entityId: sprint.id,
    patch: { closedAt: now, updatedAt: now },
  });
  return { done: true, cursor: null, moved };
}
