import { newLogicalId, OPERATION_KINDS } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { buildGuardedCtx } from "../convex/lib/guard";
import { verifiedIdentityFrom } from "../convex/lib/identity";
import { ROOT_KINDS } from "../convex/lib/rootKinds";
import { changeRootScope } from "../convex/model/sync";
import { code, feedSetup } from "./feed";
import { identityFor } from "./helpers";

type Setup = Awaited<ReturnType<typeof feedSetup>>;

/** `changeRootScope` has no public mutation: it runs inside `t.run` with a guarded ctx. */
function moveAs(x: Setup, person: { identity: ReturnType<typeof identityFor> }) {
  return (rootId: string, toScopeKey: string, rootKind = "issue") =>
    x.t.run(async (ctx) => {
      const g = await buildGuardedCtx(
        ctx,
        verifiedIdentityFrom(person.identity as never),
        x.s.workspaceId,
      );
      return await changeRootScope(g, g.access, {
        rootKind: rootKind as "issue",
        rootId,
        toScopeKey,
      });
    });
}

const issueRow = (x: Setup, id: string) =>
  x.t.run((ctx) =>
    ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );

describe("changeRootScope", () => {
  it("changeRootScope writes exit then enter", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations, fetchRoot, as, heads, pull, bootstrapAll } = x;
    const scopeA = `team:${s.teamA}`;
    const scopeB = `team:${s.teamB}`;
    const label = async (scopeKey: string, name: string) =>
      (
        await olivia.mutation(api.labels.createLabel, {
          ...w,
          operationId: newLogicalId(),
          scopeKey,
          name,
          color: "#112233",
        })
      ).labelId;
    const project = async (scopeKey: string, name: string) =>
      (
        await olivia.mutation(api.projects.createProject, {
          ...w,
          operationId: newLogicalId(),
          scopeKey,
          name,
        })
      ).projectId;
    const statuses = (teamId: string) => olivia.query(api.statuses.listStatuses, { ...w, teamId });

    // Team B gets a `started` status that sorts before its default "In Progress".
    const doing = await olivia.mutation(api.statuses.createStatus, {
      ...w,
      operationId: newLogicalId(),
      teamId: s.teamB,
      name: "Doing",
      category: "started",
    });
    await olivia.mutation(api.statuses.updateStatus, {
      ...w,
      operationId: newLogicalId(),
      statusId: doing.statusId,
      position: -1,
    });
    const inProgressA = (await statuses(s.teamA)).find((st) => st.category === "started")!;

    const wsLabel = await label("ws", "everywhere");
    const aLabel = await label(scopeA, "only A");
    const wsProject = await project("ws", "ws project");
    void wsProject;
    const aProject = await project(scopeA, "A project");
    const parent = await issue(olivia, s.teamA, { title: "parent" });
    const moved = await issue(olivia, s.teamA, {
      title: "movable",
      statusId: inProgressA.id,
      assigneeMemberId: s.alice.memberId,
      labelIds: [wsLabel, aLabel],
      projectId: aProject,
      parentIssueId: parent,
      priority: 2,
    });
    const inB = await issue(olivia, s.teamB, { title: "in B" });
    const before = (await issueRow(x, moved))!;
    const move = moveAs(x, s.olivia);

    // Everyone's cursors before the move, to read what each reader receives.
    const aliceHeads = await heads(as(s.alice));
    const bobHeads = await heads(as(s.bob));

    // Refusals write nothing: a missing root, an unreadable one, a read-only one, bad destinations.
    const opsBefore = (await operations()).length;
    await expect(move(newLogicalId(), scopeB)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(moveAs(x, s.alice)(inB, scopeA)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(moveAs(x, s.carol)(moved, scopeB)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(moveAs(x, s.alice)(moved, scopeB)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(move(moved, "ws")).rejects.toMatchObject(code("VALIDATION"));
    await expect(move(moved, `user:${s.olivia.memberId}`)).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(move(moved, "garbage")).rejects.toMatchObject(code("VALIDATION"));
    await expect(move(moved, scopeA)).rejects.toMatchObject(code("VALIDATION"));
    await expect(move(moved, `team:${newLogicalId()}`)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(move(moved, scopeB, "label")).rejects.toMatchObject(code("VALIDATION"));
    expect((await operations()).length).toBe(opsBefore);
    expect(await issueRow(x, moved)).toEqual(before);

    // The move: Olivia leads A and B, so she writes both.
    const result = await move(moved, scopeB);
    expect(result).toEqual({ fromScopeKey: scopeA, rev: before.rev + 1 });

    const after = (await issueRow(x, moved))!;
    expect(after).toMatchObject({
      id: moved,
      teamId: s.teamB,
      scopeKey: scopeB,
      rev: before.rev + 1,
      sortKey: before.sortKey,
      priority: 2,
      title: "movable",
      statusId: doing.statusId, // the lowest-position `started` status of B
      labelIds: [wsLabel], // the workspace label stays, A's label is gone
    });
    expect(after.assigneeMemberId).toBeUndefined(); // Alice is not in B
    expect(after.projectId).toBeUndefined(); // A's project
    expect(after.parentIssueId).toBeUndefined(); // the parent is in A
    expect(after.completedAt).toBeUndefined();

    const written = (await operations()).slice(opsBefore);
    expect(written).toHaveLength(2);
    const [exit, enter] = written;
    expect(exit).toMatchObject({
      kind: "exit",
      scopeKey: scopeA,
      fromScopeKey: scopeA,
      rootKind: "issue",
      rootId: moved,
      rootRev: after.rev,
      entityKind: "issue",
      entityId: moved,
      patch: {},
    });
    expect(enter).toMatchObject({
      kind: "enter",
      scopeKey: scopeB,
      fromScopeKey: scopeA,
      rootKind: "issue",
      rootId: moved,
      rootRev: after.rev,
      entityKind: "issue",
      entityId: moved,
    });
    expect(enter!.seq).toBeGreaterThan(0);

    // The enter patch is the bootstrap row; the fields the move cleared ride as null.
    const boot = (await bootstrapAll(olivia, scopeB)).rows.find((entry) => entry.row.id === moved)!;
    expect(boot.table).toBe("issues");
    expect(enter!.patch).toEqual({
      ...boot.row,
      assigneeMemberId: null,
      projectId: null,
      parentIssueId: null,
    });

    // Readers of the old scope get the exit, readers of the new one the enter; Bob reads both.
    const cursorsOf = (h: typeof aliceHeads) => ({ ...h.heads });
    const alicePull = await pull(as(s.alice), aliceHeads.accessVersion, cursorsOf(aliceHeads));
    if (alicePull.kind !== "ok") throw new Error("unreachable");
    const aliceOps = alicePull.scopes
      .flatMap((scope) => scope.ops)
      .filter((op) => op.rootId === moved);
    expect(aliceOps.map((op) => op.kind)).toEqual(["exit"]);
    const bobPull = await pull(as(s.bob), bobHeads.accessVersion, cursorsOf(bobHeads));
    if (bobPull.kind !== "ok") throw new Error("unreachable");
    const bobOps = bobPull.scopes.flatMap((scope) => scope.ops).filter((op) => op.rootId === moved);
    expect(bobOps.map((op) => [op.kind, op.scopeKey, op.fromScopeKey])).toEqual([
      ["exit", scopeA, scopeA],
      ["enter", scopeB, scopeA],
    ]);

    // `fetchRoot`: gone for a reader of the old scope only, ok for a reader of the new one.
    expect(await fetchRoot(as(s.alice), "issue", moved)).toEqual({ kind: "gone" });
    const bobFetch = await fetchRoot(as(s.bob), "issue", moved);
    expect(bobFetch).toMatchObject({ kind: "ok", row: { id: moved, scopeKey: scopeB } });
    expect((await fetchRoot(olivia, "issue", moved)).kind).toBe("ok");

    // Writing the destination is not enough: Carol (admin) joins B, still reads A without writing it.
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.carol.memberId,
    });
    const stuckInA = await issue(olivia, s.teamA, { title: "stays in A" });
    const stuckBefore = (await issueRow(x, stuckInA))!;
    // The message proves the explicit check fired, not the row-level rule that would also refuse the patch.
    await expect(moveAs(x, s.carol)(stuckInA, scopeB)).rejects.toMatchObject({
      data: { code: "FORBIDDEN", message: "No write access to this team" },
    });
    expect(await issueRow(x, stuckInA)).toEqual(stuckBefore);

    // Precedence: FORBIDDEN beats VALIDATION, so a non-writer learns nothing from a malformed target.
    await expect(moveAs(x, s.carol)(stuckInA, "ws")).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(moveAs(x, s.olivia)(stuckInA, "ws")).rejects.toMatchObject(code("VALIDATION"));
  });

  it("changeRootScope keeps what fits and falls back to the destination default status", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations, bootstrapAll } = x;
    const scopeB = `team:${s.teamB}`;
    const statusesA = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    const statusesB = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamB });
    const doneA = statusesA.find((st) => st.category === "completed")!;
    const bProject = (
      await olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: scopeB,
        name: "B project",
      })
    ).projectId;
    const parentInB = await issue(olivia, s.teamB, { title: "parent in B" });
    const moved = await issue(olivia, s.teamA, {
      title: "done one",
      statusId: doneA.id,
      assigneeMemberId: s.bob.memberId, // in A and B
      parentIssueId: parentInB,
    });
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", moved))
        .first();
      await ctx.db.patch(row!._id, { projectId: bProject });
      // Team B loses its completed status, so there is no status of the same category to map to.
      const done = await ctx.db
        .query("statuses")
        .withIndex("by_logical_id", (q) =>
          q.eq("id", statusesB.find((st) => st.category === "completed")!.id),
        )
        .first();
      await ctx.db.delete(done!._id);
    });
    const before = (await issueRow(x, moved))!;
    expect(before.completedAt).toBeTypeOf("number");
    const team = await x.t.run((ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first(),
    );
    const opsBefore = (await operations()).length;

    await moveAs(x, s.olivia)(moved, scopeB);

    const after = (await issueRow(x, moved))!;
    expect(after.statusId).toBe(team!.defaultStatusId);
    expect(after.completedAt).toBeUndefined();
    expect(after.canceledAt).toBeUndefined();
    expect(after).toMatchObject({
      assigneeMemberId: s.bob.memberId,
      parentIssueId: parentInB,
      projectId: bProject,
    });
    const enter = (await operations()).slice(opsBefore)[1]!;
    expect(enter.kind).toBe("enter");
    expect(enter.patch).toMatchObject({ completedAt: null, statusId: team!.defaultStatusId });
    expect(enter.patch).not.toHaveProperty("assigneeMemberId", null);
    const boot = (await bootstrapAll(olivia, scopeB)).rows.find((entry) => entry.row.id === moved)!;
    expect({ ...(enter.patch as object), completedAt: undefined }).toEqual({
      ...boot.row,
      completedAt: undefined,
    });
  });

  it("changeRootScope refuses an archived issue and decides who keeps the assignee", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations } = x;
    const scopeB = `team:${s.teamB}`;

    const archived = await issue(olivia, s.teamA, { title: "archived" });
    await olivia.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: archived,
    });
    const opsBefore = (await operations()).length;
    await expect(moveAs(x, s.olivia)(archived, scopeB)).rejects.toMatchObject(code("CONFLICT"));
    expect((await operations()).length).toBe(opsBefore);
    expect((await issueRow(x, archived))!.scopeKey).toBe(`team:${s.teamA}`);

    // A nonexistent destination is NOT_FOUND even for a caller who cannot write the source.
    await expect(
      moveAs(x, s.carol)(await issue(olivia, s.teamA), `team:${newLogicalId()}`),
    ).rejects.toMatchObject(code("NOT_FOUND"));

    // Who keeps the assignee: an admin who is not in B (kept), a member of A and B (kept),
    // a member of A only (cleared), and a member of both who has been suspended (cleared).
    const assigned = async (memberId: string) =>
      issue(olivia, s.teamA, { title: `for ${memberId}`, assigneeMemberId: memberId });
    const forCarol = await assigned(s.carol.memberId);
    const forBob = await assigned(s.bob.memberId);
    const forAlice = await assigned(s.alice.memberId);
    for (const id of [forCarol, forBob, forAlice]) await moveAs(x, s.olivia)(id, scopeB);
    expect((await issueRow(x, forCarol))!.assigneeMemberId).toBe(s.carol.memberId);
    expect((await issueRow(x, forBob))!.assigneeMemberId).toBe(s.bob.memberId);
    expect((await issueRow(x, forAlice))!.assigneeMemberId).toBeUndefined();

    const forSuspended = await assigned(s.bob.memberId);
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    await moveAs(x, s.olivia)(forSuspended, scopeB);
    expect((await issueRow(x, forSuspended))!.assigneeMemberId).toBeUndefined();
  });
});

/** Fields a client needs to build a row from its `create` operation alone. */
const REQUIRED_CREATE_FIELDS: Record<string, string[]> = {
  team: ["name", "key", "updatedAt"],
  teamMember: ["teamId", "memberId", "role", "updatedAt"],
  member: ["displayName", "role", "status"],
  status: ["teamId", "name", "category", "position"],
  label: ["name", "color"],
  project: ["name", "state"],
  issue: ["teamId", "title", "statusId", "number", "priority"],
  changeset: ["status"],
};

describe("rootKinds and operations", () => {
  it("every operation names a registered root", async () => {
    const x = await feedSetup();
    const { t, s, w, as, olivia } = x;
    const alice = as(s.alice);
    const carol = as(s.carol);
    const id = () => newLogicalId();

    await olivia.mutation(api.workspaces.updateWorkspace, { ...w, name: "Renamed" });
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });

    const { token } = await olivia.mutation(api.invitations.createInvitation, {
      ...w,
      email: "new@x.test",
      role: "member",
      teamIds: [s.teamA],
    });
    await t
      .withIdentity(identityFor("new@x.test"))
      .mutation(api.invitations.acceptInvitation, { token });

    const { requestId } = await carol.mutation(api.joinRequests.requestToJoinTeam, {
      ...w,
      teamId: s.teamB,
    });
    await olivia.mutation(api.joinRequests.decideJoinRequest, { ...w, requestId, approve: true });

    await olivia.mutation(api.teams.updateTeam, { ...w, teamId: s.teamA, name: "Team A2" });
    await olivia.mutation(api.teams.setTeamMemberRole, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
      role: "lead",
    });
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.alice.memberId,
    });

    const status = await olivia.mutation(api.statuses.createStatus, {
      ...w,
      operationId: id(),
      teamId: s.teamB,
      name: "Extra",
      category: "started",
    });
    await olivia.mutation(api.statuses.updateStatus, {
      ...w,
      operationId: id(),
      statusId: status.statusId,
      name: "Extra 2",
    });
    await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: id(),
      scopeKey: "ws",
      name: "l",
      color: "#000000",
    });
    await olivia.mutation(api.projects.createProject, {
      ...w,
      operationId: id(),
      scopeKey: "ws",
      name: "p",
    });

    const issueId = id();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: id(),
      issueId,
      teamId: s.teamA,
      title: "i",
    });
    await olivia.mutation(api.issues.updateIssue, {
      ...w,
      operationId: id(),
      issueId,
      patch: { title: "j" },
    });
    const archived = id();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: id(),
      issueId: archived,
      teamId: s.teamA,
      title: "to archive",
    });
    await olivia.mutation(api.issues.archiveIssue, { ...w, operationId: id(), issueId: archived });

    const changesetId = id();
    await olivia.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: id(),
      changesetId,
      name: "c",
    });
    const targetId = id();
    await olivia.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: id(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "issue",
        targetId,
        targetScopeKey: `team:${s.teamA}`,
        patch: { issueId: targetId, teamId: s.teamA, title: "from changeset" },
      },
    });
    await olivia.mutation(api.changesets.publishChangeset, {
      ...w,
      operationId: id(),
      changesetId,
    });

    await moveAs(x, s.olivia)(issueId, `team:${s.teamB}`);
    void alice;

    const ops = await t.run((ctx) => ctx.db.query("operations").collect());
    const rootKinds = Object.keys(ROOT_KINDS);
    expect(ops.length).toBeGreaterThan(30);
    for (const op of ops) {
      expect(rootKinds, `${op.kind} ${op.entityKind}`).toContain(op.rootKind);
      expect(typeof op.rootRev, `${op.kind} ${op.rootKind} has no rootRev`).toBe("number");
      expect(OPERATION_KINDS as readonly string[]).toContain(op.kind);
      // A create carries the full logical row, never less (and never a private member field).
      if (op.kind === "create") {
        expect(op.patch, `${op.rootKind} create`).toMatchObject({
          id: op.entityId,
          workspaceId: s.workspaceId,
          scopeKey: op.scopeKey,
          rev: 1,
        });
        expect(op.patch).toHaveProperty("createdAt");
        expect(op.patch).toHaveProperty("createdBy");
      }
      // No email address and no user id (`test|<email>` in these fixtures), whatever the domain.
      expect(JSON.stringify(op.patch), `${op.rootKind} ${op.kind} leaks`).not.toMatch(/@|test\|/);
      if (op.kind === "create") {
        const required = REQUIRED_CREATE_FIELDS[op.rootKind] ?? [];
        for (const field of required) {
          expect(op.patch, `${op.rootKind} create lacks ${field}`).toHaveProperty(field);
        }
      }
    }
    // Every kind of root this workflow touches is covered by at least one operation.
    const seen = new Set(ops.map((op) => op.rootKind));
    for (const kind of [
      "member",
      "team",
      "teamMember",
      "status",
      "label",
      "project",
      "issue",
      "changeset",
      "workspace",
    ]) {
      expect([...seen], kind).toContain(kind);
    }
    expect(ops.filter((op) => op.kind === "exit")).toHaveLength(1);
    expect(ops.filter((op) => op.kind === "enter")).toHaveLength(1);
  });
});
