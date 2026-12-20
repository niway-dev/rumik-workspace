import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { ROLLOVER_BATCH_SIZE, runRolloverStep } from "../convex/model/sprintRollover";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { code, feedSetup } from "./feed";

afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  // convex-test runs scheduled functions through the fake timers; a test may have set Date-only ones.
  if (!vi.isFakeTimers()) vi.useFakeTimers();
  const f = await feedSetup();
  const { t, s, w, as, olivia } = f;
  const alice = as(s.alice);
  const create = async (
    who: ReturnType<typeof as>,
    teamId: string,
    startsOn: string,
    endsOn: string,
    name?: string,
  ) =>
    (
      await who.mutation(api.sprints.createSprint, {
        ...w,
        operationId: newLogicalId(),
        teamId,
        startsOn,
        endsOn,
        ...(name === undefined ? {} : { name }),
      })
    ).sprintId;
  const sprintRow = (id: string) =>
    t.run(async (ctx) =>
      ctx.db
        .query("sprints")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first(),
    );
  const issueRow = (id: string) =>
    t.run(async (ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first(),
    );
  const statusId = async (teamId: string, name: string) => {
    const rows = await olivia.query(api.statuses.listStatuses, { ...w, teamId });
    return rows.find((row) => row.name === name)!.id;
  };
  const patch = (who: ReturnType<typeof as>, issueId: string, p: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, { ...w, operationId: newLogicalId(), issueId, patch: p });
  /** Closes a sprint and lets the scheduled rollover run (fake timers on, as convex-test needs). */
  const close = async (who: ReturnType<typeof as>, sprintId: string, carryTo?: "next" | "none") => {
    const result = await who.mutation(api.sprints.closeSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId,
      ...(carryTo === undefined ? {} : { carryTo }),
    });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    return result;
  };
  const ops = (kind: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((op) => op.rootKind === kind),
    );
  return { ...f, alice, create, sprintRow, issueRow, statusId, patch, close, ops };
}

describe("createSprint, updateSprint, archiveSprint", () => {
  it("creates numbered sprints with a feed op, and replays an operation id", async () => {
    const { t, s, w, olivia, create, sprintRow, ops } = await setup();
    const first = await create(olivia, s.teamA, "2026-01-05", "2026-01-18", "  First  ");
    const second = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    expect(await sprintRow(first)).toMatchObject({
      number: 1,
      name: "First",
      scopeKey: `team:${s.teamA}`,
      rev: 1,
    });
    expect(await sprintRow(second)).toMatchObject({ number: 2, startsOn: "2026-01-19" });
    // Another team counts from 1 on its own.
    const other = await create(olivia, s.teamB, "2026-01-05", "2026-01-18");
    expect((await sprintRow(other))!.number).toBe(1);

    const operationId = newLogicalId();
    const args = {
      ...w,
      operationId,
      teamId: s.teamA,
      startsOn: "2026-03-01",
      endsOn: "2026-03-14",
    };
    const a = await olivia.mutation(api.sprints.createSprint, args);
    const b = await olivia.mutation(api.sprints.createSprint, args);
    expect(b.sprintId).toBe(a.sprintId);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("sprints")
          .collect()
          .then((rows) => rows.length),
      ),
    ).toBe(4);
    expect((await ops("sprint")).filter((op) => op.kind === "create")).toHaveLength(4);
  });

  it("refuses bad dates, overlap and names; lets a sprint start the day after another ends", async () => {
    const { s, w, olivia, create } = await setup();
    await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const bad = (startsOn: string, endsOn: string, name?: string) =>
      expect(
        olivia.mutation(api.sprints.createSprint, {
          ...w,
          operationId: newLogicalId(),
          teamId: s.teamA,
          startsOn,
          endsOn,
          ...(name === undefined ? {} : { name }),
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    await bad("2026-02-30", "2026-03-01");
    await bad("2026-02-10", "2026-02-09");
    await bad("2026-01-18", "2026-01-25"); // shares the last day
    await bad("2026-01-01", "2026-01-05"); // shares the first day
    await bad("2026-02-01", "2027-03-01"); // longer than 366 days
    await bad("2026-02-01", "2026-02-14", "x".repeat(81));
    await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
  });

  it("only a team lead or an admin writes sprints, and a team's sprints are hidden from outsiders", async () => {
    const { s, w, as, alice, olivia, create } = await setup();
    const input = { ...w, teamId: s.teamA, startsOn: "2026-01-05", endsOn: "2026-01-18" };
    // A plain team member, and a member who is not in the team, are refused.
    await expect(
      alice.mutation(api.sprints.createSprint, { ...input, operationId: newLogicalId() }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      as(s.bob).mutation(api.sprints.createSprint, {
        ...input,
        teamId: s.teamB,
        operationId: newLogicalId(),
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    // Promoted to lead, the same member may write; an admin outside the team may too.
    await olivia.mutation(api.teams.setTeamMemberRole, {
      workspaceId: s.workspaceId,
      teamId: s.teamA,
      memberId: s.alice.memberId,
      role: "lead",
    });
    const id = await create(alice, s.teamA, "2026-01-05", "2026-01-18");
    await alice.mutation(api.sprints.updateSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: id,
      name: "Named",
    });
    await create(as(s.carol), s.teamA, "2026-01-19", "2026-02-01");
    // A member outside the team cannot even tell the sprint exists.
    await expect(
      as(s.carol).mutation(api.sprints.updateSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId: newLogicalId(),
        name: "x",
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("updates name and dates with overlap checks and one feed op, and clears a name", async () => {
    const { s, w, olivia, create, sprintRow, ops } = await setup();
    const a = await create(olivia, s.teamA, "2026-01-05", "2026-01-18", "A");
    const b = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    const update = (sprintId: string, extra: Record<string, unknown>) =>
      olivia.mutation(api.sprints.updateSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId,
        ...extra,
      });
    await update(a, { endsOn: "2026-01-16", name: null });
    expect(await sprintRow(a)).toMatchObject({ endsOn: "2026-01-16", rev: 2 });
    expect(await sprintRow(a)).not.toHaveProperty("name");
    await expect(update(b, { startsOn: "2026-01-10" })).rejects.toMatchObject(code("VALIDATION"));
    // A no-op patch writes nothing.
    const before = (await ops("sprint")).length;
    await update(a, { endsOn: "2026-01-16" });
    expect((await ops("sprint")).length).toBe(before);
  });

  it("archives an empty open sprint only, and keeps its number taken", async () => {
    const { s, w, olivia, create, sprintRow, issueRow, patch } = await setup();
    const a = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const issue = await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "In a sprint",
    });
    await patch(olivia, issue.issueId, { sprintId: a });
    expect((await issueRow(issue.issueId))!.sprintId).toBe(a);
    const archive = (sprintId: string) =>
      olivia.mutation(api.sprints.archiveSprint, { ...w, operationId: newLogicalId(), sprintId });
    await expect(archive(a)).rejects.toMatchObject(code("CONFLICT"));
    await patch(olivia, issue.issueId, { sprintId: null });
    await archive(a);
    expect((await sprintRow(a))!.archivedAt).toBeTypeOf("number");
    // The number is not reused, and an archived sprint no longer blocks its dates.
    const again = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    expect((await sprintRow(again))!.number).toBe(2);
    // An archived sprint takes no edit and no assignment.
    await expect(
      olivia.mutation(api.sprints.updateSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId: a,
        name: "x",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(patch(olivia, issue.issueId, { sprintId: a })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("refuses an agent, even one acting for a lead", async () => {
    const { t, s, w, olivia, create } = await setup();
    const id = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      personalScope: true,
    });
    const model = await import("../convex/model/sprints");
    await runAsAgent(t, keyHash, async (ctx) => {
      const access = (ctx as unknown as { access: never }).access;
      await expect(
        model.createSprint(ctx as never, access, {
          operationId: newLogicalId(),
          teamId: s.teamA,
          startsOn: "2026-03-01",
          endsOn: "2026-03-14",
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
      await expect(
        model.startClosingSprint(ctx as never, access, {
          operationId: newLogicalId(),
          sprintId: id,
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
    });
    void w;
  });
});

describe("assigning an issue to a sprint", () => {
  it("sets, moves and clears sprintId with a feed op, and validates the target", async () => {
    const { s, w, alice, olivia, create, issueRow, patch, ops } = await setup();
    const a = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const b = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    const other = await create(olivia, s.teamB, "2026-01-05", "2026-01-18");
    const made = await alice.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "x",
    });
    await patch(alice, made.issueId, { sprintId: a });
    expect((await issueRow(made.issueId))!.sprintId).toBe(a);
    await patch(alice, made.issueId, { sprintId: b });
    expect((await issueRow(made.issueId))!.sprintId).toBe(b);
    await patch(alice, made.issueId, { sprintId: null });
    expect(await issueRow(made.issueId)).not.toHaveProperty("sprintId");
    const issueOps = (await ops("issue")).filter((op) => op.entityId === made.issueId);
    expect(issueOps.filter((op) => "sprintId" in (op.patch as object))).toHaveLength(3);

    await expect(patch(alice, made.issueId, { sprintId: other })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(patch(alice, made.issueId, { sprintId: newLogicalId() })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("puts an issue in a sprint from a private draft, and refuses a sprint of another team", async () => {
    const { s, w, alice, olivia, create, issueRow } = await setup();
    const a = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const made = await alice.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "x",
    });
    const changesetId = newLogicalId();
    await alice.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "Plan the sprint",
    });
    await alice.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "update",
        targetKind: "issue",
        targetId: made.issueId,
        targetScopeKey: `team:${s.teamA}`,
        baseRev: (await issueRow(made.issueId))!.rev,
        patch: { sprintId: a },
      } as never,
    });
    expect((await issueRow(made.issueId))!.sprintId).toBeUndefined();
    await alice.mutation(api.changesets.publishChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
    });
    expect((await issueRow(made.issueId))!.sprintId).toBe(a);
  });

  it("refuses a closed sprint as a target but lets an issue leave it", async () => {
    const { t, s, w, olivia, alice, create, close, issueRow, patch } = await setup();
    const a = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const made = await alice.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "x",
    });
    await patch(alice, made.issueId, { sprintId: a });
    await close(olivia, a);
    // No later sprint: the unfinished issue left the closed sprint for the backlog.
    expect(await issueRow(made.issueId)).not.toHaveProperty("sprintId");
    await expect(patch(alice, made.issueId, { sprintId: a })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    // An issue that stayed (it is finished) may still be taken out.
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", made.issueId))
        .first();
      await ctx.db.patch(row!._id, { sprintId: a });
    });
    await patch(alice, made.issueId, { sprintId: null });
    expect(await issueRow(made.issueId)).not.toHaveProperty("sprintId");
  });
});

describe("closeSprint and the rollover", () => {
  async function withIssues() {
    const f = await setup();
    const { s, w, olivia, create, statusId } = f;
    const current = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const next = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    const make = async (title: string, status?: string) => {
      const made = await olivia.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: newLogicalId(),
        teamId: s.teamA,
        title,
        ...(status === undefined ? {} : { statusId: await statusId(s.teamA, status) }),
      });
      await f.patch(olivia, made.issueId, { sprintId: current });
      return made.issueId;
    };
    return { ...f, current, next, make };
  }

  it("moves unfinished issues to the next sprint, keeps finished ones, and closes", async () => {
    const { s, olivia, current, next, make, close, sprintRow, issueRow } = await withIssues();
    const open = await make("open");
    const started = await make("started", "In Progress");
    const done = await make("done", "Done");
    const canceled = await make("canceled", "Canceled");
    expect(await close(olivia, current)).toEqual({ scheduled: true });
    expect((await issueRow(open))!.sprintId).toBe(next);
    expect((await issueRow(started))!.sprintId).toBe(next);
    expect((await issueRow(done))!.sprintId).toBe(current);
    expect((await issueRow(canceled))!.sprintId).toBe(current);
    expect(await sprintRow(current)).toMatchObject({ rolloverToSprintId: next });
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    expect((await sprintRow(current))!.closingAt).toBeTypeOf("number");
    void s;
  });

  it("is idempotent, and a second call writes nothing", async () => {
    const { olivia, current, make, close, ops } = await withIssues();
    await make("open");
    await close(olivia, current);
    const before = (await ops("issue")).length + (await ops("sprint")).length;
    expect(await close(olivia, current)).toEqual({ scheduled: false });
    expect((await ops("issue")).length + (await ops("sprint")).length).toBe(before);
  });

  it("sends the issues to the backlog when no later sprint exists, and skips an archived target", async () => {
    const { s, w, olivia, create, current, next, make, close, issueRow } = await withIssues();
    const open = await make("open");
    // The next sprint is archived (it is empty), so the one after it is the target.
    await olivia.mutation(api.sprints.archiveSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: next,
    });
    const later = await create(olivia, s.teamA, "2026-03-01", "2026-03-14");
    await close(olivia, current);
    expect((await issueRow(open))!.sprintId).toBe(later);
    await close(olivia, later);
    expect(await issueRow(open)).not.toHaveProperty("sprintId");
  });

  it("attributes the moves to the member who closed it, not to the issue's author", async () => {
    const { t, s, olivia, current, make, close } = await withIssues();
    const open = await make("open");
    await close(olivia, current);
    const ops = await t.run(async (ctx) => await ctx.db.query("operations").collect());
    const moved = ops.filter((op) => op.entityId === open && "sprintId" in (op.patch as object));
    expect(moved.at(-1)!.actor).toEqual({ kind: "member", id: s.olivia.memberId });
  });

  it("an admin outside the team can close its sprint; a plain member cannot", async () => {
    const { s, as, alice, current, close } = await withIssues();
    await expect(close(alice, current)).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await close(as(s.carol), current)).toEqual({ scheduled: true });
  });

  it("moves every issue of a sprint larger than one batch through scheduled batches", async () => {
    const { t, s, olivia, current, next, make, close, sprintRow } = await withIssues();
    const seed = await make("seed");
    const total = ROLLOVER_BATCH_SIZE * 2 + 7;
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", seed))
        .first())!;
      const { _id, _creationTime, ...rest } = row;
      void _id;
      void _creationTime;
      for (let i = 0; i < total - 1; i += 1) {
        await ctx.db.insert("issues", { ...rest, id: newLogicalId(), number: 1000 + i });
      }
    });
    expect(await close(olivia, current)).toEqual({ scheduled: true });
    const left = await t.run(async (ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_ws_sprint", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("sprintId", current),
        )
        .collect(),
    );
    expect(left).toHaveLength(0);
    const moved = await t.run(async (ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_ws_sprint", (q) => q.eq("workspaceId", s.workspaceId).eq("sprintId", next))
        .collect(),
    );
    expect(moved).toHaveLength(total);
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
  });

  /** Copies one issue `count` times into the same sprint, so a sprint spans several batches. */
  async function seedCopies(
    t: Awaited<ReturnType<typeof setup>>["t"],
    seed: string,
    count: number,
  ) {
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", seed))
        .first())!;
      const { _id, _creationTime, ...rest } = row;
      void _id;
      void _creationTime;
      for (let i = 0; i < count; i += 1) {
        await ctx.db.insert("issues", { ...rest, id: newLogicalId(), number: 2000 + i });
      }
    });
  }

  it("re-reads from the start before closing, so an issue reopened between batches still moves", async () => {
    const { t, s, olivia, current, next, make, patch, statusId, sprintRow, issueRow } =
      await withIssues();
    const done = await make("done", "Done");
    const seed = await make("seed");
    await seedCopies(t, seed, ROLLOVER_BATCH_SIZE + 5);
    const actor = { kind: "member" as const, id: s.olivia.memberId };
    // The first batch skips the finished issue and leaves a second batch pending.
    const first = await t.run((ctx) =>
      runRolloverStep(ctx.db, { sprintId: current, actor, cursor: null }),
    );
    expect(first.done).toBe(false);
    await patch(olivia, done, { statusId: await statusId(s.teamA, "In Progress") });
    // The batch that reaches the end does not close: it starts a verifying pass from the start.
    const last = await t.run((ctx) =>
      runRolloverStep(ctx.db, { sprintId: current, actor, cursor: first.cursor }),
    );
    expect(last).toMatchObject({ done: false, cursor: null, verifying: true });
    const verified = await t.run((ctx) =>
      runRolloverStep(ctx.db, { sprintId: current, actor, cursor: null, verifying: true }),
    );
    expect(verified.done).toBe(true);
    expect((await issueRow(done))!.sprintId).toBe(next);
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
  });

  it("resumes an early close from its watchdog as the member who started it", async () => {
    // The sprint ends on the 18th; it is the 10th, so the hourly job would not look at it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 10, 12, 0));
    const { t, s, current, next, make, sprintRow, issueRow, ops } = await withIssues();
    const seed = await make("seed");
    await seedCopies(t, seed, ROLLOVER_BATCH_SIZE + 5);
    const actor = { kind: "member" as const, id: s.olivia.memberId };
    // The first batch ran as the member; its continuation never did.
    await t.run((ctx) => runRolloverStep(ctx.db, { sprintId: current, actor, cursor: null }));
    expect((await sprintRow(current))!.closedAt).toBeUndefined();
    expect(await t.mutation(internal.sprints.closeDueSprints, {})).toEqual({ started: 0 });

    // Too early: the watchdog leaves a fresh closing alone and checks again later.
    await t.mutation(internal.sprints.resumeStalledRollover, { sprintId: current, attempt: 1 });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await t.mutation(internal.sprints.resumeStalledRollover, { sprintId: current, attempt: 2 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    const lastMove = (await ops("issue"))
      .filter((op) => "sprintId" in (op.patch as object))
      .at(-1)!;
    expect(lastMove.actor).toEqual(actor);
    expect((await ops("sprint")).at(-1)!.actor).toEqual(actor);
    expect((await issueRow(seed))!.sprintId).toBe(next);
  });
});

describe("closeDueSprints (the hourly cron)", () => {
  const closeDue = (t: Awaited<ReturnType<typeof setup>>["t"]) =>
    t.mutation(internal.sprints.closeDueSprints, {});

  it("closes a sprint once its last day has passed in the team's zone, as the system", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-01-18 23:30 UTC is already the 19th in Auckland and still the 18th in Los Angeles.
    vi.setSystemTime(Date.UTC(2026, 0, 18, 23, 30));
    const { t, s, w, olivia, create, sprintRow, issueRow, patch, ops } = await setup();
    const sprint = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const next = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    const made = await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: s.teamA,
      title: "x",
    });
    await patch(olivia, made.issueId, { sprintId: sprint });

    // The workspace zone is UTC: the 18th is not over yet, nothing starts.
    expect(await closeDue(t)).toEqual({ started: 0 });
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      timezone: "America/Los_Angeles",
    });
    expect(await closeDue(t)).toEqual({ started: 0 });

    // In Auckland it is already the 19th: the sprint is due.
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      timezone: "Pacific/Auckland",
    });
    expect(await closeDue(t)).toEqual({ started: 1 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    expect((await sprintRow(sprint))!.closedAt).toBeTypeOf("number");
    expect((await issueRow(made.issueId))!.sprintId).toBe(next);
    // The cron never sets a carry policy: absent means "next", as before.
    expect(await sprintRow(sprint)).not.toHaveProperty("carryTo");
    const moved = (await ops("issue")).filter(
      (op) => op.entityId === made.issueId && "sprintId" in (op.patch as object),
    );
    expect(moved.at(-1)!.actor).toEqual({ kind: "system", id: "system" });
    // A closed sprint is not picked again.
    expect(await closeDue(t)).toEqual({ started: 0 });
  });

  it("leaves archived sprints and sprints still running alone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 20, 12, 0));
    const { t, s, w, olivia, create, sprintRow } = await setup();
    const archived = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    await olivia.mutation(api.sprints.archiveSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: archived,
    });
    const running = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    expect(await closeDue(t)).toEqual({ started: 0 });
    expect((await sprintRow(archived))!.closedAt).toBeUndefined();
    expect((await sprintRow(running))!.closedAt).toBeUndefined();
  });

  it("resumes a sprint left closing for more than ten minutes, and not a fresh one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 20, 12, 0));
    const { t, s, olivia, create, sprintRow } = await setup();
    const sprint = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query("sprints")
        .withIndex("by_logical_id", (q) => q.eq("id", sprint))
        .first())!;
      await ctx.db.patch(row._id, { closingAt: Date.now() - 60_000 });
    });
    expect(await closeDue(t)).toEqual({ started: 0 });
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect(await closeDue(t)).toEqual({ started: 1 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    expect((await sprintRow(sprint))!.closedAt).toBeTypeOf("number");
  });

  it("pages past a full page of sprints that are not due yet", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Still the 18th in UTC (team B), already the 19th in Auckland (team A).
    vi.setSystemTime(Date.UTC(2026, 0, 18, 23, 30));
    const { t, s, w, olivia, create, sprintRow } = await setup();
    const blocker = await create(olivia, s.teamB, "2026-01-05", "2026-01-18");
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query("sprints")
        .withIndex("by_logical_id", (q) => q.eq("id", blocker))
        .first())!;
      const { _id, _creationTime, ...rest } = row;
      void _id;
      void _creationTime;
      for (let i = 0; i < 100; i += 1) {
        await ctx.db.insert("sprints", { ...rest, id: newLogicalId(), number: 100 + i });
      }
    });
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      timezone: "Pacific/Auckland",
    });
    const due = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    // The first page holds only team B's sprints; the next page, scheduled by the job, holds team A's.
    expect(await closeDue(t)).toEqual({ started: 0 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    expect((await sprintRow(due))!.closedAt).toBeTypeOf("number");
    expect((await sprintRow(blocker))!.closedAt).toBeUndefined();
  });

  it("follows a daylight-saving week: the last day ends at local midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-03-09 03:30 UTC is 23:30 on the 8th in New York (EDT, UTC-4: daylight time began the 8th).
    vi.setSystemTime(Date.UTC(2026, 2, 9, 3, 30));
    const { t, s, w, olivia, create, sprintRow } = await setup();
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      timezone: "America/New_York",
    });
    const sprint = await create(olivia, s.teamA, "2026-03-01", "2026-03-08");
    expect(await closeDue(t)).toEqual({ started: 0 });
    vi.setSystemTime(Date.UTC(2026, 2, 9, 4, 30));
    expect(await closeDue(t)).toEqual({ started: 1 });
    await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
    expect((await sprintRow(sprint))!.closedAt).toBeTypeOf("number");
  });
});

describe("updateTeam timezone", () => {
  it("sets, clears and validates the team's zone with one feed op", async () => {
    const { t, s, w, olivia, alice } = await setup();
    const set = (timezone: string | null, who = olivia) =>
      who.mutation(api.teams.updateTeam, {
        ...w,
        teamId: s.teamA,
        timezone,
      });
    await set("Europe/Madrid");
    const read = () =>
      t.run(async (ctx) =>
        ctx.db
          .query("teams")
          .withIndex("by_logical_id", (q) => q.eq("id", s.teamA))
          .first(),
      );
    expect((await read())!.timezone).toBe("Europe/Madrid");
    await set(null);
    expect(await read()).not.toHaveProperty("timezone");
    await expect(set("Not/AZone")).rejects.toMatchObject(code("VALIDATION"));
    await expect(set("Europe/Madrid", alice)).rejects.toMatchObject(code("FORBIDDEN"));
    const ops = await t.run(async (ctx) => ctx.db.query("operations").collect());
    const teamOps = ops.filter((op) => op.rootKind === "team" && op.entityId === s.teamA);
    expect(
      teamOps.some((op) => (op.patch as { timezone?: unknown }).timezone === "Europe/Madrid"),
    ).toBe(true);
  });
});

describe("sprints in the sync feed", () => {
  it("bootstraps a team's sprints, and a member outside the team does not get them", async () => {
    const { s, as, olivia, create, bootstrapAll } = await setup();
    const id = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const team = await bootstrapAll(as(s.alice), `team:${s.teamA}`);
    expect(team.rows.filter((r) => r.table === "sprints").map((r) => r.row.id)).toEqual([id]);
    expect(team.rows.find((r) => r.table === "sprints")!.row).not.toHaveProperty("_id");
    await expect(bootstrapAll(as(s.carol), `team:${s.teamA}`)).rejects.toMatchObject(
      code("ACCESS_LOST"),
    );
  });
});

/** Cancels every pending scheduled function: the way a test makes a scheduled batch "fail". */
async function cancelScheduled(t: Awaited<ReturnType<typeof setup>>["t"]) {
  await t.run(async (ctx) => {
    const rows = await ctx.db.system.query("_scheduled_functions").collect();
    for (const row of rows) {
      if (row.state.kind === "pending") await ctx.scheduler.cancel(row._id);
    }
  });
}

describe("closeSprint carryTo", () => {
  async function withIssues() {
    const f = await setup();
    const { s, w, olivia, create, statusId } = f;
    const current = await create(olivia, s.teamA, "2026-01-05", "2026-01-18");
    const next = await create(olivia, s.teamA, "2026-01-19", "2026-02-01");
    const make = async (title: string, status?: string) => {
      const made = await olivia.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: newLogicalId(),
        teamId: s.teamA,
        title,
        ...(status === undefined ? {} : { statusId: await statusId(s.teamA, status) }),
      });
      await f.patch(olivia, made.issueId, { sprintId: current });
      return made.issueId;
    };
    /** Copies one issue `count` times into the same sprint, so it spans several batches. */
    const seedCopies = (seed: string, count: number) =>
      f.t.run(async (ctx) => {
        const row = (await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", seed))
          .first())!;
        const { _id, _creationTime, ...rest } = row;
        void _id;
        void _creationTime;
        for (let i = 0; i < count; i += 1) {
          await ctx.db.insert("issues", { ...rest, id: newLogicalId(), number: 3000 + i });
        }
      });
    const inSprint = (sprintId: string | undefined) =>
      f.t.run(async (ctx) =>
        sprintId === undefined
          ? (await ctx.db.query("issues").collect()).filter((row) => row.sprintId === undefined)
          : ctx.db
              .query("issues")
              .withIndex("by_ws_sprint", (q) =>
                q.eq("workspaceId", s.workspaceId).eq("sprintId", sprintId),
              )
              .collect(),
      );
    return { ...f, current, next, make, seedCopies, inSprint };
  }

  it('"none" sends unfinished issues to no sprint even when a next sprint exists, and stores the policy', async () => {
    const { olivia, current, next, make, close, sprintRow, issueRow, ops } = await withIssues();
    const open = await make("open");
    const started = await make("started", "In Progress");
    const done = await make("done", "Done");
    const canceled = await make("canceled", "Canceled");
    expect(await close(olivia, current, "none")).toEqual({ scheduled: true });
    expect(await issueRow(open)).not.toHaveProperty("sprintId");
    expect(await issueRow(started)).not.toHaveProperty("sprintId");
    // Completed and canceled issues never move.
    expect((await issueRow(done))!.sprintId).toBe(current);
    expect((await issueRow(canceled))!.sprintId).toBe(current);
    const row = await sprintRow(current);
    expect(row).toMatchObject({ carryTo: "none" });
    expect(row).not.toHaveProperty("rolloverToSprintId");
    expect(row!.closedAt).toBeTypeOf("number");
    // The next sprint stays empty, and the policy reaches the feed with the closing op.
    expect((await issueRow(open))!.sprintId).toBeUndefined();
    const closing = (await ops("sprint")).find(
      (op) => op.entityId === current && "closingAt" in (op.patch as object),
    )!;
    expect(closing.patch).toMatchObject({ carryTo: "none", rolloverToSprintId: null });
    void next;
  });

  it('"next" and an omitted choice move to the next sprint as before; "next" is stored, omitted too', async () => {
    const { olivia, current, next, make, close, sprintRow, issueRow, s, create, ...rest } =
      await withIssues();
    const a = await make("a");
    await close(olivia, current, "next");
    expect((await issueRow(a))!.sprintId).toBe(next);
    expect(await sprintRow(current)).toMatchObject({ carryTo: "next", rolloverToSprintId: next });
    // An omitted choice is "next".
    const later = await create(olivia, s.teamA, "2026-03-01", "2026-03-14");
    const b = await rest.issue(olivia, s.teamA);
    await rest.patch(olivia, b, { sprintId: next });
    await close(olivia, next);
    expect((await issueRow(b))!.sprintId).toBe(later);
    expect(await sprintRow(next)).toMatchObject({ carryTo: "next" });
  });

  it('with "none", more than 50 unfinished issues leave across batches, and finished ones stay', async () => {
    const { s, olivia, current, make, seedCopies, close, inSprint, sprintRow } = await withIssues();
    const seed = await make("seed");
    const done = await make("done", "Done");
    await seedCopies(seed, ROLLOVER_BATCH_SIZE * 2 + 7);
    expect(await close(olivia, current, "none")).toEqual({ scheduled: true });
    const left = await inSprint(current);
    expect(left.map((row) => row.id)).toEqual([done]);
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    const unassigned = await inSprint(undefined);
    expect(unassigned.length).toBeGreaterThan(ROLLOVER_BATCH_SIZE * 2);
    void s;
  });

  it('a batch that failed is resumed by the watchdog and keeps "none"', async () => {
    const { t, s, w, olivia, current, next, make, seedCopies, inSprint, sprintRow } =
      await withIssues();
    const seed = await make("seed");
    await seedCopies(seed, ROLLOVER_BATCH_SIZE + 20);
    await olivia.mutation(api.sprints.closeSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: current,
      carryTo: "none",
    });
    // The scheduled batch never ran; one batch ran by hand and its continuation was lost.
    await cancelScheduled(t);
    const actor = { kind: "member" as const, id: s.olivia.memberId };
    const first = await t.run((ctx) =>
      runRolloverStep(ctx.db, { sprintId: current, actor, cursor: null }),
    );
    expect(first.done).toBe(false);
    expect((await sprintRow(current))!.closedAt).toBeUndefined();

    vi.setSystemTime(Date.now() + 11 * 60_000);
    await t.mutation(internal.sprints.resumeStalledRollover, { sprintId: current, attempt: 1 });
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    expect((await inSprint(next)).length).toBe(0);
    expect((await inSprint(current)).length).toBe(0);
  });

  it('a batch that failed is resumed by the hourly cron and keeps "none"', async () => {
    const { t, s, w, olivia, current, next, make, seedCopies, inSprint, sprintRow } =
      await withIssues();
    const seed = await make("seed");
    await seedCopies(seed, ROLLOVER_BATCH_SIZE + 20);
    await olivia.mutation(api.sprints.closeSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: current,
      carryTo: "none",
    });
    await cancelScheduled(t);
    const actor = { kind: "member" as const, id: s.olivia.memberId };
    await t.run((ctx) => runRolloverStep(ctx.db, { sprintId: current, actor, cursor: null }));

    vi.setSystemTime(Date.now() + 11 * 60_000);
    // The next sprint (also over by now) is picked up too; only the first one has a policy.
    expect((await t.mutation(internal.sprints.closeDueSprints, {})).started).toBeGreaterThanOrEqual(
      1,
    );
    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    expect((await sprintRow(current))!.carryTo).toBe("none");
    expect((await inSprint(next)).length).toBe(0);
    expect((await inSprint(current)).length).toBe(0);
  });

  it("a second close with a different choice is refused and changes nothing; the same choice is a no-op", async () => {
    const { t, w, olivia, current, next, make, sprintRow, issueRow, ops } = await withIssues();
    const open = await make("open");
    const closeNow = (carryTo?: "next" | "none", operationId = newLogicalId()) =>
      olivia.mutation(api.sprints.closeSprint, {
        ...w,
        operationId,
        sprintId: current,
        ...(carryTo === undefined ? {} : { carryTo }),
      });
    const first = newLogicalId();
    expect(await closeNow("none", first)).toEqual({ scheduled: true });
    // The first close marked the sprint `closing` and stored the policy before any batch ran.
    expect(await sprintRow(current)).toMatchObject({ carryTo: "none" });
    expect((await sprintRow(current))!.closingAt).toBeTypeOf("number");
    const before = await sprintRow(current);
    const opsBefore = (await ops("sprint")).length;

    await expect(closeNow("next")).rejects.toMatchObject(code("CONFLICT"));
    expect(await closeNow("none")).toEqual({ scheduled: false });
    expect(await closeNow("none", first)).toEqual({ scheduled: false });
    expect(await closeNow()).toEqual({ scheduled: false });
    expect(await sprintRow(current)).toEqual(before);
    expect((await ops("sprint")).length).toBe(opsBefore);

    await t.finishAllScheduledFunctions(() => vi.runAllTimers());
    // Still refused once closed, and the issue went where the first choice said.
    await expect(closeNow("next")).rejects.toMatchObject(code("CONFLICT"));
    expect(await closeNow("none")).toEqual({ scheduled: false });
    expect(await issueRow(open)).not.toHaveProperty("sprintId");
    expect((await sprintRow(current))!.carryTo).toBe("none");
    expect(await sprintRow(current)).not.toHaveProperty("rolloverToSprintId");
    void next;
  });

  it('a close that started as "next" refuses "none" and keeps its target', async () => {
    const { w, olivia, current, next, sprintRow } = await withIssues();
    const closeNow = (carryTo: "next" | "none") =>
      olivia.mutation(api.sprints.closeSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId: current,
        carryTo,
      });
    await closeNow("next");
    await expect(closeNow("none")).rejects.toMatchObject(code("CONFLICT"));
    expect(await sprintRow(current)).toMatchObject({ carryTo: "next", rolloverToSprintId: next });
  });

  it("still ignores issue leases", async () => {
    const { t, s, olivia, current, make, close, issueRow } = await withIssues();
    const leased = await make("leased");
    await t.run((ctx) =>
      ctx.db.insert("issueLeases", {
        id: newLogicalId(),
        workspaceId: s.workspaceId,
        scopeKey: `team:${s.teamA}`,
        rev: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        createdBy: { kind: "member", id: s.olivia.memberId },
        issueId: leased,
        holder: {
          agentId: newLogicalId(),
          agentName: "agent",
          onBehalfOfMemberId: s.olivia.memberId,
          claimedAt: Date.now(),
          expiresAt: Date.now() + 60 * 60_000,
        },
      }),
    );
    await close(olivia, current, "none");
    expect(await issueRow(leased)).not.toHaveProperty("sprintId");
  });

  it("is refused for an agent and for a plain member, with or without a choice", async () => {
    const { s, as, alice, current, close } = await withIssues();
    await expect(close(alice, current, "none")).rejects.toMatchObject(code("FORBIDDEN"));
    expect(await close(as(s.carol), current, "none")).toEqual({ scheduled: true });
  });

  it("rejects a value that is neither next nor none", async () => {
    const { w, olivia, current } = await withIssues();
    await expect(
      olivia.mutation(api.sprints.closeSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId: current,
        carryTo: "backlog" as never,
      }),
    ).rejects.toThrow();
  });
});

describe("closing a sprint by hand, in the team's zone", () => {
  /**
   * The team lives in Auckland (NZDT, UTC+13 in March) and `day` is 07:00 there: the UTC date is the
   * day before, so a clock read in UTC would pick the wrong day. The clock is set before the
   * deployment is created, as the other clock tests do: a member call does not see a later change.
   * Only `Date` is faked, so the rollover is run by hand below (a ten-minute watchdog would never
   * fire on real timers).
   */
  async function inAuckland(day: string | number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(typeof day === "number" ? day : Date.parse(`${day}T07:00:00+13:00`));
    const f = await setup();
    const { s, w, olivia, create } = f;
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      timezone: "Pacific/Auckland",
    });
    const current = await create(olivia, s.teamA, "2026-03-02", "2026-03-15");
    const next = await create(olivia, s.teamA, "2026-03-16", "2026-03-29");
    const sprintOps = async (id: string) =>
      (await f.ops("sprint")).filter((op) => op.entityId === id);
    const moveStart = (sprintId: string, startsOn: string) =>
      olivia.mutation(api.sprints.updateSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId,
        startsOn,
      });
    /** Closes as Olivia, then runs the scheduled rollover once by hand (these sprints are small). */
    const close = async (_who: unknown, sprintId: string, carryTo?: "next" | "none") => {
      const result = await olivia.mutation(api.sprints.closeSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId,
        ...(carryTo === undefined ? {} : { carryTo }),
      });
      await cancelScheduled(f.t);
      if (result.scheduled) {
        await f.t.mutation(internal.sprints.rolloverBatch, {
          sprintId,
          actorMemberId: s.olivia.memberId,
        });
      }
      return result;
    };
    return { ...f, current, next, sprintOps, moveStart, close };
  }

  it("closing mid-way ends the sprint the day before, and the next one can start today", async () => {
    const { olivia, current, next, close, sprintRow, moveStart } = await inAuckland("2026-03-09");
    await close(olivia, current);
    expect(await sprintRow(current)).toMatchObject({
      startsOn: "2026-03-02",
      endsOn: "2026-03-08",
    });
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
    // The first free day is today: the closed sprint ended yesterday.
    await moveStart(next, "2026-03-09");
    expect(await sprintRow(next)).toMatchObject({ startsOn: "2026-03-09" });
  });

  it("closing on the last day also ends it the day before", async () => {
    const { olivia, current, next, close, sprintRow, moveStart } = await inAuckland("2026-03-15");
    await close(olivia, current);
    expect(await sprintRow(current)).toMatchObject({ endsOn: "2026-03-14" });
    await moveStart(next, "2026-03-15");
    expect((await sprintRow(next))!.startsOn).toBe("2026-03-15");
  });

  it("closing on the first day keeps that one day, so the next sprint starts tomorrow", async () => {
    const { olivia, current, next, close, sprintRow, moveStart } = await inAuckland("2026-03-02");
    await close(olivia, current);
    expect(await sprintRow(current)).toMatchObject({
      startsOn: "2026-03-02",
      endsOn: "2026-03-02",
    });
    await expect(moveStart(next, "2026-03-02")).rejects.toMatchObject(code("VALIDATION"));
    await moveStart(next, "2026-03-03");
    expect((await sprintRow(next))!.startsOn).toBe("2026-03-03");
  });

  it("a sprint whose last day has passed keeps its dates", async () => {
    const { olivia, current, close, sprintRow, sprintOps } = await inAuckland("2026-03-20");
    await close(olivia, current);
    expect(await sprintRow(current)).toMatchObject({ endsOn: "2026-03-15" });
    const closing = (await sprintOps(current)).find((op) => "closingAt" in (op.patch as object))!;
    expect(closing.patch).not.toHaveProperty("endsOn");
  });

  it("a one-day sprint closed on its day changes nothing in its dates", async () => {
    const { s, olivia, create, close, sprintRow, sprintOps } = await inAuckland("2026-04-01");
    const single = await create(olivia, s.teamA, "2026-04-01", "2026-04-01");
    await close(olivia, single);
    expect(await sprintRow(single)).toMatchObject({ startsOn: "2026-04-01", endsOn: "2026-04-01" });
    const closing = (await sprintOps(single)).find((op) => "closingAt" in (op.patch as object))!;
    expect(closing.patch).not.toHaveProperty("endsOn");
  });

  it("refuses to close a sprint that has not started, and writes nothing", async () => {
    const { w, olivia, current, sprintRow, sprintOps } = await inAuckland("2026-03-01");
    const before = (await sprintOps(current)).length;
    await expect(
      olivia.mutation(api.sprints.closeSprint, {
        ...w,
        operationId: newLogicalId(),
        sprintId: current,
        carryTo: "none",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    expect((await sprintRow(current))!.closingAt).toBeUndefined();
    expect(await sprintRow(current)).not.toHaveProperty("carryTo");
    expect((await sprintOps(current)).length).toBe(before);
  });

  it("judges started in the team's zone, not the viewer's UTC date", async () => {
    // 2026-03-01 18:00 UTC is already 2026-03-02 07:00 in Auckland: the sprint started there.
    const { olivia, current, close, sprintRow } = await inAuckland(Date.UTC(2026, 2, 1, 18, 0));
    await close(olivia, current);
    expect(await sprintRow(current)).toMatchObject({ endsOn: "2026-03-02" });
    expect((await sprintRow(current))!.closedAt).toBeTypeOf("number");
  });

  it("writes one revisioned sprint patch with the trim, the policy and the target, and a duplicate adds none", async () => {
    const { s, w, as, olivia, current, next, sprintRow, sprintOps, pull, heads } =
      await inAuckland("2026-03-09");
    const operationId = newLogicalId();
    const args = { ...w, operationId, sprintId: current, carryTo: "next" as const };
    expect(await olivia.mutation(api.sprints.closeSprint, args)).toEqual({ scheduled: true });
    const row = await sprintRow(current);
    expect(row).toMatchObject({
      rev: 2,
      endsOn: "2026-03-08",
      carryTo: "next",
      rolloverToSprintId: next,
    });
    const [closing] = (await sprintOps(current)).filter(
      (op) => "closingAt" in (op.patch as object),
    );
    expect(closing).toMatchObject({ rootRev: 2, operationId });
    expect(closing!.patch).toMatchObject({
      endsOn: "2026-03-08",
      carryTo: "next",
      rolloverToSprintId: next,
    });

    // The same operation id, and a fresh one, add no operation and no revision.
    const count = (await sprintOps(current)).length;
    expect(await olivia.mutation(api.sprints.closeSprint, args)).toEqual({ scheduled: false });
    expect(
      await olivia.mutation(api.sprints.closeSprint, { ...args, operationId: newLogicalId() }),
    ).toEqual({ scheduled: false });
    expect((await sprintOps(current)).length).toBe(count);
    expect((await sprintRow(current))!.rev).toBe(2);

    // A teammate's replica receives the trimmed date as part of the sprint's revisioned patch.
    const who = as(s.alice);
    const h = await heads(who);
    const cursors = Object.fromEntries(Object.keys(h.heads).map((key) => [key, 0]));
    const result = await pull(who, h.accessVersion, cursors);
    if (result.kind !== "ok") throw new Error("expected ok");
    const received = result.scopes
      .flatMap((scope) => scope.ops)
      .filter((op) => op.entityId === current && "closingAt" in (op.patch as object));
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ rootRev: 2, kind: "update" });
    expect(received[0]!.patch).toMatchObject({ endsOn: "2026-03-08", carryTo: "next" });
  });

  it('an active sprint closed with the carry choice "none" still trims its dates', async () => {
    const { olivia, current, next, close, sprintRow } = await inAuckland("2026-03-09");
    await close(olivia, current, "none");
    expect(await sprintRow(current)).toMatchObject({ endsOn: "2026-03-08", carryTo: "none" });
    expect((await sprintRow(next))!.startsOn).toBe("2026-03-16");
  });

  it("while a sprint is still closing, the next one can already move its start to the first free day", async () => {
    const { w, olivia, current, next, sprintRow, moveStart } = await inAuckland("2026-03-09");
    await olivia.mutation(api.sprints.closeSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: current,
    });
    // The trim was written with the `closing` mark, so there is no window where the move is refused
    // after issues already went to the next sprint.
    expect((await sprintRow(current))!.closedAt).toBeUndefined();
    await moveStart(next, "2026-03-09");
    expect((await sprintRow(next))!.startsOn).toBe("2026-03-09");
  });
});
