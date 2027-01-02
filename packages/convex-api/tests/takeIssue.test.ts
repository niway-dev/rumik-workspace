import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import type { Access } from "../convex/lib/guard";
import * as issuesModel from "../convex/model/issues";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { code } from "./feed";
import { newTest, seedWorkspace } from "./helpers";

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) => t.withIdentity(p.identity);
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const bob = as(s.bob);
  const carol = as(s.carol);
  const create = (
    who: ReturnType<typeof as>,
    teamId: string,
    extra: Record<string, unknown> = {},
  ) =>
    who.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId,
      title: "An issue",
      ...extra,
    });
  const take = (
    who: ReturnType<typeof as>,
    issueId: string,
    extra: { operationId?: string; sprintId?: string } = {},
  ) =>
    who.mutation(api.issues.takeIssue, {
      ...w,
      operationId: extra.operationId ?? newLogicalId(),
      issueId,
      ...(extra.sprintId === undefined ? {} : { sprintId: extra.sprintId }),
    });
  const update = (who: ReturnType<typeof as>, issueId: string, patch: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, { ...w, operationId: newLogicalId(), issueId, patch });
  const issueRow = (id: string) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first();
      if (row === null) throw new Error("missing issue");
      return row;
    });
  const ops = (rootId: string, kind?: string) =>
    t.run(async (ctx) => {
      const rows = (await ctx.db.query("operations").collect()).filter(
        (op) => op.rootId === rootId && (kind === undefined || op.kind === kind),
      );
      return rows;
    });
  const sprint = async (teamId: string, startsOn: string, endsOn: string) =>
    (
      await olivia.mutation(api.sprints.createSprint, {
        ...w,
        operationId: newLogicalId(),
        teamId,
        startsOn,
        endsOn,
      })
    ).sprintId;
  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    create,
    take,
    update,
    issueRow,
    ops,
    sprint,
  };
}

describe("issues.takeIssue", () => {
  it("assigns an unassigned issue at the server's time, with the sprint, and no self notification", async () => {
    const x = await setup();
    const sp = await x.sprint(x.s.teamA, "2026-12-14", "2026-12-27");
    const made = await x.create(x.olivia, x.s.teamA);
    const before = Date.now();
    const result = await x.take(x.alice, made.issueId, { sprintId: sp });
    const after = Date.now();
    expect(result).toEqual({ taken: true });
    const row = await x.issueRow(made.issueId);
    expect(row.assigneeMemberId).toBe(x.s.alice.memberId);
    expect(row.sprintId).toBe(sp);
    expect(row.takenAt).toBeGreaterThanOrEqual(before);
    expect(row.takenAt).toBeLessThanOrEqual(after);
    expect(row.takenAt).toBe(row.updatedAt);
    expect(row.updatedBy).toEqual({ kind: "member", id: x.s.alice.memberId });
    const [op] = await x.ops(made.issueId, "update");
    expect(op?.patch).toEqual({
      assigneeMemberId: x.s.alice.memberId,
      sprintId: sp,
      takenAt: row.takenAt,
      updatedBy: { kind: "member", id: x.s.alice.memberId },
    });
    const notifications = await x.t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notifications.filter((n) => n.kind === "assigned")).toEqual([]);
  });

  it("two members take one issue: the second loses and the row keeps the first", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    expect(await x.take(x.alice, made.issueId)).toEqual({ taken: true });
    const afterFirst = await x.issueRow(made.issueId);
    expect(await x.take(x.bob, made.issueId)).toEqual({
      taken: false,
      assigneeMemberId: x.s.alice.memberId,
    });
    const afterSecond = await x.issueRow(made.issueId);
    expect(afterSecond.assigneeMemberId).toBe(x.s.alice.memberId);
    expect(afterSecond.rev).toBe(afterFirst.rev);
    expect(afterSecond.takenAt).toBe(afterFirst.takenAt);
    expect((await x.ops(made.issueId, "update")).length).toBe(1);
  });

  it("taking my own issue returns taken with no write", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    await x.take(x.alice, made.issueId);
    const before = await x.issueRow(made.issueId);
    const opCount = (await x.ops(made.issueId)).length;
    expect(await x.take(x.alice, made.issueId)).toEqual({ taken: true });
    const after = await x.issueRow(made.issueId);
    expect(after.rev).toBe(before.rev);
    expect(after.takenAt).toBe(before.takenAt);
    expect((await x.ops(made.issueId)).length).toBe(opCount);
  });

  it("replays an operationId with the same answer and writes nothing", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    const operationId = newLogicalId();
    expect(await x.take(x.alice, made.issueId, { operationId })).toEqual({ taken: true });
    const before = await x.issueRow(made.issueId);
    const opCount = (await x.ops(made.issueId)).length;
    expect(await x.take(x.alice, made.issueId, { operationId })).toEqual({ taken: true });
    expect(await x.take(x.bob, made.issueId, { operationId })).toEqual({
      taken: false,
      assigneeMemberId: x.s.alice.memberId,
    });
    const after = await x.issueRow(made.issueId);
    expect(after.rev).toBe(before.rev);
    expect(after.takenAt).toBe(before.takenAt);
    expect((await x.ops(made.issueId)).length).toBe(opCount);
    const other = await x.create(x.olivia, x.s.teamA);
    await expect(x.take(x.alice, other.issueId, { operationId })).rejects.toMatchObject(
      code("CONFLICT"),
    );
  });

  it("does not replay an ordinary update's operationId as a Take", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    const operationId = newLogicalId();
    await x.alice.mutation(api.issues.updateIssue, {
      ...x.w,
      operationId,
      issueId: made.issueId,
      patch: { title: "Renamed" },
    });
    const before = await x.issueRow(made.issueId);
    const opCount = (await x.ops(made.issueId)).length;
    await expect(x.take(x.alice, made.issueId, { operationId })).rejects.toMatchObject(
      code("CONFLICT"),
    );
    const after = await x.issueRow(made.issueId);
    expect(after.assigneeMemberId).toBeUndefined();
    expect(after.rev).toBe(before.rev);
    expect((await x.ops(made.issueId)).length).toBe(opCount);
  });

  it("hides updatedBy and takenAt from activity while keeping them in the stored patch", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    await x.take(x.alice, made.issueId);
    const [stored] = await x.ops(made.issueId, "update");
    expect(stored?.patch).toMatchObject({
      assigneeMemberId: x.s.alice.memberId,
      takenAt: expect.any(Number),
      updatedBy: { kind: "member", id: x.s.alice.memberId },
    });
    const activity = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId: made.issueId,
    });
    const update = activity.find((entry) => entry.kind === "update");
    expect(update?.patch).toEqual({ assigneeMemberId: x.s.alice.memberId });
  });

  it("gives updateIssue's errors for archived, trashed, missing and forbidden issues", async () => {
    const x = await setup();
    const archived = await x.create(x.olivia, x.s.teamA);
    await x.alice.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: archived.issueId,
    });
    await expect(x.take(x.alice, archived.issueId)).rejects.toMatchObject(code("CONFLICT"));

    const trashed = await x.create(x.olivia, x.s.teamA);
    await x.alice.mutation(api.issues.deleteIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [trashed.issueId],
    });
    await expect(x.take(x.alice, trashed.issueId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "deleted" },
    });

    await expect(x.take(x.alice, newLogicalId())).rejects.toMatchObject(code("NOT_FOUND"));

    const inB = await x.create(x.olivia, x.s.teamB);
    // Alice cannot read team B, so the guarded read hides the row: NOT_FOUND, as updateIssue gives.
    await expect(x.take(x.alice, inB.issueId)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(x.update(x.alice, inB.issueId, { title: "x" })).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
    // Carol is an admin in no team: she reads team B but cannot write in it.
    await expect(x.take(x.carol, inB.issueId)).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("refuses an invalid sprint and writes nothing", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    const closedSprint = await x.sprint(x.s.teamA, "2026-11-01", "2026-11-14");
    await x.olivia.mutation(api.sprints.closeSprint, {
      ...x.w,
      operationId: newLogicalId(),
      sprintId: closedSprint,
    });
    const before = await x.issueRow(made.issueId);
    await expect(x.take(x.alice, made.issueId, { sprintId: closedSprint })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    const inB = await x.sprint(x.s.teamB, "2026-12-14", "2026-12-27");
    await expect(x.take(x.alice, made.issueId, { sprintId: inB })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    expect((await x.issueRow(made.issueId)).rev).toBe(before.rev);
  });

  it("refuses an agent caller (agents use leases)", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      teamIds: [x.s.teamA],
      scopes: ["read", "drafts:write", "lease"],
    });
    await runAsAgent(x.t, agent.keyHash, async (ctx) => {
      const access = (ctx as unknown as { access: Access }).access;
      await expect(
        issuesModel.takeIssue(ctx as never, access, {
          operationId: newLogicalId(),
          issueId: made.issueId,
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
    });
    expect((await x.issueRow(made.issueId)).assigneeMemberId).toBeUndefined();
  });

  it("clears takenAt whenever the assignee changes outside Take, and keeps it on other edits", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    await x.take(x.alice, made.issueId);
    const taken = await x.issueRow(made.issueId);
    expect(taken.takenAt).toBeTypeOf("number");

    await x.update(x.bob, made.issueId, { title: "Renamed" });
    expect((await x.issueRow(made.issueId)).takenAt).toBe(taken.takenAt);

    await x.update(x.bob, made.issueId, { assigneeMemberId: x.s.bob.memberId });
    const reassigned = await x.issueRow(made.issueId);
    expect(reassigned).not.toHaveProperty("takenAt");
    expect(reassigned.assigneeMemberId).toBe(x.s.bob.memberId);
    expect(reassigned.updatedBy).toEqual({ kind: "member", id: x.s.bob.memberId });
    const lastOp = (await x.ops(made.issueId, "update")).at(-1)!;
    expect(lastOp.patch).toMatchObject({ assigneeMemberId: x.s.bob.memberId, takenAt: null });

    await x.update(x.bob, made.issueId, { assigneeMemberId: null });
    expect(await x.take(x.alice, made.issueId)).toEqual({ taken: true });
    const retaken = await x.issueRow(made.issueId);
    expect(retaken.takenAt).toBeTypeOf("number");
    expect(retaken.takenAt).not.toBe(taken.takenAt);

    await x.olivia.mutation(api.issues.updateIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [made.issueId],
      patch: { assigneeMemberId: x.s.bob.memberId },
    });
    expect(await x.issueRow(made.issueId)).not.toHaveProperty("takenAt");
  });

  it("records no takenAt clear when the issue had no stored takenAt", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    await x.update(x.bob, made.issueId, { assigneeMemberId: x.s.alice.memberId });
    expect(await x.issueRow(made.issueId)).not.toHaveProperty("takenAt");
    const op = (await x.ops(made.issueId, "update")).at(-1)!;
    expect(op.patch).toEqual({
      assigneeMemberId: x.s.alice.memberId,
      updatedBy: { kind: "member", id: x.s.bob.memberId },
    });
  });

  it("a move that keeps the assignee keeps takenAt; a move that drops them clears it", async () => {
    const x = await setup();
    const kept = await x.create(x.olivia, x.s.teamA);
    const dropped = await x.create(x.olivia, x.s.teamA);
    await x.take(x.bob, kept.issueId);
    await x.take(x.alice, dropped.issueId);
    const keptTaken = (await x.issueRow(kept.issueId)).takenAt;
    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: kept.issueId,
      toTeamId: x.s.teamB,
    });
    const keptAfter = await x.issueRow(kept.issueId);
    expect(keptAfter.assigneeMemberId).toBe(x.s.bob.memberId);
    expect(keptAfter.takenAt).toBe(keptTaken);

    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: dropped.issueId,
      toTeamId: x.s.teamB,
    });
    const droppedAfter = await x.issueRow(dropped.issueId);
    expect(droppedAfter.assigneeMemberId).toBeUndefined();
    expect(droppedAfter).not.toHaveProperty("takenAt");
    const enter = (await x.ops(dropped.issueId, "enter")).at(-1)!;
    expect(enter.patch).toMatchObject({
      assigneeMemberId: null,
      takenAt: null,
      updatedBy: { kind: "member", id: x.s.olivia.memberId },
    });
  });
});

describe("updatedBy on every issue write", () => {
  it("create, single update and archive record the actor in the row and the operation patch", async () => {
    const x = await setup();
    const made = await x.create(x.alice, x.s.teamA);
    const created = await x.issueRow(made.issueId);
    expect(created.updatedBy).toEqual({ kind: "member", id: x.s.alice.memberId });
    const createOp = await x.ops(made.issueId, "create");
    expect(createOp[0]?.patch).toMatchObject({
      updatedBy: { kind: "member", id: x.s.alice.memberId },
    });

    await x.update(x.bob, made.issueId, { title: "Bob edited" });
    const updated = await x.issueRow(made.issueId);
    expect(updated.updatedBy).toEqual({ kind: "member", id: x.s.bob.memberId });
    const updateOp = (await x.ops(made.issueId, "update")).at(-1)!;
    expect(updateOp.patch).toMatchObject({
      title: "Bob edited",
      updatedBy: { kind: "member", id: x.s.bob.memberId },
    });

    await x.alice.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: made.issueId,
    });
    const archived = await x.issueRow(made.issueId);
    expect(archived.updatedBy).toEqual({ kind: "member", id: x.s.alice.memberId });
    const archiveOp = (await x.ops(made.issueId, "archive")).at(-1)!;
    expect(archiveOp.patch).toMatchObject({
      updatedBy: { kind: "member", id: x.s.alice.memberId },
    });
  });

  it("bulk updates record the actor on each row and each operation patch", async () => {
    const x = await setup();
    const first = await x.create(x.olivia, x.s.teamA);
    const second = await x.create(x.olivia, x.s.teamA);
    await x.alice.mutation(api.issues.updateIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [first.issueId, second.issueId],
      patch: { priority: 2 },
    });
    for (const id of [first.issueId, second.issueId]) {
      expect((await x.issueRow(id)).updatedBy).toEqual({
        kind: "member",
        id: x.s.alice.memberId,
      });
      const op = (await x.ops(id, "update")).at(-1)!;
      expect(op.patch).toMatchObject({
        priority: 2,
        updatedBy: { kind: "member", id: x.s.alice.memberId },
      });
    }
  });

  it("a move records the actor in the row and the enter patch", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: made.issueId,
      toTeamId: x.s.teamB,
    });
    expect((await x.issueRow(made.issueId)).updatedBy).toEqual({
      kind: "member",
      id: x.s.olivia.memberId,
    });
    const enter = (await x.ops(made.issueId, "enter")).at(-1)!;
    expect(enter.patch).toMatchObject({
      updatedBy: { kind: "member", id: x.s.olivia.memberId },
    });
  });

  it("an agent write records the agent actor in the row and the operation patch", async () => {
    const x = await setup();
    const made = await x.create(x.olivia, x.s.teamA);
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      teamIds: [x.s.teamA],
      scopes: ["read", "drafts:write", "lease"],
    });
    const operationId = newLogicalId();
    await runAsAgent(x.t, agent.keyHash, async (ctx) => {
      const access = (ctx as unknown as { access: Access }).access;
      await issuesModel.updateIssue(ctx as never, access, {
        operationId,
        issueId: made.issueId,
        patch: { priority: 2 },
      });
    });
    expect((await x.issueRow(made.issueId)).updatedBy).toEqual({
      kind: "agent",
      id: agent.agentId,
    });
    const [op] = await x.ops(made.issueId, "update");
    expect(op?.patch).toMatchObject({
      priority: 2,
      updatedBy: { kind: "agent", id: agent.agentId },
    });
  });
});
