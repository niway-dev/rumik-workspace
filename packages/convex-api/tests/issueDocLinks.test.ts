import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { feedSetup } from "./feed";

async function setup() {
  const x = await feedSetup();
  presenceTest.register(x.t);
  prosemirrorSyncTest.register(x.t);
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const bob = as(s.bob);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;

  const makeDoc = async (who: typeof olivia, scopeKey: string, title = "Doc") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    return docId;
  };
  const createIssue = (who: typeof olivia, teamId: string, extra: Record<string, unknown> = {}) =>
    x.issue(who, teamId, extra);
  const updateIssue = (who: typeof olivia, issueId: string, patch: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, { ...op(), issueId, patch });
  const issueRow = (issueId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  const linksOf = (issueId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("issueDocLinks")
        .withIndex("by_ws_issue", (q) => q.eq("workspaceId", s.workspaceId).eq("issueId", issueId))
        .collect(),
    );
  const allLinks = () => x.t.run((ctx) => ctx.db.query("issueDocLinks").collect());
  const expectLinksMatch = async (issueId: string) => {
    const issue = await issueRow(issueId);
    const links = await linksOf(issueId);
    const docIds = issue?.docIds ?? [];
    expect(links).toHaveLength(docIds.length);
    expect(new Set(links.map((row) => row.docId))).toEqual(new Set(docIds));
    for (const row of links) expect(row.workspaceId).toBe(s.workspaceId);
  };
  const lastUpdateOp = async (issueId: string) => {
    const ops = (await x.operations()).filter(
      (row) => row.rootId === issueId && row.kind === "update",
    );
    return ops.at(-1);
  };
  const issueOps = async (issueId: string) =>
    (await x.operations()).filter((row) => row.rootId === issueId);
  const grant = (docId: string, granteeTeamId: string) =>
    alice.mutation(api.docGrants.grantToTeam, {
      ...op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role: "view",
    });

  return {
    ...x,
    olivia,
    alice,
    bob,
    op,
    scopeA,
    scopeB,
    makeDoc,
    createIssue,
    updateIssue,
    issueRow,
    linksOf,
    allLinks,
    expectLinksMatch,
    lastUpdateOp,
    issueOps,
    grant,
  };
}

const invalidDocIds = { data: { code: "VALIDATION", field: "docIds" } };

describe("create and update with docIds", () => {
  it("create keeps order, removes duplicates, validates and stores an empty list as undefined", async () => {
    const x = await setup();
    const d1 = await x.makeDoc(x.olivia, x.scopeA);
    const d2 = await x.makeDoc(x.olivia, "ws");
    const other = await x.makeDoc(x.olivia, x.scopeB);
    const privateDoc = await x.makeDoc(x.alice, `user:${x.s.alice.memberId}`);

    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [d2, d1, d2] });
    expect((await x.issueRow(issueId))?.docIds).toEqual([d2, d1]);
    await x.expectLinksMatch(issueId);
    const createOp = (await x.issueOps(issueId)).find((row) => row.kind === "create")!;
    expect((createOp.patch as Record<string, unknown>).docIds).toEqual([d2, d1]);

    const empty = await x.createIssue(x.alice, x.s.teamA, { docIds: [] });
    expect(await x.issueRow(empty)).not.toHaveProperty("docIds");
    expect(await x.linksOf(empty)).toEqual([]);

    await expect(x.createIssue(x.alice, x.s.teamA, { docIds: [other] })).rejects.toMatchObject(
      invalidDocIds,
    );
    await expect(
      x.createIssue(x.alice, x.s.teamA, { docIds: [newLogicalId()] }),
    ).rejects.toMatchObject(invalidDocIds);
    await expect(x.createIssue(x.alice, x.s.teamA, { docIds: [privateDoc] })).rejects.toMatchObject(
      invalidDocIds,
    );
    await expect(
      x.createIssue(x.alice, x.s.teamA, {
        docIds: Array.from({ length: 21 }, () => newLogicalId()),
      }),
    ).rejects.toMatchObject(invalidDocIds);
    await expect(
      x.createIssue(x.alice, x.s.teamA, { specDocId: d1, docIds: [d2, d1] }),
    ).rejects.toMatchObject(invalidDocIds);
  });

  it("update replaces the list, counts order, clears with [] and writes no operation on a no-op", async () => {
    const x = await setup();
    const d1 = await x.makeDoc(x.olivia, x.scopeA);
    const d2 = await x.makeDoc(x.olivia, x.scopeA);
    const other = await x.makeDoc(x.olivia, x.scopeB);
    const issueId = await x.createIssue(x.alice, x.s.teamA);

    await x.updateIssue(x.alice, issueId, { docIds: [d2, d1, d2] });
    expect((await x.issueRow(issueId))?.docIds).toEqual([d2, d1]);
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({ docIds: [d2, d1] });
    await x.expectLinksMatch(issueId);

    const before = (await x.issueRow(issueId))!.rev;
    const opsBefore = (await x.issueOps(issueId)).length;
    await x.updateIssue(x.alice, issueId, { docIds: [d2, d1] });
    expect((await x.issueRow(issueId))?.rev).toBe(before);
    expect((await x.issueOps(issueId)).length).toBe(opsBefore);

    await x.updateIssue(x.alice, issueId, { docIds: [d1, d2] });
    expect((await x.issueRow(issueId))?.docIds).toEqual([d1, d2]);
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({ docIds: [d1, d2] });

    await x.updateIssue(x.alice, issueId, { docIds: [] });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({ docIds: null });
    expect(await x.linksOf(issueId)).toEqual([]);

    const cleared = (await x.issueRow(issueId))!.rev;
    const clearedOps = (await x.issueOps(issueId)).length;
    await x.updateIssue(x.alice, issueId, { docIds: [] });
    expect((await x.issueRow(issueId))?.rev).toBe(cleared);
    expect((await x.issueOps(issueId)).length).toBe(clearedOps);

    await expect(x.updateIssue(x.alice, issueId, { docIds: [other] })).rejects.toMatchObject(
      invalidDocIds,
    );
    await expect(
      x.updateIssue(x.alice, issueId, {
        docIds: Array.from({ length: 21 }, () => newLogicalId()),
      }),
    ).rejects.toMatchObject(invalidDocIds);
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");

    await x.updateIssue(x.alice, issueId, { docIds: [d1] });
    await expect(
      x.updateIssue(x.alice, issueId, { specDocId: d2, docIds: [d2] }),
    ).rejects.toMatchObject(invalidDocIds);
    expect((await x.issueRow(issueId))?.specDocId).toBeUndefined();
    expect((await x.issueRow(issueId))?.docIds).toEqual([d1]);

    await x.updateIssue(x.alice, issueId, { specDocId: d2, docIds: [] });
    expect(await x.issueRow(issueId)).toMatchObject({ specDocId: d2 });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({
      specDocId: d2,
      docIds: null,
    });
    await x.expectLinksMatch(issueId);
  });

  it("an old specDocId-only patch takes the id out of docIds; a docIds-only patch drops the spec id from the list", async () => {
    const x = await setup();
    const d1 = await x.makeDoc(x.olivia, x.scopeA);
    const d2 = await x.makeDoc(x.olivia, x.scopeA);
    const d3 = await x.makeDoc(x.olivia, x.scopeA);
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [d1, d2] });

    await x.updateIssue(x.alice, issueId, { specDocId: d1 });
    expect(await x.issueRow(issueId)).toMatchObject({ specDocId: d1, docIds: [d2] });
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({
      specDocId: d1,
      docIds: [d2],
    });
    await x.expectLinksMatch(issueId);

    await x.updateIssue(x.alice, issueId, { specDocId: d2 });
    expect(await x.issueRow(issueId)).toMatchObject({ specDocId: d2 });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect((await x.lastUpdateOp(issueId))?.patch).toMatchObject({
      specDocId: d2,
      docIds: null,
    });
    expect(await x.linksOf(issueId)).toEqual([]);

    const withSpec = await x.createIssue(x.alice, x.s.teamA, { specDocId: d1, docIds: [d2] });
    await x.updateIssue(x.alice, withSpec, { docIds: [d2, d1, d3] });
    expect(await x.issueRow(withSpec)).toMatchObject({ specDocId: d1, docIds: [d2, d3] });
    expect((await x.lastUpdateOp(withSpec))?.patch).toMatchObject({ docIds: [d2, d3] });
    await x.expectLinksMatch(withSpec);

    await x.updateIssue(x.alice, withSpec, { docIds: [d1] });
    expect((await x.issueRow(withSpec))?.specDocId).toBe(d1);
    expect(await x.issueRow(withSpec)).not.toHaveProperty("docIds");
    expect((await x.lastUpdateOp(withSpec))?.patch).toMatchObject({ docIds: null });
    expect(await x.linksOf(withSpec)).toEqual([]);

    const specOnly = await x.createIssue(x.alice, x.s.teamA, { specDocId: d1 });
    const rev = (await x.issueRow(specOnly))!.rev;
    const ops = (await x.issueOps(specOnly)).length;
    await x.updateIssue(x.alice, specOnly, { docIds: [d1] });
    expect((await x.issueRow(specOnly))?.rev).toBe(rev);
    expect((await x.issueOps(specOnly)).length).toBe(ops);
  });

  it("draft create and update normalize when published", async () => {
    const x = await setup();
    const d1 = await x.makeDoc(x.olivia, x.scopeA);
    const d2 = await x.makeDoc(x.olivia, x.scopeA);
    const newChangeset = async () => {
      const changesetId = newLogicalId();
      await x.alice.mutation(api.changesets.createChangeset, {
        ...x.op(),
        changesetId,
        name: "Issue docs",
      });
      return changesetId;
    };
    const append = (changesetId: string, op: unknown) =>
      x.alice.mutation(api.changesets.appendChangesetOp, {
        ...x.op(),
        changesetId,
        op: op as never,
      });
    const publish = (changesetId: string) =>
      x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId });

    const createdId = newLogicalId();
    const createChangeset = await newChangeset();
    await append(createChangeset, {
      opType: "create",
      targetKind: "issue",
      targetId: createdId,
      targetScopeKey: x.scopeA,
      patch: { issueId: createdId, teamId: x.s.teamA, title: "Drafted", docIds: [d2, d1, d2] },
    });
    await publish(createChangeset);
    expect((await x.issueRow(createdId))?.docIds).toEqual([d2, d1]);
    await x.expectLinksMatch(createdId);

    const liveId = await x.createIssue(x.alice, x.s.teamA, { docIds: [d1] });
    const updateChangeset = await newChangeset();
    await append(updateChangeset, {
      opType: "update",
      targetKind: "issue",
      targetId: liveId,
      targetScopeKey: x.scopeA,
      baseRev: 1,
      patch: { docIds: [d2, d1] },
    });
    await publish(updateChangeset);
    expect((await x.issueRow(liveId))?.docIds).toEqual([d2, d1]);
    await x.expectLinksMatch(liveId);
  });

  it("another workspace's issueDocLinks rows are never touched", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA);
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });
    const foreignWs = newLogicalId();
    const foreignIssue = newLogicalId();
    await x.t.run((ctx) =>
      ctx.db.insert("issueDocLinks", {
        workspaceId: foreignWs,
        issueId: foreignIssue,
        docId,
      }),
    );
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect(await x.linksOf(issueId)).toEqual([]);
    const remaining = await x.allLinks();
    expect(remaining).toEqual([
      expect.objectContaining({ workspaceId: foreignWs, issueId: foreignIssue, docId }),
    ]);
  });
});

describe("losing access to a document", () => {
  it("unshared clears the docIds link and writes the reason with the source team name", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Shared spec");
    await x.grant(docId, x.s.teamB);
    const issueId = await x.createIssue(x.bob, x.s.teamB, { docIds: [docId] });
    await x.expectLinksMatch(issueId);

    await x.alice.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId,
      granteeTeamId: x.s.teamB,
    });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    const op = (await x.lastUpdateOp(issueId))!;
    expect(op).toMatchObject({
      scopeKey: x.scopeB,
      patch: { docIds: null },
      docRemoval: { title: "Shared spec", reason: "unshared", teamName: "Team A" },
    });
    expect(await x.linksOf(issueId)).toEqual([]);

    const activity = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId,
    });
    expect(activity[0]).toMatchObject({
      kind: "update",
      patch: { docIds: null },
      docRemoval: { title: "Shared spec", reason: "unshared", teamName: "Team A" },
    });
    expect(activity[0]!.patch).not.toHaveProperty("docRemoval");
    expect(activity[0]!.patch).not.toHaveProperty("docRemoval.title");

    const heads = await x.heads(x.olivia);
    const pulled = await x.pull(x.olivia, heads.accessVersion, { [x.scopeB]: 0 });
    if (pulled.kind !== "ok") throw new Error("unreachable");
    const feedOp = pulled.scopes
      .flatMap((scope) => scope.ops)
      .find((entry) => entry.rootId === issueId && entry.patch.docIds === null)!;
    expect(feedOp).toBeDefined();
    expect(feedOp).not.toHaveProperty("docRemoval");
    expect(feedOp.patch).not.toHaveProperty("docRemoval");
  });

  it("archive removes the document from the spec and docIds with one operation and reason archived", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Archived spec");
    const specIssue = await x.createIssue(x.alice, x.s.teamA, { specDocId: docId });
    const listIssue = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });

    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    expect(await x.issueRow(specIssue)).not.toHaveProperty("specDocId");
    expect(await x.issueRow(listIssue)).not.toHaveProperty("docIds");
    expect(await x.lastUpdateOp(specIssue)).toMatchObject({
      patch: { specDocId: null },
      docRemoval: { title: "Archived spec", reason: "archived", teamName: "Team A" },
    });
    expect(await x.lastUpdateOp(listIssue)).toMatchObject({
      patch: { docIds: null },
      docRemoval: { title: "Archived spec", reason: "archived", teamName: "Team A" },
    });
    expect(await x.linksOf(listIssue)).toEqual([]);
  });

  it("delete removes docIds with reason deleted", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Deleted spec");
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });
    await x.alice.mutation(api.docs.deleteDoc, { ...x.op(), docId });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect(await x.lastUpdateOp(issueId)).toMatchObject({
      patch: { docIds: null },
      docRemoval: { title: "Deleted spec", reason: "deleted", teamName: "Team A" },
    });
    expect(await x.linksOf(issueId)).toEqual([]);
  });

  it("moving a doc to another team drops only the teams that can no longer read it, with reason moved", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Moved spec");
    await x.grant(docId, x.s.teamB);
    const issueA = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });
    const issueB = await x.createIssue(x.bob, x.s.teamB, { docIds: [docId] });

    await x.olivia.mutation(api.docs.moveDoc, {
      ...x.op(),
      docId,
      toScopeKey: x.scopeB,
    });
    expect(await x.issueRow(issueA)).not.toHaveProperty("docIds");
    expect((await x.issueRow(issueB))?.docIds).toEqual([docId]);
    expect(await x.lastUpdateOp(issueA)).toMatchObject({
      scopeKey: x.scopeA,
      patch: { docIds: null },
      docRemoval: { title: "Moved spec", reason: "moved", teamName: "Team A" },
    });
    expect(await x.linksOf(issueA)).toEqual([]);
    await x.expectLinksMatch(issueB);
  });

  it("moving a workspace doc into a team records no source team name", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, "ws", "Workspace spec");
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });

    await x.olivia.mutation(api.docs.moveDoc, {
      ...x.op(),
      docId,
      toScopeKey: x.scopeB,
    });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    const op = (await x.lastUpdateOp(issueId))!;
    expect(op).toMatchObject({
      patch: { docIds: null },
      docRemoval: { title: "Workspace spec", reason: "moved" },
    });
    expect(op.docRemoval).not.toHaveProperty("teamName");
    expect(await x.linksOf(issueId)).toEqual([]);
  });

  it("a purging issue has its row and table changed with no operation, for spec and docIds", async () => {
    const x = await setup();
    const specDocId = await x.makeDoc(x.olivia, x.scopeA, "Purged issue spec");
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Purged issue link");
    const issueId = await x.createIssue(x.alice, x.s.teamA, {
      specDocId,
      docIds: [docId],
    });
    await x.alice.mutation(api.issues.deleteIssues, {
      ...x.op(),
      issueIds: [issueId],
    });
    await x.olivia.mutation(api.issues.purgeIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [issueId],
    });
    expect((await x.issueRow(issueId))?.purgingAt).toBeTypeOf("number");
    const opsBefore = (await x.issueOps(issueId)).length;

    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: specDocId });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    expect(await x.issueRow(issueId)).not.toHaveProperty("specDocId");
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect(await x.linksOf(issueId)).toEqual([]);
    expect((await x.issueOps(issueId)).length).toBe(opsBefore);
  });

  it("records docRemoval on issue activity and never on the issue row or the synced feed", async () => {
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Agent activity spec");
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    const row = await x.issueRow(issueId);
    expect(row).not.toHaveProperty("docRemoval");
    expect(JSON.stringify(row)).not.toContain("Agent activity spec");

    const activity = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId,
    });
    expect(activity[0]!.docRemoval).toEqual({
      title: "Agent activity spec",
      reason: "archived",
      teamName: "Team A",
    });
  });
});

describe("moving an issue to another team", () => {
  it("keeps readable docIds in order, records dropped ones in the summary and syncs the table", async () => {
    const x = await setup();
    const wsDoc = await x.makeDoc(x.olivia, "ws", "Workspace doc");
    const teamADoc = await x.makeDoc(x.olivia, x.scopeA, "Team A doc");
    const teamBDoc = await x.makeDoc(x.olivia, x.scopeB, "Team B doc");
    await x.olivia.mutation(api.docGrants.grantToTeam, {
      ...x.op(),
      grantId: newLogicalId(),
      docId: teamBDoc,
      granteeTeamId: x.s.teamA,
      role: "view",
    });
    const issueId = await x.createIssue(x.alice, x.s.teamA, {
      docIds: [wsDoc, teamADoc, teamBDoc],
    });
    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.op(),
      issueId,
      toTeamId: x.s.teamB,
    });
    expect((await x.issueRow(issueId))?.docIds).toEqual([wsDoc, teamBDoc]);
    await x.expectLinksMatch(issueId);
    const enter = (await x.operations()).find(
      (row) => row.rootId === issueId && row.kind === "enter",
    )!;
    expect(enter.patch).toMatchObject({
      docIds: [wsDoc, teamBDoc],
      move: { docs: { dropped: [{ id: teamADoc }] } },
    });
  });

  it("clears docIds when every document is unreadable in the destination", async () => {
    const x = await setup();
    const teamADoc = await x.makeDoc(x.olivia, x.scopeA);
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [teamADoc] });
    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.op(),
      issueId,
      toTeamId: x.s.teamB,
    });
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect(await x.linksOf(issueId)).toEqual([]);
    const enter = (await x.operations()).find(
      (row) => row.rootId === issueId && row.kind === "enter",
    )!;
    expect(enter.patch).toMatchObject({
      docIds: null,
      move: { docs: { dropped: [{ id: teamADoc }] } },
    });
  });
});

describe("purge unlink", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("removes a document from every docIds within the budget and leaves other workspaces alone", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.makeDoc(x.olivia, x.scopeA, "Purged doc");
    const issueId = await x.createIssue(x.alice, x.s.teamA, { docIds: [docId] });
    await x.alice.mutation(api.docs.deleteDoc, { ...x.op(), docId });
    // A write that raced the delete: the row still names the doc and the index row exists.
    await x.t.run(async (ctx) => {
      const issue = (await ctx.db.query("issues").collect()).find((row) => row.id === issueId)!;
      await ctx.db.patch(issue._id, { docIds: [docId] });
      await ctx.db.insert("issueDocLinks", {
        workspaceId: x.s.workspaceId,
        issueId,
        docId,
      });
      await ctx.db.insert("issueDocLinks", {
        workspaceId: newLogicalId(),
        issueId: newLogicalId(),
        docId,
      });
    });
    const before = (await x.issueRow(issueId))!.rev;
    await x.olivia.mutation(api.docs.purgeDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
    });
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await x.issueRow(issueId)).not.toHaveProperty("docIds");
    expect(await x.linksOf(issueId)).toEqual([]);
    const remaining = await x.allLinks();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.workspaceId).not.toBe(x.s.workspaceId);
    expect((await x.issueRow(issueId))!.rev).toBeGreaterThan(before);
  });
});
