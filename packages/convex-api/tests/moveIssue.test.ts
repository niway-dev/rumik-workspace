import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

type Setup = Awaited<ReturnType<typeof feedSetup>>;
type Person = Setup["s"]["olivia"];

function moverFor(x: Setup) {
  return (person: Person) =>
    (issueId: string, toTeamId: string, operationId: string = newLogicalId()) =>
      x.as(person).mutation(api.issues.moveIssue, { ...x.w, operationId, issueId, toTeamId });
}

const issueRow = (x: Setup, id: string) =>
  x.t.run((ctx) =>
    ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );

const patchRow = (x: Setup, id: string, patch: Record<string, unknown>) =>
  x.t.run(async (ctx) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first();
    await ctx.db.patch(row!._id, patch);
  });

async function labelIn(x: Setup, scopeKey: string, name: string) {
  return (
    await x.olivia.mutation(api.labels.createLabel, {
      ...x.w,
      operationId: newLogicalId(),
      scopeKey,
      name,
      color: "#112233",
    })
  ).labelId;
}

async function projectIn(x: Setup, scopeKey: string, name: string) {
  return (
    await x.olivia.mutation(api.projects.createProject, {
      ...x.w,
      operationId: newLogicalId(),
      scopeKey,
      name,
    })
  ).projectId;
}

describe("moveIssue (AC7): identity, constant writes, feed", () => {
  it("keeps the key and the id, writes a constant number of rows and splits the feed by scope", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations, heads, pull, fetchRoot, as, bootstrapAll } = x;
    const move = moverFor(x)(s.olivia);
    const scopeA = `team:${s.teamA}`;
    const scopeB = `team:${s.teamB}`;

    // Two issues with a body, one with five comments and one with none.
    const withBody = async (comments: number) => {
      const id = await issue(olivia, s.teamA, { title: `with ${comments} comments` });
      await olivia.mutation(api.bodies.saveBody, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: id,
        baseRev: 0,
        content: { type: "doc", content: [{ type: "paragraph" }] },
      });
      for (let i = 0; i < comments; i++) {
        await olivia.mutation(api.comments.addComment, {
          ...w,
          operationId: newLogicalId(),
          rootKind: "issue",
          rootId: id,
          body: `comment ${i}`,
        });
      }
      return id;
    };
    const quiet = await withBody(0);
    const busy = await withBody(5);

    const aliceHeads = await heads(as(s.alice));
    const bobHeads = await heads(as(s.bob));
    const before = await issueRow(x, busy);
    const keyBefore = (await olivia.query(api.issues.listTeamIssues, { ...w, teamId: s.teamA }))
      .filter((row) => row.id === busy)
      .map((row) => row.key)[0];
    const commentsBefore = await x.t.run((ctx) => ctx.db.query("comments").collect());

    const written = async (issueId: string) => {
      const opsBefore = (await operations()).length;
      await move(issueId, s.teamB);
      return (await operations()).length - opsBefore;
    };
    // exit + enter + the body pointer, whatever the issue holds.
    expect(await written(quiet)).toBe(3);
    expect(await written(busy)).toBe(3);
    expect(await x.t.run((ctx) => ctx.db.query("comments").collect())).toEqual(commentsBefore);

    const after = (await issueRow(x, busy))!;
    expect(after).toMatchObject({ id: busy, number: before!.number, teamId: s.teamB });
    const found = await olivia.query(api.issues.getIssueByKey, { ...w, key: keyBefore! });
    expect(found).toMatchObject({ id: busy, teamId: s.teamB, key: keyBefore });

    // A reader of A only loses it, through an exit naming A.
    const alicePull = await pull(as(s.alice), aliceHeads.accessVersion, { ...aliceHeads.heads });
    if (alicePull.kind !== "ok") throw new Error("unreachable");
    const aliceOps = alicePull.scopes
      .flatMap((scope) => scope.ops)
      .filter((o) => o.rootId === busy);
    expect(aliceOps.map((op) => [op.kind, op.scopeKey, op.fromScopeKey])).toEqual([
      ["exit", scopeA, scopeA],
    ]);
    expect(await fetchRoot(as(s.alice), "issue", busy)).toEqual({ kind: "gone" });

    // A reader of both gets the exit and the enter, each in its own scope's feed (they arrive in
    // either order on the client; `exitEnterOrder` covers that side).
    const bobPull = await pull(as(s.bob), bobHeads.accessVersion, { ...bobHeads.heads });
    if (bobPull.kind !== "ok") throw new Error("unreachable");
    const bobOps = bobPull.scopes.flatMap((scope) => scope.ops).filter((o) => o.rootId === busy);
    expect(
      bobOps
        .map((op) => [op.kind, op.scopeKey, op.fromScopeKey])
        .sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    ).toEqual(
      [
        ["enter", scopeB, scopeA],
        ["exit", scopeA, scopeA],
        ["pointer", scopeB, undefined],
      ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    );
    expect(await fetchRoot(as(s.bob), "issue", busy)).toMatchObject({
      kind: "ok",
      row: { id: busy, scopeKey: scopeB },
    });

    // The enter patch is the bootstrap row, a cleared field is null, and `move` names the change.
    const enter = (await operations()).find((op) => op.kind === "enter" && op.rootId === busy)!;
    const boot = (await bootstrapAll(olivia, scopeB)).rows.find((e) => e.row.id === busy)!;
    const { move: summary, ...enterRow } = enter.patch as Record<string, unknown>;
    expect(enterRow).toEqual(boot.row);
    expect(summary).toMatchObject({
      fromTeam: { id: s.teamA, name: "Team A" },
      toTeam: { id: s.teamB, name: "Team B" },
    });
  });

  it("is idempotent by operation id and refuses reusing it elsewhere", async () => {
    const x = await feedSetup();
    const { s, issue, olivia, operations } = x;
    const move = moverFor(x)(s.olivia);
    const one = await issue(olivia, s.teamA);
    const two = await issue(olivia, s.teamA);
    const operationId = newLogicalId();

    const first = await move(one, s.teamB, operationId);
    const opsAfterFirst = (await operations()).length;
    const rev = (await issueRow(x, one))!.rev;
    expect(await move(one, s.teamB, operationId)).toEqual(first);
    expect((await operations()).length).toBe(opsAfterFirst);
    expect((await issueRow(x, one))!.rev).toBe(rev);

    await expect(move(two, s.teamB, operationId)).rejects.toMatchObject(code("CONFLICT"));
    await expect(move(one, s.teamA, newLogicalId())).resolves.toMatchObject({ teamId: s.teamA });
    await expect(move(one, s.teamB, "not-a-uuid")).rejects.toMatchObject(code("VALIDATION"));
  });
});

describe("moveIssue (AC8): mapping, clearing, activity", () => {
  it("maps status and labels, drops sprint and project, appends at the end and names it all in the activity", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue } = x;
    const move = moverFor(x)(s.olivia);
    const scopeA = `team:${s.teamA}`;
    const scopeB = `team:${s.teamB}`;

    // B gets a `started` status that sorts before its default "In Progress".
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
    const statusesA = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    const inProgressA = statusesA.find((st) => st.category === "started")!;

    const wsLabel = await labelIn(x, "ws", "everywhere");
    const aMatched = await labelIn(x, scopeA, "Bug");
    const aOrphan = await labelIn(x, scopeA, "only A");
    const bMatched = await labelIn(x, scopeB, "bug"); // same name, any case
    const wsProject = await projectIn(x, "ws", "ws project");
    const aProject = await projectIn(x, scopeA, "A project");
    const parent = await issue(olivia, s.teamA, { title: "parent" });
    const lastInB = await issue(olivia, s.teamB, { title: "last in B" });
    const moved = await issue(olivia, s.teamA, {
      title: "movable",
      statusId: inProgressA.id,
      assigneeMemberId: s.alice.memberId,
      labelIds: [wsLabel, aMatched, aOrphan],
      projectId: aProject,
      parentIssueId: parent,
      priority: 2,
    });
    const sprintId = newLogicalId();
    await patchRow(x, moved, { sprintId });
    const before = (await issueRow(x, moved))!;
    const lastBefore = (await issueRow(x, lastInB))!;

    await move(moved, s.teamB);

    const after = (await issueRow(x, moved))!;
    expect(after).toMatchObject({
      id: moved,
      number: before.number,
      teamId: s.teamB,
      scopeKey: scopeB,
      rev: before.rev + 1,
      priority: 2,
      title: "movable",
      statusId: doing.statusId, // the lowest-position `started` status of B
      parentIssueId: parent, // a parent may live in another team
    });
    expect(after.labelIds.sort()).toEqual([wsLabel, bMatched].sort());
    expect(after.assigneeMemberId).toBeUndefined(); // Alice is not in B
    expect(after.projectId).toBeUndefined(); // A's project goes
    expect(after.sprintId).toBeUndefined();
    expect(after.sortKey > lastBefore.sortKey).toBe(true); // the end of B, not A's key

    // A workspace project stays.
    const keeps = await issue(olivia, s.teamA, { title: "keeps ws project", projectId: wsProject });
    await move(keeps, s.teamB);
    expect((await issueRow(x, keeps))!.projectId).toBe(wsProject);

    // The activity of a reader of B names every change without reading team A's rows.
    const activity = await x
      .as(s.bob)
      .query(api.issues.listIssueActivity, { ...w, issueId: moved });
    const entry = activity.find((a) => a.kind === "move")!;
    expect(entry.actor.name).toBe("Olivia");
    expect(entry.patch).toEqual({
      fromTeam: { id: s.teamA, name: "Team A" },
      toTeam: { id: s.teamB, name: "Team B" },
      status: {
        from: { id: inProgressA.id, name: inProgressA.name },
        to: { id: doing.statusId, name: "Doing" },
      },
      labels: {
        mapped: [{ from: { id: aMatched, name: "Bug" }, to: { id: bMatched, name: "bug" } }],
        dropped: [{ id: aOrphan, name: "only A" }],
      },
      project: { dropped: { id: aProject, name: "A project" } },
      sprint: { dropped: { id: sprintId } },
      assignee: { dropped: { id: s.alice.memberId, name: "Alice" } },
    });
  });

  it("falls back to the destination default status and clears completion", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, t, operations } = x;
    const move = moverFor(x)(s.olivia);
    const statusesA = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    const statusesB = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamB });
    const doneA = statusesA.find((st) => st.category === "completed")!;
    const moved = await issue(olivia, s.teamA, { statusId: doneA.id });
    expect((await issueRow(x, moved))!.completedAt).toBeTypeOf("number");
    await t.run(async (ctx) => {
      // Team B loses its completed status: there is nothing of the same category to map to.
      const done = await ctx.db
        .query("statuses")
        .withIndex("by_logical_id", (q) =>
          q.eq("id", statusesB.find((st) => st.category === "completed")!.id),
        )
        .first();
      await ctx.db.delete(done!._id);
    });
    const team = await t.run((ctx) =>
      ctx.db
        .query("teams")
        .withIndex("by_logical_id", (q) => q.eq("id", s.teamB))
        .first(),
    );

    await move(moved, s.teamB);

    const after = (await issueRow(x, moved))!;
    expect(after.statusId).toBe(team!.defaultStatusId);
    expect(after.completedAt).toBeUndefined();
    const enter = (await operations()).find((op) => op.kind === "enter" && op.rootId === moved)!;
    expect(enter.patch).toMatchObject({ completedAt: null, statusId: team!.defaultStatusId });
  });

  it("keeps the completion of a status that stays completed", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue } = x;
    const statusesA = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    const moved = await issue(olivia, s.teamA, {
      statusId: statusesA.find((st) => st.category === "completed")!.id,
    });
    const completedAt = (await issueRow(x, moved))!.completedAt;
    await moverFor(x)(s.olivia)(moved, s.teamB);
    expect((await issueRow(x, moved))!.completedAt).toBe(completedAt);
  });

  it("decides who keeps the assignee", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue } = x;
    const move = moverFor(x)(s.olivia);
    const assigned = (memberId: string) =>
      issue(olivia, s.teamA, { title: `for ${memberId}`, assigneeMemberId: memberId });
    // An admin outside B and a member of A and B keep it; a member of A only loses it.
    const forCarol = await assigned(s.carol.memberId);
    const forBob = await assigned(s.bob.memberId);
    const forAlice = await assigned(s.alice.memberId);
    for (const id of [forCarol, forBob, forAlice]) await move(id, s.teamB);
    expect((await issueRow(x, forCarol))!.assigneeMemberId).toBe(s.carol.memberId);
    expect((await issueRow(x, forBob))!.assigneeMemberId).toBe(s.bob.memberId);
    expect((await issueRow(x, forAlice))!.assigneeMemberId).toBeUndefined();

    // A suspended member of both loses it too.
    const forSuspended = await assigned(s.bob.memberId);
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    await move(forSuspended, s.teamB);
    expect((await issueRow(x, forSuspended))!.assigneeMemberId).toBeUndefined();
  });
});

describe("moveIssue (AC8): who may move and when", () => {
  it("refuses a mover who is not a member of both teams, and writes nothing", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations } = x;
    const inA = await issue(olivia, s.teamA, { title: "in A" });
    const inB = await issue(olivia, s.teamB, { title: "in B" });
    const before = (await issueRow(x, inA))!;
    const opsBefore = (await operations()).length;
    const as = moverFor(x);

    // Alice is in A only; Carol is an admin who reads everything but is in neither team.
    await expect(as(s.alice)(inA, s.teamB)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(as(s.carol)(inA, s.teamB)).rejects.toMatchObject(code("FORBIDDEN"));
    // Bob is in both, but Alice cannot even read B's issue.
    await expect(as(s.alice)(inB, s.teamA)).rejects.toMatchObject(code("NOT_FOUND"));
    // Missing rows: no issue, no team.
    await expect(as(s.olivia)(newLogicalId(), s.teamB)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(as(s.olivia)(inA, newLogicalId())).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(as(s.olivia)(inA, "garbage")).rejects.toMatchObject(code("NOT_FOUND"));
    // The same team.
    await expect(as(s.olivia)(inA, s.teamA)).rejects.toMatchObject(code("VALIDATION"));
    expect((await operations()).length).toBe(opsBefore);
    expect(await issueRow(x, inA)).toEqual(before);

    // Writing the destination is not enough: Carol joins B and still cannot write A.
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.carol.memberId,
    });
    await expect(as(s.carol)(inA, s.teamB)).rejects.toMatchObject({
      data: { code: "FORBIDDEN", message: "No write access to this team" },
    });
    // Once she joins A too, she moves it.
    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.carol.memberId,
    });
    await expect(as(s.carol)(inA, s.teamB)).resolves.toMatchObject({ teamId: s.teamB });
  });

  it("refuses an archived issue", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue, operations } = x;
    const archived = await issue(olivia, s.teamA);
    await olivia.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: archived,
    });
    const opsBefore = (await operations()).length;
    await expect(moverFor(x)(s.olivia)(archived, s.teamB)).rejects.toMatchObject(code("CONFLICT"));
    expect((await operations()).length).toBe(opsBefore);
    expect((await issueRow(x, archived))!.teamId).toBe(s.teamA);
  });

  it("refuses an issue while a lease holder is unexpired and clears an expired one", async () => {
    const x = await feedSetup();
    const { s, olivia, issue, operations } = x;
    const move = moverFor(x)(s.olivia);
    const leased = await issue(olivia, s.teamA, { title: "leased" });
    const leaseId = newLogicalId();
    const holder = (expiresAt: number) => ({
      agentId: newLogicalId(),
      agentName: "Builder",
      onBehalfOfMemberId: s.olivia.memberId,
      claimedAt: Date.now() - 120_000,
      expiresAt,
    });
    const now = Date.now();
    await x.t.run((ctx) =>
      ctx.db.insert("issueLeases", {
        id: leaseId,
        workspaceId: s.workspaceId,
        scopeKey: `team:${s.teamA}`,
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        issueId: leased,
        holder: holder(now + 60_000),
        tokenHash: "hash",
      }),
    );
    const patchLease = (fields: Record<string, unknown>) =>
      x.t.run(async (ctx) => {
        const row = await ctx.db
          .query("issueLeases")
          .withIndex("by_logical_id", (q) => q.eq("id", leaseId))
          .first();
        await ctx.db.patch(row!._id, fields);
      });
    const before = (await issueRow(x, leased))!;
    const opsBefore = (await operations()).length;

    await expect(move(leased, s.teamB)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "leased" },
    });
    expect((await operations()).length).toBe(opsBefore);
    expect(await issueRow(x, leased)).toEqual(before);

    // The lease runs out: the move goes through, archives the row and tells the client.
    await patchLease({ holder: holder(Date.now() - 1_000) });
    await move(leased, s.teamB);
    expect((await issueRow(x, leased))!.teamId).toBe(s.teamB);
    const lease = (await x.t.run((ctx) => ctx.db.query("issueLeases").collect()))[0]!;
    expect(lease.archivedAt).toBeDefined();
    expect(lease.holder).toBeUndefined();
    expect(lease.tokenHash).toBeUndefined();
    const enter = (await operations()).find((op) => op.kind === "enter" && op.rootId === leased)!;
    expect(enter.patch).toMatchObject({ move: { lease: { expired: true } } });
    expect(JSON.stringify(enter.patch)).not.toContain("tokenHash");
  });
});

describe("moveIssue: activity history", () => {
  it("orders history by the issue's rev across scopes whose seq counters differ", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue } = x;
    // Team A's log runs far ahead of team B's, so a per-scope seq would sort A's old entries first.
    for (let i = 0; i < 6; i++) await issue(olivia, s.teamA, { title: `filler ${i}` });
    const id = await issue(olivia, s.teamA, { title: "wanderer" });
    const rename = (title: string) =>
      olivia.mutation(api.issues.updateIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: id,
        patch: { title },
      });
    await rename("in A");
    await moverFor(x)(s.olivia)(id, s.teamB);
    await rename("in B");

    const activity = await olivia.query(api.issues.listIssueActivity, { ...w, issueId: id });
    expect(activity.map((entry) => entry.kind)).toEqual(["update", "move", "update", "create"]);
    expect(activity.map((entry) => entry.rev)).toEqual([4, 3, 2, 1]);
    const [last, , , first] = activity;
    expect(first!.seq).toBeGreaterThan(last!.seq); // the counters really diverged
  });

  it("names a removed assignee as a former member", async () => {
    const x = await feedSetup();
    const { s, w, olivia, issue } = x;
    const id = await issue(olivia, s.teamA, { assigneeMemberId: s.alice.memberId });
    await olivia.mutation(api.members.removeMember, { ...w, memberId: s.alice.memberId });
    await moverFor(x)(s.olivia)(id, s.teamB);
    const activity = await olivia.query(api.issues.listIssueActivity, { ...w, issueId: id });
    expect(activity[0]!.patch).toMatchObject({
      assignee: { dropped: { id: s.alice.memberId, name: "Former member" } },
    });
  });
});
