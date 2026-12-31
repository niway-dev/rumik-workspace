import { civilDateInZone } from "@rumik/domain/views";
import { isSprintDue, resolveTeamZone, teamToday } from "@rumik/domain/sprints";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { guardedMutation } from "./lib/guard";
import { carryToValidator } from "./lib/validators";
import { emitMeterTag } from "./lib/metering";
import * as model from "./model/sprints";
import { closingActorMemberId, runRolloverStep } from "./model/sprintRollover";
import { findActiveWorkspace } from "./lib/workspaceState";

/** A sprint left `closing` this long is resumed by the cron: its scheduled batch must have failed. */
const CLOSING_STALE_MS = 10 * 60 * 1000;

/** Candidates read per page of the hourly job; a longer list continues in a scheduled next page. */
const DUE_SPRINTS_PER_PAGE = 100;

/** How many times the watchdog of one manual close re-checks it before leaving it to the cron. */
const WATCHDOG_ATTEMPTS = 6;

export const createSprint = guardedMutation({
  args: {
    operationId: v.string(),
    teamId: v.string(),
    name: v.optional(v.string()),
    startsOn: v.string(),
    endsOn: v.string(),
  },
  handler: (ctx, args) => model.createSprint(ctx, ctx.access, args),
});

export const updateSprint = guardedMutation({
  args: {
    operationId: v.string(),
    sprintId: v.string(),
    name: v.optional(v.union(v.string(), v.null())),
    startsOn: v.optional(v.string()),
    endsOn: v.optional(v.string()),
  },
  handler: (ctx, args) => model.updateSprint(ctx, ctx.access, args),
});

export const archiveSprint = guardedMutation({
  args: { operationId: v.string(), sprintId: v.string() },
  handler: (ctx, args) => model.archiveSprint(ctx, ctx.access, args),
});

/**
 * Closes a sprint now: authorizes the caller (a team lead or an admin), marks the sprint `closing`
 * and schedules the rollover, which runs in `rolloverBatch` as the caller. The same mutation stores
 * the carry policy and the target, and trims `endsOn` when the sprint closes on or before its last
 * day, so a second close can neither change them nor see a half-written sprint. `carryTo` says where
 * unfinished issues go: `"next"` (the default) or `"none"`. A sprint that has not started is refused.
 * Closing a sprint that is closing or closed, or repeating the same operation, is a no-op, and a
 * different explicit `carryTo` is a `CONFLICT`. The sprint shows `closing` in the replica until the
 * last batch ran.
 */
export const closeSprint = guardedMutation({
  args: { operationId: v.string(), sprintId: v.string(), carryTo: v.optional(carryToValidator) },
  handler: async (ctx, args): Promise<{ scheduled: boolean }> => {
    const { run } = await model.startClosingSprint(ctx, ctx.access, args);
    if (run) {
      await ctx.scheduler.runAfter(0, internal.sprints.rolloverBatch, {
        sprintId: args.sprintId,
        actorMemberId: ctx.access.member.id,
      });
      // The cron only looks at sprints whose last day has passed, so a sprint closed early would
      // stay half rolled over until then if a batch failed: this watchdog resumes it sooner.
      await ctx.scheduler.runAfter(CLOSING_STALE_MS, internal.sprints.resumeStalledRollover, {
        sprintId: args.sprintId,
        attempt: 1,
      });
    }
    return { scheduled: run };
  },
});

/**
 * One batch of a rollover, scheduled by `closeSprint` and `closeDueSprints`. Internal: no guard and
 * no `ctx.auth`; `actorMemberId` is the member who closed the sprint, absent for the system.
 */
export const rolloverBatch = internalMutation({
  args: {
    sprintId: v.string(),
    actorMemberId: v.optional(v.string()),
    /**
     * Only for a job scheduled before `closeSprint` marked the sprint itself: it carries the id of
     * the "closing started" operation the batch then writes. A current close never sets it.
     */
    operationId: v.optional(v.string()),
    cursor: v.optional(v.number()),
    verifying: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<null> => {
    const sprint = await ctx.db
      .query("sprints")
      .withIndex("by_logical_id", (q) => q.eq("id", args.sprintId))
      .first();
    if (sprint === null) return null;
    emitMeterTag({ ws: sprint.workspaceId, act: "system", op: "job" });
    if ((await findActiveWorkspace(ctx.db, sprint.workspaceId)) === null) return null;
    const result = await runRolloverStep(ctx.db, {
      sprintId: args.sprintId,
      actor:
        args.actorMemberId === undefined
          ? { kind: "system", id: "system" }
          : { kind: "member", id: args.actorMemberId },
      cursor: args.cursor ?? null,
      verifying: args.verifying ?? false,
      ...(args.operationId === undefined ? {} : { operationId: args.operationId }),
    });
    if (!result.done) {
      await ctx.scheduler.runAfter(0, internal.sprints.rolloverBatch, {
        sprintId: args.sprintId,
        ...(args.actorMemberId === undefined ? {} : { actorMemberId: args.actorMemberId }),
        ...(result.cursor === null ? {} : { cursor: result.cursor }),
        ...(result.verifying ? { verifying: true } : {}),
      });
    }
    return null;
  },
});

/**
 * Resumes a rollover whose scheduled batch failed, as the member who started it (or the system).
 * Internal: scheduled by `closeSprint`, which is how an early close, whose last day is still ahead,
 * gets recovered; the hourly job covers the sprints that are due.
 */
export const resumeStalledRollover = internalMutation({
  args: { sprintId: v.string(), attempt: v.number() },
  handler: async (ctx, args): Promise<null> => {
    const sprint = await ctx.db
      .query("sprints")
      .withIndex("by_logical_id", (q) => q.eq("id", args.sprintId))
      .first();
    if (
      sprint === null ||
      sprint.closingAt === undefined ||
      sprint.closedAt !== undefined ||
      sprint.archivedAt !== undefined ||
      (await findActiveWorkspace(ctx.db, sprint.workspaceId)) === null
    ) {
      return null;
    }
    if (Date.now() - sprint.closingAt >= CLOSING_STALE_MS) {
      const actorMemberId = await closingActorMemberId(ctx.db, sprint);
      await ctx.scheduler.runAfter(0, internal.sprints.rolloverBatch, {
        sprintId: sprint.id,
        ...(actorMemberId === undefined ? {} : { actorMemberId }),
      });
    }
    if (args.attempt < WATCHDOG_ATTEMPTS) {
      await ctx.scheduler.runAfter(CLOSING_STALE_MS, internal.sprints.resumeStalledRollover, {
        sprintId: sprint.id,
        attempt: args.attempt + 1,
      });
    }
    return null;
  },
});

/**
 * The hourly job: starts the rollover of every sprint whose last day has passed in its team's zone
 * (resolved now, from the team's and workspace's current zone), and resumes one left `closing`.
 * The index range holds open sprints that end on or before today's UTC date, read a page at a
 * time; the zone check is exact. It only schedules `rolloverBatch`, so a long sprint never makes this mutation large.
 */
export const closeDueSprints = internalMutation({
  args: { cursor: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ started: number }> => {
    const now = Date.now();
    const utcToday = civilDateInZone(now, "UTC");
    const page = await ctx.db
      .query("sprints")
      .withIndex("by_open_end", (q) =>
        q.eq("archivedAt", undefined).eq("closedAt", undefined).lte("endsOn", utcToday),
      )
      .paginate({ numItems: DUE_SPRINTS_PER_PAGE, cursor: args.cursor ?? null });
    // Sprints not due yet (a zone behind UTC) sit in the range too, so a page can hold none that
    // are: the job pages through all of them instead of stopping at the first full page.
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.sprints.closeDueSprints, {
        cursor: page.continueCursor,
      });
    }
    let started = 0;
    for (const sprint of page.page) {
      const workspace = await findActiveWorkspace(ctx.db, sprint.workspaceId);
      if (workspace === null) continue;
      if (sprint.closingAt !== undefined) {
        if (now - sprint.closingAt < CLOSING_STALE_MS) continue;
      } else {
        const team = await ctx.db
          .query("teams")
          .withIndex("by_logical_id", (q) => q.eq("id", sprint.teamId))
          .first();
        const zone = resolveTeamZone(team?.timezone, workspace.timezone);
        if (!isSprintDue(sprint, teamToday(now, zone))) continue;
      }
      const actorMemberId =
        sprint.closingAt === undefined ? undefined : await closingActorMemberId(ctx.db, sprint);
      await ctx.scheduler.runAfter(0, internal.sprints.rolloverBatch, {
        sprintId: sprint.id,
        ...(actorMemberId === undefined ? {} : { actorMemberId }),
      });
      started += 1;
    }
    return { started };
  },
});
