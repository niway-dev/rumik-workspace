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
  const close = async (who: ReturnType<typeof as>, sprintId: string) => {
    const result = await who.mutation(api.sprints.closeSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId,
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
        model.authorizeCloseSprint(ctx as never, access, {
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
