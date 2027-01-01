import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

const code = (c: string) => ({ data: { code: c } });
const ops = (t: TestConvex) => t.run((ctx) => ctx.db.query("operations").collect());

/** A seeded workspace and ready-made callers; `A` and `B` name the two teams. */
async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) => t.withIdentity(p.identity);
  const olivia = as(s.olivia);
  const statuses = async (teamId: string) =>
    await olivia.query(api.statuses.listStatuses, { ...w, teamId });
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
  const update = (who: ReturnType<typeof as>, issueId: string, patch: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, { ...w, operationId: newLogicalId(), issueId, patch });
  return { t, s, w, as, olivia, statuses, create, update };
}

describe("issues", () => {
  it("createIssue and updateIssue validate their input", async () => {
    const { t, s, w, as, olivia, statuses, create, update } = await setup();
    const alice = as(s.alice);
    const bob = as(s.bob);
    const carol = as(s.carol);
    const stA = await statuses(s.teamA);
    const stB = await statuses(s.teamB);
    const bad = async (p: Promise<unknown>, c = "VALIDATION") =>
      await expect(p).rejects.toMatchObject(code(c));

    // A good issue: the title is stored trimmed, new issues start in Backlog with priority 0.
    const made = await create(alice, s.teamA, { title: "  Hello  " });
    const row = (await alice.query(api.issues.getIssueByKey, { ...w, key: made.key }))!;
    expect(row).toMatchObject({
      title: "Hello",
      statusId: stA[0]!.id,
      priority: 0,
      labelIds: [],
      number: made.number,
      key: "RMK-1",
      rev: 1,
      scopeKey: `team:${s.teamA}`,
    });
    expect(row).not.toHaveProperty("_id");

    // Create: every rule.
    await bad(create(alice, s.teamA, { title: "   " }));
    await bad(create(alice, s.teamA, { title: "x".repeat(501) }));
    await bad(create(alice, s.teamA, { priority: 5 }));
    await bad(create(alice, s.teamA, { priority: 1.5 }));
    await bad(create(alice, s.teamA, { estimate: 1.5 }));
    await bad(create(alice, s.teamA, { estimate: -1 }));
    await bad(create(alice, s.teamA, { statusId: stB[0]!.id }));
    await bad(create(alice, s.teamA, { statusId: newLogicalId() }));
    await bad(create(alice, s.teamA, { startDate: "2026-02-30" }));
    await bad(create(alice, s.teamA, { startDate: "2026-2-3" }));
    await bad(create(alice, s.teamA, { startDate: "2026-05-02", dueDate: "2026-05-01" }));
    await bad(create(alice, s.teamA, { sortKey: "" }));
    await bad(create(alice, s.teamA, { sortKey: "a" }));
    await bad(create(alice, s.teamA, { sortKey: "x".repeat(65) }));
    await bad(create(alice, s.teamA, { parentIssueId: newLogicalId() }));
    await bad(create(alice, s.teamA, { assigneeMemberId: newLogicalId() }));
    // Alice's teammate Bob is a valid assignee; Carol (admin, no team) can read it too; a stranger no.
    await create(alice, s.teamA, { assigneeMemberId: s.bob.memberId });
    await create(alice, s.teamA, { assigneeMemberId: s.carol.memberId });
    await bad(create(olivia, s.teamA, { assigneeMemberId: newLogicalId() }));
    // Alice is an active member who is not in team B, so she cannot be assigned there.
    await bad(create(olivia, s.teamB, { assigneeMemberId: s.alice.memberId }));
    await bad(create(alice, s.teamA, { projectId: newLogicalId() }));
    await bad(create(alice, s.teamA, { operationId: "not-a-uuid" }));
    await bad(create(alice, s.teamA, { issueId: "not-a-uuid" }));

    // Create: precedence. Missing team NOT_FOUND, no write access FORBIDDEN (even for an admin).
    await bad(create(alice, newLogicalId()), "NOT_FOUND");
    await bad(create(alice, s.teamB), "FORBIDDEN");
    await bad(create(carol, s.teamB), "FORBIDDEN");
    await bad(create(carol, s.teamB, { title: "" }), "FORBIDDEN");
    // A reused issueId under another operation.
    await bad(create(alice, s.teamA, { issueId: made.issueId }), "CONFLICT");

    // Labels: 25 pass, 26 and duplicates fail, a label outside the issue's team fails.
    const mkLabel = async (scopeKey: string, name: string) =>
      (
        await olivia.mutation(api.labels.createLabel, {
          ...w,
          operationId: newLogicalId(),
          scopeKey,
          name,
          color: "#aabbcc",
        })
      ).labelId;
    const labels: string[] = [];
    for (let i = 0; i < 26; i++) labels.push(await mkLabel("ws", `label ${i}`));
    const teamBLabel = await mkLabel(`team:${s.teamB}`, "only b");
    await create(alice, s.teamA, { labelIds: labels.slice(0, 25) });
    await bad(create(alice, s.teamA, { labelIds: labels }));
    await bad(create(alice, s.teamA, { labelIds: [labels[0], labels[0]] }));
    await bad(create(alice, s.teamA, { labelIds: [teamBLabel] }));
    await bad(create(alice, s.teamA, { labelIds: [newLogicalId()] }));

    // Update: precedence and rules.
    const id = made.issueId;
    await bad(update(alice, id, {}));
    await bad(update(alice, newLogicalId(), { title: "x" }), "NOT_FOUND");
    await bad(update(carol, id, { title: "x" }), "FORBIDDEN");
    await bad(update(bob, id, { title: "" }));
    await bad(update(bob, id, { priority: 9 }));
    await bad(update(bob, id, { estimate: 1.5 }));
    await bad(update(bob, id, { estimate: -1 }));
    await bad(update(bob, id, { statusId: stB[0]!.id }));
    await bad(update(bob, id, { parentIssueId: id }));
    await bad(update(bob, id, { sortKey: "" }));
    await bad(update(bob, id, { labelIds: labels }));
    await bad(update(bob, id, { startDate: "2026-13-01" }));

    // startDate patched after an existing dueDate.
    await update(bob, id, { dueDate: "2026-05-01" });
    await bad(update(bob, id, { startDate: "2026-06-01" }));
    await update(bob, id, { startDate: "2026-04-01" });
    await update(bob, id, { startDate: null, dueDate: null });

    // Clearing and setting optional fields.
    await update(bob, id, { assigneeMemberId: s.alice.memberId, estimate: 3 });
    expect(await alice.query(api.issues.getIssueByKey, { ...w, key: made.key })).toMatchObject({
      assigneeMemberId: s.alice.memberId,
      estimate: 3,
    });
    await update(bob, id, { assigneeMemberId: null, estimate: null });
    const cleared = await alice.query(api.issues.getIssueByKey, { ...w, key: made.key });
    expect(cleared).not.toHaveProperty("assigneeMemberId");
    expect(cleared).not.toHaveProperty("estimate");

    // No-ops write nothing: same values, labelIds as a set; the operation id is then free again.
    await update(bob, id, { labelIds: [labels[1]!, labels[0]!] });
    const noop = newLogicalId();
    const before = (await ops(t)).length;
    const patchSame = { title: "Hello", labelIds: [labels[0]!, labels[1]!], priority: 0 };
    const first = await bob.mutation(api.issues.updateIssue, {
      ...w,
      operationId: noop,
      issueId: id,
      patch: patchSame,
    });
    expect((await ops(t)).length).toBe(before);
    const current = (await alice.query(api.issues.getIssueByKey, { ...w, key: made.key }))!;
    expect(first).toEqual({ rev: current.rev });
    await bob.mutation(api.issues.updateIssue, {
      ...w,
      operationId: noop,
      issueId: id,
      patch: { title: "Changed" },
    });
    expect((await ops(t)).length).toBe(before + 1);

    // Archived issues cannot be updated; archiving twice is a no-op.
    await bob.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: id,
    });
    await bad(update(bob, id, { title: "late" }), "CONFLICT");
    const afterArchive = (await ops(t)).length;
    await bob.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: id,
    });
    expect((await ops(t)).length).toBe(afterArchive);
  });

  it("status category sets completion timestamps", async () => {
    const { s, w, olivia, statuses, create, update } = await setup();
    const st = await statuses(s.teamA);
    const byName = (n: string) => st.find((x) => x.name === n)!.id;
    const read = async (key: string) =>
      (await olivia.query(api.issues.getIssueByKey, { ...w, key }))!;

    // Created already in Done: completedAt is set.
    const done = await create(olivia, s.teamA, { statusId: byName("Done") });
    const createdDone = await read(done.key);
    expect(createdDone.completedAt).toBeTypeOf("number");
    expect(createdDone).not.toHaveProperty("canceledAt");

    // Done to Todo clears it; to Canceled sets canceledAt only; to In Review clears both.
    await update(olivia, done.issueId, { statusId: byName("Todo") });
    expect(await read(done.key)).not.toHaveProperty("completedAt");
    await update(olivia, done.issueId, { statusId: byName("Canceled") });
    const canceled = await read(done.key);
    expect(canceled.canceledAt).toBeTypeOf("number");
    expect(canceled).not.toHaveProperty("completedAt");
    await update(olivia, done.issueId, { statusId: byName("Done") });
    const again = await read(done.key);
    expect(again.completedAt).toBeTypeOf("number");
    expect(again).not.toHaveProperty("canceledAt");
    await update(olivia, done.issueId, { statusId: byName("In Review") });
    const review = await read(done.key);
    expect(review).not.toHaveProperty("completedAt");
    expect(review).not.toHaveProperty("canceledAt");

    const born = await create(olivia, s.teamA, { statusId: byName("Canceled") });
    expect((await read(born.key)).canceledAt).toBeTypeOf("number");
  });

  it("issue mutations write one operation and replay cleanly", async () => {
    const { t, s, w, olivia, statuses, update } = await setup();
    const st = await statuses(s.teamA);
    const rowRev = (table: "statuses" | "labels" | "projects" | "issues", id: string) =>
      t.run(
        async (ctx) =>
          (await ctx.db
            .query(table)
            .withIndex("by_logical_id", (q) => q.eq("id", id))
            .first())!.rev,
      );

    /** Runs the call, then asserts exactly one operation of `kind` with the root's current rev; replays it. */
    const check = async (
      kind: string,
      rootKind: string,
      table: "statuses" | "labels" | "projects" | "issues",
      call: (operationId: string) => Promise<unknown>,
    ) => {
      const before = (await ops(t)).length;
      const operationId = newLogicalId();
      const result = await call(operationId);
      const written = (await ops(t)).slice(before);
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({ kind, rootKind, operationId, source: "app" });
      expect(written[0]!.rootRev).toBe(await rowRev(table, written[0]!.rootId));
      // Replay with different arguments: the first result, nothing written.
      const replayed = await call(operationId);
      expect(replayed).toEqual(result);
      expect((await ops(t)).length).toBe(before + 1);
      return { result, op: written[0]! };
    };

    const status = await check("create", "status", "statuses", (operationId) =>
      olivia.mutation(api.statuses.createStatus, {
        ...w,
        operationId,
        teamId: s.teamA,
        name: "QA",
        category: "review",
      }),
    );
    await check("update", "status", "statuses", (operationId) =>
      olivia.mutation(api.statuses.updateStatus, {
        ...w,
        operationId,
        statusId: (status.result as { statusId: string }).statusId,
        name: "QA2",
      }),
    );
    const label = await check("create", "label", "labels", (operationId) =>
      olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId,
        scopeKey: "ws",
        name: "bug",
        color: "#ff0000",
      }),
    );
    await check("update", "label", "labels", (operationId) =>
      olivia.mutation(api.labels.updateLabel, {
        ...w,
        operationId,
        labelId: (label.result as { labelId: string }).labelId,
        color: "#00ff00",
      }),
    );
    const project = await check("create", "project", "projects", (operationId) =>
      olivia.mutation(api.projects.createProject, {
        ...w,
        operationId,
        scopeKey: `team:${s.teamA}`,
        name: "Launch",
      }),
    );
    expect(project.op.patch).toMatchObject({ name: "Launch", state: "planned" });
    await check("update", "project", "projects", (operationId) =>
      olivia.mutation(api.projects.updateProject, {
        ...w,
        operationId,
        projectId: (project.result as { projectId: string }).projectId,
        state: "started",
        targetDate: "2027-01-31",
        icon: "rocket",
        color: "#3b82f6",
      }),
    );

    const issueId = newLogicalId();
    const issue = await check("create", "issue", "issues", (operationId) =>
      olivia.mutation(api.issues.createIssue, {
        ...w,
        operationId,
        issueId,
        teamId: s.teamA,
        title: "T",
        statusId: st[1]!.id,
        priority: 2,
      }),
    );
    expect(issue.op).toMatchObject({ scopeKey: `team:${s.teamA}`, rootId: issueId, rootRev: 1 });
    expect(issue.op.patch).toMatchObject({ number: 1, title: "T", priority: 2, teamId: s.teamA });
    const upd = await check("update", "issue", "issues", (operationId) =>
      olivia.mutation(api.issues.updateIssue, {
        ...w,
        operationId,
        issueId,
        patch: { priority: 1, projectId: (project.result as { projectId: string }).projectId },
      }),
    );
    expect(upd.result).toEqual({ rev: 2 });
    expect(upd.op.patch).toEqual({
      priority: 1,
      projectId: (project.result as { projectId: string }).projectId,
      updatedBy: { kind: "member", id: s.olivia.memberId },
    });
    // A later update raises the issue to rev 3; the first update's replay still says rev 2.
    await update(olivia, issueId, { priority: 3 });
    // Replaying an update with another patch returns the first result and writes nothing.
    const opsBefore = (await ops(t)).length;
    const again = await olivia.mutation(api.issues.updateIssue, {
      ...w,
      operationId: upd.op.operationId,
      issueId,
      patch: { title: "Different" },
    });
    expect(again).toEqual({ rev: 2 });
    expect((await ops(t)).length).toBe(opsBefore);
    expect((await olivia.query(api.issues.getIssueByKey, { ...w, key: "RMK-1" }))?.title).toBe("T");
    await check("archive", "issue", "issues", (operationId) =>
      olivia.mutation(api.issues.archiveIssue, { ...w, operationId, issueId }),
    );

    expect(issue.op.patch).toMatchObject({
      id: issueId,
      workspaceId: s.workspaceId,
      scopeKey: `team:${s.teamA}`,
      rev: 1,
      createdBy: { kind: "member" },
      number: 1,
    });
    expect(status.op.patch).toMatchObject({ id: status.op.rootId, rev: 1, teamId: s.teamA });
    expect(label.op.patch).toMatchObject({ id: label.op.rootId, rev: 1, name: "bug" });
    expect(project.op.patch).toMatchObject({ id: project.op.rootId, rev: 1, name: "Launch" });

    // The same operationId used by another kind or another root is CONFLICT.
    const reused = newLogicalId();
    await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: reused,
      scopeKey: "ws",
      name: "other",
      color: "#112233",
    });
    await expect(
      olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: reused,
        scopeKey: "ws",
        name: "P",
      }),
    ).rejects.toMatchObject(code("CONFLICT"));
    // An update operation replayed as an archive (another kind of the same root) is CONFLICT.
    await expect(
      olivia.mutation(api.issues.archiveIssue, { ...w, operationId: upd.op.operationId, issueId }),
    ).rejects.toMatchObject(code("CONFLICT"));
    // A fresh update of the now archived issue is CONFLICT too.
    await expect(update(olivia, issueId, { title: "x" })).rejects.toMatchObject(code("CONFLICT"));
  });

  it("a replay never skips the access checks and the error precedence holds", async () => {
    const { t, s, w, as, olivia, create, update } = await setup();
    const alice = as(s.alice);
    const carol = as(s.carol);
    const inB = { operationId: newLogicalId(), issueId: newLogicalId() };
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      ...inB,
      teamId: s.teamB,
      title: "secret",
    });
    const statusOp = newLogicalId();
    await olivia.mutation(api.statuses.createStatus, {
      ...w,
      operationId: statusOp,
      teamId: s.teamB,
      name: "Hidden",
      category: "started",
    });
    const labelOp = newLogicalId();
    await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: labelOp,
      scopeKey: `team:${s.teamB}`,
      name: "hidden",
      color: "#112233",
    });
    const before = (await ops(t)).length;
    const bad = async (p: Promise<unknown>, c: string) =>
      await expect(p).rejects.toMatchObject(code(c));

    // Team B's operation ids give Alice (team A only) nothing, and another scope is CONFLICT.
    await bad(create(alice, s.teamB, inB), "FORBIDDEN");
    await bad(create(alice, s.teamA, inB), "CONFLICT");
    await bad(
      alice.mutation(api.statuses.createStatus, {
        ...w,
        operationId: statusOp,
        teamId: s.teamB,
        name: "Hidden",
        category: "started",
      }),
      "FORBIDDEN",
    );
    await bad(
      olivia.mutation(api.statuses.createStatus, {
        ...w,
        operationId: statusOp,
        teamId: s.teamA,
        name: "Hidden",
        category: "started",
      }),
      "CONFLICT",
    );
    await bad(
      olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: labelOp,
        scopeKey: `team:${s.teamA}`,
        name: "hidden",
        color: "#112233",
      }),
      "CONFLICT",
    );
    expect((await ops(t)).length).toBe(before);

    // Losing the team: replaying an old operation is NOT_FOUND, not the stored result.
    const mine = { operationId: newLogicalId(), issueId: newLogicalId() };
    await create(alice, s.teamA, mine);
    const edit = newLogicalId();
    await alice.mutation(api.issues.updateIssue, {
      ...w,
      operationId: edit,
      issueId: mine.issueId,
      patch: { title: "edited" },
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });
    await bad(create(alice, s.teamA, mine), "FORBIDDEN");
    await bad(
      alice.mutation(api.issues.updateIssue, {
        ...w,
        operationId: edit,
        issueId: mine.issueId,
        patch: { title: "edited" },
      }),
      "NOT_FOUND",
    );

    // Precedence: NOT_FOUND, then FORBIDDEN, then VALIDATION (a bad id never hides them).
    await bad(create(carol, s.teamB, { operationId: "bad", issueId: "bad" }), "FORBIDDEN");
    await bad(update(alice, inB.issueId, { title: "x" }), "NOT_FOUND");
    await bad(
      alice.mutation(api.issues.updateIssue, {
        ...w,
        operationId: "bad",
        issueId: inB.issueId,
        patch: { title: "x" },
      }),
      "NOT_FOUND",
    );
    await bad(update(alice, "bad", { title: "x" }), "NOT_FOUND");
    await bad(
      alice.mutation(api.issues.archiveIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: "bad",
      }),
      "NOT_FOUND",
    );
  });

  it("scopes writes: FORBIDDEN to readers, NOT_FOUND once the team is lost", async () => {
    const { t, s, w, as, olivia, create, update } = await setup();
    const alice = as(s.alice);
    const carol = as(s.carol);
    const made = await create(alice, s.teamA);
    const inB = await create(olivia, s.teamB);

    // Carol (admin, not in B) reads B's issues but cannot write them.
    await expect(update(carol, inB.issueId, { title: "x" })).rejects.toMatchObject(
      code("FORBIDDEN"),
    );
    await expect(
      carol.mutation(api.issues.archiveIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: inB.issueId,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    // Alice cannot even see them.
    await expect(update(alice, inB.issueId, { title: "x" })).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
    await expect(
      alice.query(api.issues.listTeamIssues, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      alice.query(api.issues.listTeamIssues, { ...w, teamId: newLogicalId() }),
    ).rejects.toMatchObject(code("NOT_FOUND"));

    // Losing the team: NOT_FOUND, nothing written.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });
    const before = (await ops(t)).length;
    await expect(update(alice, made.issueId, { title: "x" })).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
    expect((await ops(t)).length).toBe(before);
    expect(await alice.query(api.issues.getIssueByKey, { ...w, key: made.key })).toBeNull();
  });

  it("lists issues in order, hides archived ones and reads the activity", async () => {
    const { s, w, as, olivia, create, update } = await setup();
    const bob = as(s.bob);
    const first = await create(bob, s.teamA, { title: "first" });
    const second = await create(bob, s.teamA, { title: "second" });
    const third = await create(bob, s.teamA, { title: "third", sortKey: "Zz" });
    const list = async (includeArchived?: boolean) =>
      (
        await olivia.query(api.issues.listTeamIssues, { ...w, teamId: s.teamA, includeArchived })
      ).map((i) => i.title);
    // "Zz" sorts before the generated keys that follow it.
    expect(await list()).toEqual(["third", "first", "second"]);

    await update(bob, first.issueId, { sortKey: "a1" });
    expect(await list()).toEqual(["third", "first", "second"]);
    await bob.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: second.issueId,
    });
    expect(await list()).toEqual(["third", "first"]);
    expect(await list(true)).toEqual(["third", "first", "second"]);
    const archived = await olivia.query(api.issues.getIssueByKey, { ...w, key: second.key });
    expect(archived?.archivedAt).toBeTypeOf("number");
    expect(await olivia.query(api.issues.getIssueByKey, { ...w, key: "rmk-1" })).toBeNull();
    expect(await olivia.query(api.issues.getIssueByKey, { ...w, key: "RMK-01" })).toBeNull();
    expect(await olivia.query(api.issues.getIssueByKey, { ...w, key: "ABC-1" })).toBeNull();
    expect(await olivia.query(api.issues.getIssueByKey, { ...w, key: "RMK-999" })).toBeNull();
    expect(third.number).toBe(3);

    // Activity: newest first, with the actor's name; a removed member shows as "Former member".
    await update(bob, first.issueId, { title: "first!" });
    const activity = await olivia.query(api.issues.listIssueActivity, {
      ...w,
      issueId: first.issueId,
    });
    expect(activity.map((a) => a.kind)).toEqual(["update", "update", "create"]);
    expect(activity[0]!.actor).toEqual({ kind: "member", id: s.bob.memberId, name: "Bob" });
    expect(activity[0]!.patch).toEqual({
      title: "first!",
      updatedBy: { kind: "member", id: s.bob.memberId },
    });
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.bob.memberId });
    const later = await olivia.query(api.issues.listIssueActivity, {
      ...w,
      issueId: first.issueId,
    });
    expect(later[0]!.actor.name).toBe("Former member");
    await expect(
      as(s.alice).query(api.issues.listIssueActivity, {
        ...w,
        issueId: (await create(olivia, s.teamB)).issueId,
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("stores a project's icon and color, on create and on update", async () => {
    const { s, w, as } = await setup();
    const alice = as(s.alice);
    const { projectId } = await alice.mutation(api.projects.createProject, {
      ...w,
      operationId: newLogicalId(),
      scopeKey: `team:${s.teamA}`,
      name: "Launch",
      icon: "rocket",
      color: "#3b82f6",
    });
    const read = async () =>
      (await alice.query(api.projects.listProjects, w)).find((row) => row.id === projectId);
    expect(await read()).toMatchObject({ icon: "rocket", color: "#3b82f6" });
    const update = (patch: { icon?: string; color?: string }) =>
      alice.mutation(api.projects.updateProject, {
        ...w,
        operationId: newLogicalId(),
        projectId,
        ...patch,
      });
    await update({ icon: "book" });
    expect(await read()).toMatchObject({ icon: "book", color: "#3b82f6", rev: 2 });
    await expect(update({ icon: "unicorn" })).rejects.toMatchObject(code("VALIDATION"));
    await expect(update({ color: "blue" })).rejects.toMatchObject(code("VALIDATION"));
  });

  it("labels and projects follow the write rules of their scope", async () => {
    const { s, w, as, olivia } = await setup();
    const alice = as(s.alice);
    const carol = as(s.carol);
    const label = (who: typeof olivia, scopeKey: string, name = "x", color = "#abcdef") =>
      who.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
        color,
      });
    const project = (who: typeof olivia, scopeKey: string, name = "p") =>
      who.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey,
        name,
      });

    // Labels: ws needs an admin; a team scope an admin or the lead.
    await expect(label(alice, "ws")).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(label(alice, `team:${s.teamA}`)).rejects.toMatchObject(code("FORBIDDEN"));
    await label(carol, `team:${s.teamB}`, "admin label");
    await label(olivia, `team:${s.teamA}`, "lead label");
    await expect(label(olivia, "user:x")).rejects.toMatchObject(code("VALIDATION"));
    await expect(label(olivia, `team:${newLogicalId()}`)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(label(olivia, "ws", "bad", "red")).rejects.toMatchObject(code("VALIDATION"));
    await expect(label(olivia, "ws", "Lead Label ".trim())).resolves.toBeDefined();
    await expect(label(olivia, `team:${s.teamA}`, "LEAD label")).rejects.toMatchObject(
      code("VALIDATION"),
    );

    // Projects: ws needs an admin; a team scope needs team membership (an admin outside the team is refused).
    await expect(project(alice, "ws")).rejects.toMatchObject(code("FORBIDDEN"));
    await project(alice, `team:${s.teamA}`, "alice's");
    await expect(project(carol, `team:${s.teamB}`)).rejects.toMatchObject(code("FORBIDDEN"));
    await project(carol, "ws", "company-wide");
    await expect(project(alice, `team:${s.teamB}`)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      alice.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: `team:${s.teamA}`,
        name: "dated",
        startDate: "2027-02-01",
        targetDate: "2027-01-01",
      }),
    ).rejects.toMatchObject(code("VALIDATION"));

    for (const look of [{ icon: "unicorn" }, { color: "blue" }]) {
      await expect(
        alice.mutation(api.projects.createProject, {
          ...w,
          operationId: newLogicalId(),
          scopeKey: `team:${s.teamA}`,
          name: "looks",
          ...look,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }

    // Alice sees ws and team A rows only.
    const visible = (await alice.query(api.projects.listProjects, w)).map((p) => p.name).sort();
    expect(visible).toEqual(["alice's", "company-wide"]);
    const visibleLabels = (await alice.query(api.labels.listLabels, w)).map((l) => l.name).sort();
    expect(visibleLabels).toEqual(["Lead Label", "lead label"].sort());
  });
});
