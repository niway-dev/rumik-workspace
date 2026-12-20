import { newLogicalId, scopeKey, type ScopeKey } from "@rumik/domain/scope";
import {
  endsOnWhenClosedEarly,
  nextSprint,
  resolveTeamZone,
  teamToday,
  validateSprintDates,
  MAX_SPRINT_NAME_LENGTH,
  type SprintDateProblem,
} from "@rumik/domain/sprints";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canRead } from "../lib/policy";
import { requireMemberActor, requireTeamManager } from "./access";
import { findReplay, requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";
import { loadTeam } from "./teams";

type Sprint = Doc<"sprints">;

/** The sprint of this workspace the caller can read, else `NOT_FOUND` (one answer for both). */
export async function loadSprint(ctx: ReadCtx, access: Access, sprintId: string): Promise<Sprint> {
  const row = await ctx.db
    .query("sprints")
    .withIndex("by_logical_id", (q) => q.eq("id", sprintId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId || !canRead(access, row.scopeKey)) {
    throw appError("NOT_FOUND", "Sprint not found");
  }
  return row;
}

/** Every sprint of a team, archived ones included (they keep their `number`). */
async function teamSprints(ctx: ReadCtx, access: Access, teamId: string): Promise<Sprint[]> {
  return await ctx.db
    .query("sprints")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", teamId))
    .collect();
}

function optionalName(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const name = value?.trim() ?? "";
  if (name === "") return null;
  if (name.length > MAX_SPRINT_NAME_LENGTH) {
    throw appError("VALIDATION", `name must be at most ${MAX_SPRINT_NAME_LENGTH} characters`, {
      field: "name",
    });
  }
  return name;
}

function failDates(problem: SprintDateProblem): never {
  if (typeof problem === "object") {
    throw appError("VALIDATION", "These dates overlap another sprint of the team", {
      field: "startsOn",
      reason: "overlap",
      sprintId: problem.overlaps,
    });
  }
  const message = {
    "invalid-date": "Dates must be real calendar dates (YYYY-MM-DD)",
    "end-before-start": "A sprint cannot end before it starts",
    "too-long": "A sprint lasts at most 366 days",
  }[problem];
  throw appError("VALIDATION", message, { field: "endsOn", reason: problem });
}

/** A sprint that is closed, closing or archived takes no edit. */
function requireOpen(sprint: Sprint): void {
  if (sprint.archivedAt !== undefined) throw appError("CONFLICT", "The sprint is archived");
  if (sprint.closedAt !== undefined || sprint.closingAt !== undefined) {
    throw appError("CONFLICT", "The sprint is closed", { reason: "closed" });
  }
}

export async function createSprint(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    teamId: string;
    name?: string;
    startsOn: string;
    endsOn: string;
  },
): Promise<{ sprintId: string }> {
  requireMemberActor(access);
  const team = await loadTeam(ctx, access, input.teamId);
  requireTeamManager(access, team.id);
  const scope = scopeKey.team(team.id);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "sprint",
    scopeKey: scope,
  });
  if (replay !== null) return { sprintId: replay.entityId };
  requireLogicalId(input.operationId, "operationId");

  const name = optionalName(input.name);
  const existing = await teamSprints(ctx, access, team.id);
  const problem = validateSprintDates(input, existing);
  if (problem !== null) failDates(problem);

  const now = Date.now();
  const id = newLogicalId();
  const row = {
    id,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    teamId: team.id,
    number: existing.reduce((max, sprint) => Math.max(max, sprint.number), 0) + 1,
    ...(name === null || name === undefined ? {} : { name }),
    startsOn: input.startsOn,
    endsOn: input.endsOn,
  };
  await ctx.db.insert("sprints", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: scope as ScopeKey,
    rootKind: "sprint",
    rootId: id,
    rootRev: 1,
    entityKind: "sprint",
    entityId: id,
    patch: row,
  });
  return { sprintId: id };
}

export async function updateSprint(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    sprintId: string;
    name?: string | null;
    startsOn?: string;
    endsOn?: string;
  },
): Promise<null> {
  requireMemberActor(access);
  const sprint = await loadSprint(ctx, access, input.sprintId);
  requireTeamManager(access, sprint.teamId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "sprint",
    rootId: sprint.id,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  requireOpen(sprint);

  const patch: Record<string, string | null> = {};
  const set: Record<string, string | undefined> = {};
  const name = optionalName(input.name);
  if (name !== undefined && name !== (sprint.name ?? null)) {
    patch.name = name;
    set.name = name ?? undefined;
  }
  const startsOn = input.startsOn ?? sprint.startsOn;
  const endsOn = input.endsOn ?? sprint.endsOn;
  if (startsOn !== sprint.startsOn || endsOn !== sprint.endsOn) {
    const others = (await teamSprints(ctx, access, sprint.teamId)).filter(
      (other) => other.id !== sprint.id,
    );
    const problem = validateSprintDates({ startsOn, endsOn }, others);
    if (problem !== null) failDates(problem);
    if (startsOn !== sprint.startsOn) {
      patch.startsOn = startsOn;
      set.startsOn = startsOn;
    }
    if (endsOn !== sprint.endsOn) {
      patch.endsOn = endsOn;
      set.endsOn = endsOn;
    }
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = sprint.rev + 1;
  await ctx.db.patch(sprint._id, { ...set, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: sprint.scopeKey as ScopeKey,
    rootKind: "sprint",
    rootId: sprint.id,
    rootRev: rev,
    entityKind: "sprint",
    entityId: sprint.id,
    patch,
  });
  return null;
}

/** An empty, open sprint goes away (archived: the feed has no delete); one that holds issues stays. */
export async function archiveSprint(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; sprintId: string },
): Promise<null> {
  requireMemberActor(access);
  const sprint = await loadSprint(ctx, access, input.sprintId);
  requireTeamManager(access, sprint.teamId);
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "archive",
    rootKind: "sprint",
    rootId: sprint.id,
  });
  if (replay !== null || sprint.archivedAt !== undefined) return null;
  requireLogicalId(input.operationId, "operationId");
  requireOpen(sprint);
  if (await ctx.sys.sprintHasIssues(sprint.id)) {
    throw appError("CONFLICT", "Move the sprint's issues out before archiving it", {
      reason: "notEmpty",
    });
  }
  const now = Date.now();
  const rev = sprint.rev + 1;
  await ctx.db.patch(sprint._id, { archivedAt: now, rev, updatedAt: now });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "archive",
    scopeKey: sprint.scopeKey as ScopeKey,
    rootKind: "sprint",
    rootId: sprint.id,
    rootRev: rev,
    entityKind: "sprint",
    entityId: sprint.id,
    patch: { archivedAt: now },
  });
  return null;
}

export type CarryTo = "next" | "none";

/**
 * Closes a sprint now, up to the point the rest can run unattended: authorizes the caller, refuses
 * a sprint that has not started, and writes the `closing` mark in one revisioned sprint patch with
 * everything the rollover must not lose on a retry: the carry policy, the fixed target and, when the
 * sprint closes on or before its last day, its trimmed `endsOn`. Because the mark is written here
 * and not by the first batch, a second close (double click, two members, a retry) sees it at once
 * and cannot change the policy or the target.
 *
 * Says whether a rollover must still be scheduled. A sprint that is closing or closed, or a replayed
 * operation, changes nothing; a different explicit `carryTo` than the stored one is a `CONFLICT`
 * (an omitted choice never conflicts). The rollover itself (`runRolloverStep`) runs in the internal
 * `rolloverBatch` job on the raw database, because an admin who is not in the team could not write
 * its issues through the guard.
 */
export async function startClosingSprint(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; sprintId: string; carryTo?: CarryTo },
): Promise<{ run: boolean }> {
  requireMemberActor(access);
  const sprint = await loadSprint(ctx, access, input.sprintId);
  requireTeamManager(access, sprint.teamId);
  if (sprint.archivedAt !== undefined) throw appError("CONFLICT", "The sprint is archived");
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "sprint",
    rootId: sprint.id,
  });
  if (replay !== null) return { run: false };
  if (sprint.closingAt !== undefined || sprint.closedAt !== undefined) {
    const stored: CarryTo = sprint.carryTo ?? "next";
    if (input.carryTo !== undefined && input.carryTo !== stored) {
      throw appError(
        "CONFLICT",
        stored === "none"
          ? "The sprint is already closing, and its unfinished issues go to no sprint"
          : "The sprint is already closing, and its unfinished issues go to the next sprint",
        { reason: "carryTo", carryTo: stored },
      );
    }
    return { run: false };
  }
  requireLogicalId(input.operationId, "operationId");

  const team = await loadTeam(ctx, access, sprint.teamId);
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", access.workspaceId))
    .first();
  const today = teamToday(Date.now(), resolveTeamZone(team.timezone, workspace?.timezone));
  if (today < sprint.startsOn) {
    throw appError("CONFLICT", "A sprint that has not started cannot be closed", {
      reason: "upcoming",
    });
  }
  const endsOn = endsOnWhenClosedEarly(sprint, today);
  const carryTo: CarryTo = input.carryTo ?? "next";
  const target =
    carryTo === "none"
      ? null
      : nextSprint(
          (await teamSprints(ctx, access, sprint.teamId)).filter((row) => row.id !== sprint.id),
          { id: sprint.id, endsOn },
        );

  const now = Date.now();
  const rev = sprint.rev + 1;
  await ctx.db.patch(sprint._id, {
    closingAt: now,
    carryTo,
    rolloverToSprintId: target?.id,
    ...(endsOn === sprint.endsOn ? {} : { endsOn }),
    rev,
    updatedAt: now,
  });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: sprint.scopeKey as ScopeKey,
    rootKind: "sprint",
    rootId: sprint.id,
    rootRev: rev,
    entityKind: "sprint",
    entityId: sprint.id,
    patch: {
      closingAt: now,
      carryTo,
      rolloverToSprintId: target?.id ?? null,
      ...(endsOn === sprint.endsOn ? {} : { endsOn }),
      updatedAt: now,
    },
  });
  return { run: true };
}
