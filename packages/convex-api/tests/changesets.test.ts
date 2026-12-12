import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

const code = (c: string, extra: Record<string, unknown> = {}) => ({ data: { code: c, ...extra } });

/** A seeded workspace (Olivia owner, Alice in A, Bob in A and B, Carol admin in no team) and helpers. */
async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  type Who = ReturnType<typeof t.withIdentity>;
  const as = (p: { identity: Parameters<typeof t.withIdentity>[0] }) => t.withIdentity(p.identity);
  const [olivia, alice, bob, carol] = [s.olivia, s.alice, s.bob, s.carol].map(as) as [
    Who,
    Who,
    Who,
    Who,
  ];

  const newChangeset = async (who: Who, extra: Record<string, unknown> = {}) => {
    const changesetId = newLogicalId();
    await who.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "A draft",
      ...extra,
    });
    return changesetId;
  };
  const append = (
    who: Who,
    changesetId: string,
    op: Record<string, unknown>,
    operationId = newLogicalId(),
  ) =>
    who.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId,
      changesetId,
      op: op as never,
    });
  const createOp = (teamId: string, patch: Record<string, unknown> = {}) => {
    const targetId = newLogicalId();
    return {
      opType: "create",
      targetKind: "issue",
      targetId,
      targetScopeKey: `team:${teamId}`,
      patch: { issueId: targetId, teamId, title: "Drafted", ...patch },
    };
  };
  const updateOp = (
    teamId: string,
    targetId: string,
    baseRev: number,
    patch: Record<string, unknown>,
  ) => ({
    opType: "update",
    targetKind: "issue",
    targetId,
    targetScopeKey: `team:${teamId}`,
    baseRev,
    patch,
  });
  const archiveOp = (teamId: string, targetId: string, baseRev: number) => ({
    opType: "archive",
    targetKind: "issue",
    targetId,
    targetScopeKey: `team:${teamId}`,
    baseRev,
    patch: {},
  });
  const publish = (who: Who, changesetId: string, operationId = newLogicalId()) =>
    who.mutation(api.changesets.publishChangeset, { ...w, operationId, changesetId });
  const discard = (who: Who, changesetId: string, operationId = newLogicalId()) =>
    who.mutation(api.changesets.discardChangeset, { ...w, operationId, changesetId });
  const get = (who: Who, changesetId: string) =>
    who.query(api.changesets.getChangeset, { ...w, changesetId });
  const issue = async (who: Who, teamId: string, title = "Existing") => {
    const made = await who.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId,
      title,
    });
    return made;
  };
  const rowOf = (key: string) => olivia.query(api.issues.getIssueByKey, { ...w, key });
  const issueRows = (teamId: string) =>
    olivia.query(api.issues.listTeamIssues, { ...w, teamId, includeArchived: true });
  const allOps = () => t.run((ctx) => ctx.db.query("operations").collect());
  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    newChangeset,
    append,
    createOp,
    updateOp,
    archiveOp,
    publish,
    discard,
    get,
    issue,
    rowOf,
    issueRows,
    allOps,
  };
}

describe("changesets", () => {
  it("changesets are private to their owner", async () => {
    const x = await setup();
    const { s, w, olivia, alice, bob, carol } = x;
    const id = await x.newChangeset(alice, { name: "Alice's draft" });
    await x.append(alice, id, x.createOp(s.teamA));

    const mine = await x.get(alice, id);
    expect(mine).toMatchObject({ id, name: "Alice's draft", status: "open", opCount: 1, rev: 2 });
    expect(mine!.ops).toHaveLength(1);
    expect(mine).not.toHaveProperty("_id");
    expect(await alice.query(api.changesets.listMyChangesets, w)).toHaveLength(1);

    // Everyone else, an owner and an admin included, sees nothing; a missing id looks the same.
    for (const other of [bob, olivia, carol]) {
      expect(await x.get(other, id)).toBeNull();
      expect(await other.query(api.changesets.listMyChangesets, w)).toEqual([]);
    }
    expect(await x.get(alice, newLogicalId())).toBeNull();

    // The write paths answer NOT_FOUND for a changeset the caller cannot see.
    for (const other of [bob, olivia, carol]) {
      await expect(x.append(other, id, x.createOp(s.teamA))).rejects.toMatchObject(
        code("NOT_FOUND"),
      );
      await expect(x.discard(other, id)).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(x.publish(other, id)).rejects.toMatchObject(code("NOT_FOUND"));
    }
    expect((await x.get(alice, id))!.status).toBe("open");
  });

  it("publishChangeset is all or nothing", async () => {
    const x = await setup();
    const { s, olivia, alice, bob } = x;
    const i1 = await x.issue(alice, s.teamA, "One");
    const i2 = await x.issue(alice, s.teamA, "Two");
    const before = async () => ({
      issues: await x.issueRows(s.teamA),
      ops: (await x.allOps()).length,
    });
    const untouched = async (id: string, baseline: Awaited<ReturnType<typeof before>>) => {
      expect(await before()).toEqual(baseline);
      const row = (await x.get(alice, id))!;
      expect(row.status).toBe("open");
      expect(row.publishedAt).toBeUndefined();
    };

    // Ops 1 and 2 are valid; op 3 is stale: nothing of ops 1 and 2 survives, and the number is not spent.
    const stale = await x.newChangeset(alice);
    await x.append(alice, stale, x.createOp(s.teamA));
    await x.append(alice, stale, x.updateOp(s.teamA, i1.issueId, 1, { title: "Changed" }));
    await x.append(alice, stale, x.updateOp(s.teamA, i2.issueId, 7, { title: "Stale" }));
    await alice.mutation(api.issues.updateIssue, {
      workspaceId: s.workspaceId,
      operationId: newLogicalId(),
      issueId: i2.issueId,
      patch: { title: "Moved on" },
    });
    // Baseline after the concurrent edit: i2 is at rev 2, the draft says it saw rev 7.
    const base = await before();
    await expect(x.publish(alice, stale)).rejects.toMatchObject(
      code("CONFLICT", { opSeq: 3, reason: "stale" }),
    );
    await untouched(stale, base);
    const next = await x.issue(alice, s.teamA, "Next");
    expect(next.number).toBe(i2.number + 1);

    // A VALIDATION op (empty title, accepted at append) names its seq and rolls back the first op.
    const invalid = await x.newChangeset(alice);
    await x.append(alice, invalid, x.createOp(s.teamA, { title: "Fine" }));
    await x.append(alice, invalid, x.createOp(s.teamA, { title: "" }));
    const base2 = await before();
    await expect(x.publish(alice, invalid)).rejects.toMatchObject(code("VALIDATION", { opSeq: 2 }));
    await untouched(invalid, base2);

    // unknownBase is a CONFLICT with its own reason.
    const unknown = await x.newChangeset(alice);
    await x.append(alice, unknown, x.createOp(s.teamA));
    await x.append(alice, unknown, {
      ...x.updateOp(s.teamA, i1.issueId, 1, { title: "x" }),
      baseRev: undefined,
      unknownBase: true,
    });
    const base3 = await before();
    await expect(x.publish(alice, unknown)).rejects.toMatchObject(
      code("CONFLICT", { opSeq: 2, reason: "unknownBase" }),
    );
    await untouched(unknown, base3);

    // A target that vanished from its team is ACCESS_LOST, not NOT_FOUND.
    const ghost = await x.newChangeset(alice);
    await x.append(alice, ghost, x.updateOp(s.teamA, newLogicalId(), 1, { title: "x" }));
    await expect(x.publish(alice, ghost)).rejects.toMatchObject(code("ACCESS_LOST", { opSeq: 1 }));

    // Bob drafts into team B, then Olivia removes him from B: ACCESS_LOST at that op, op 1 rolled back.
    const lost = await x.newChangeset(bob);
    await x.append(bob, lost, x.createOp(s.teamA, { title: "In A" }));
    await x.append(bob, lost, x.createOp(s.teamB, { title: "In B" }));
    await olivia.mutation(api.teams.removeTeamMember, {
      workspaceId: s.workspaceId,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    const base4 = await before();
    const thrown = await x.publish(bob, lost).catch((error) => error);
    expect(thrown.data).toMatchObject({ code: "ACCESS_LOST", opSeq: 2 });
    expect(thrown.data.message).toBe("You no longer have access to this item's team");
    expect(Object.keys(thrown.data).sort()).toEqual(["code", "message", "opSeq"]);
    expect(await before()).toEqual(base4);
    expect((await x.get(bob, lost))!.status).toBe("open");

    // A target that is not in the scope the op names is ACCESS_LOST: Olivia (writes A and B) names A for an issue in B.
    const inB = await x.issue(olivia, s.teamB, "In B");
    const wrongScope = await x.newChangeset(olivia);
    await x.append(olivia, wrongScope, {
      ...x.updateOp(s.teamA, inB.issueId, 1, { title: "x" }),
    });
    await expect(x.publish(olivia, wrongScope)).rejects.toMatchObject(
      code("ACCESS_LOST", { opSeq: 1 }),
    );

    // Two updates on one live issue carry the same baseRev and both apply.
    const two = await x.newChangeset(alice);
    await x.append(alice, two, x.updateOp(s.teamA, i1.issueId, 1, { title: "Both" }));
    await x.append(alice, two, x.updateOp(s.teamA, i1.issueId, 1, { priority: 3 }));
    await x.publish(alice, two);
    expect(await x.rowOf(i1.key)).toMatchObject({ title: "Both", priority: 3, rev: 3 });
    expect((await x.get(alice, two))!.status).toBe("published");
  });

  it("publishChangeset assigns keys once", async () => {
    const x = await setup();
    const { s, alice } = x;
    const existing = await x.issue(alice, s.teamA, "Existing");
    const id = await x.newChangeset(alice);
    const first = x.createOp(s.teamA, { title: "First" });
    const second = x.createOp(s.teamA, { title: "Second" });
    await x.append(alice, id, first);
    await x.append(alice, id, x.updateOp(s.teamA, existing.issueId, 1, { priority: 2 }));
    await x.append(alice, id, second);
    await x.append(alice, id, x.archiveOp(s.teamA, existing.issueId, 1));

    const operationId = newLogicalId();
    const result = await x.publish(alice, id, operationId);
    expect(result.published).toEqual([
      { seq: 1, targetId: first.targetId, key: "RMK-2" },
      { seq: 2, targetId: existing.issueId, key: "RMK-1" },
      { seq: 3, targetId: second.targetId, key: "RMK-3" },
      { seq: 4, targetId: existing.issueId, key: "RMK-1" },
    ]);
    const issues = await x.issueRows(s.teamA);
    expect(issues).toHaveLength(3);
    expect(await x.rowOf("RMK-1")).toMatchObject({ priority: 2, rev: 3 });
    expect((await x.rowOf("RMK-1"))!.archivedAt).toBeDefined();
    expect(await x.rowOf("RMK-2")).toMatchObject({
      id: first.targetId,
      title: "First",
      createdBy: { kind: "member", id: s.alice.memberId },
    });

    // The same publish again returns the same keys and creates nothing.
    const opsBefore = (await x.allOps()).length;
    expect(await x.publish(alice, id, operationId)).toEqual(result);
    expect(await x.issueRows(s.teamA)).toHaveLength(3);
    expect((await x.allOps()).length).toBe(opsBefore);
    // Another operationId on a published changeset is a CONFLICT.
    await expect(x.publish(alice, id)).rejects.toMatchObject(
      code("CONFLICT", { reason: "published" }),
    );

    // Two changesets publishing into one team take consecutive numbers in seq order.
    const other = await x.newChangeset(alice);
    await x.append(alice, other, x.createOp(s.teamA));
    await x.append(alice, other, x.createOp(s.teamA));
    const r2 = await x.publish(alice, other);
    expect(r2.published.map((p: { key: string | null }) => p.key)).toEqual(["RMK-4", "RMK-5"]);
  });

  it("changesets validate their limits", async () => {
    const x = await setup();
    const { s, w, olivia, alice, bob, carol } = x;
    const bad = async (p: Promise<unknown>, c = "VALIDATION", extra = {}) =>
      await expect(p).rejects.toMatchObject(code(c, extra));
    const cs = (who: typeof alice, extra: Record<string, unknown> = {}) =>
      who.mutation(api.changesets.createChangeset, {
        ...w,
        operationId: newLogicalId(),
        changesetId: newLogicalId(),
        name: "n",
        ...extra,
      });

    // createChangeset: name, source and id formats.
    await bad(cs(alice, { name: "   " }));
    await bad(cs(alice, { name: "x".repeat(121) }));
    await cs(alice, { name: "x".repeat(120) });
    await bad(cs(alice, { source: "system" }));
    await bad(cs(alice, { source: "other" }));
    await bad(cs(alice, { changesetId: "nope" }));
    await bad(cs(alice, { operationId: "nope" }));
    for (const source of ["app", "cli", "mcp", "file"]) await cs(alice, { source });
    const defaultSource = await x.newChangeset(alice);
    expect(await x.t.run((ctx) => ctx.db.query("changesets").collect())).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: defaultSource, source: "app" })]),
    );

    const id = await x.newChangeset(alice);
    const i1 = await x.issue(alice, s.teamA);

    // appendChangesetOp: precedence. The changeset (NOT_FOUND), then the target team, then the shape.
    await bad(x.append(alice, newLogicalId(), x.createOp(s.teamA)), "NOT_FOUND");
    await bad(x.append(bob, id, x.createOp(s.teamA)), "NOT_FOUND");
    await bad(x.append(alice, id, x.createOp(newLogicalId())), "NOT_FOUND");
    await bad(x.append(alice, id, x.createOp(s.teamB)), "FORBIDDEN");
    // An access failure wins over a malformed operationId and over a malformed op.
    await bad(x.append(alice, id, x.createOp(s.teamB), "nope"), "FORBIDDEN");
    await bad(x.append(alice, id, { ...x.createOp(s.teamB), opType: "bogus" }), "FORBIDDEN");
    // An admin who is not in team B cannot draft into it.
    const carolSet = await x.newChangeset(carol);
    await bad(x.append(carol, carolSet, x.createOp(s.teamB)), "FORBIDDEN");
    await bad(x.append(carol, carolSet, x.createOp(s.teamA)), "FORBIDDEN");
    // An owner in no write scope of the team is the same; Olivia leads A and B, so she can.
    await x.append(olivia, await x.newChangeset(olivia), x.createOp(s.teamB));

    // Shape rules.
    await bad(x.append(alice, id, x.createOp(s.teamA), "nope"));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), opType: "move" }));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), targetKind: "doc" }));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), targetId: "nope" }));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), targetScopeKey: "ws" }));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), targetScopeKey: "bogus" }));
    await bad(
      x.append(alice, id, { ...x.createOp(s.teamA), targetScopeKey: `user:${s.alice.memberId}` }),
    );
    // create: no base, patch keys, id and scope agree.
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), baseRev: 1 }));
    await bad(x.append(alice, id, { ...x.createOp(s.teamA), unknownBase: true }));
    const c = x.createOp(s.teamA);
    await bad(x.append(alice, id, { ...c, patch: { issueId: c.targetId, teamId: s.teamA } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, teamId: s.teamB } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, issueId: newLogicalId() } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, bogus: 1 } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, priority: "high" } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, labelIds: [1] } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, estimate: null } }));
    await bad(x.append(alice, id, { ...c, patch: [] }));
    // update and archive: exactly one of baseRev or unknownBase; the patch shape.
    const u = x.updateOp(s.teamA, i1.issueId, 1, { title: "x" });
    await bad(x.append(alice, id, { ...u, baseRev: undefined }));
    await bad(x.append(alice, id, { ...u, unknownBase: true }));
    await bad(x.append(alice, id, { ...u, baseRev: 0 }));
    await bad(x.append(alice, id, { ...u, baseRev: 1.5 }));
    await bad(x.append(alice, id, { ...u, baseRev: undefined, unknownBase: false }));
    await bad(x.append(alice, id, { ...u, patch: {} }));
    await bad(x.append(alice, id, { ...u, patch: { bogus: 1 } }));
    await bad(x.append(alice, id, { ...u, patch: { issueId: i1.issueId } }));
    await bad(x.append(alice, id, { ...u, patch: { title: 5 } }));
    await bad(
      x.append(alice, id, { ...x.archiveOp(s.teamA, i1.issueId, 1), patch: { title: "x" } }),
    );
    await bad(x.append(alice, id, { ...x.archiveOp(s.teamA, i1.issueId, 1), baseRev: undefined }));
    // Nulls clear the nullable fields; they are accepted.
    await x.append(
      alice,
      id,
      x.updateOp(s.teamA, i1.issueId, 1, { assigneeMemberId: null, estimate: null, dueDate: null }),
    );
    expect((await x.get(alice, id))!.opCount).toBe(1);

    // A patch.teamId that is not an id, and keys inherited from Object, are VALIDATION.
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, teamId: "not-a-uuid" } }));
    await bad(x.append(alice, id, { ...u, patch: { toString: [] } }));
    await bad(x.append(alice, id, { ...c, patch: { ...c.patch, constructor: ["x"] } }));
    // Update or archive and create of one id never share a changeset, in either order.
    const early = x.createOp(s.teamA);
    await x.append(alice, id, x.updateOp(s.teamA, early.targetId, 1, { title: "x" }));
    await bad(x.append(alice, id, early));
    expect((await x.get(alice, id))!.opCount).toBe(2);

    // Duplicate create targets are a CONFLICT; an update of a drafted create is a VALIDATION.
    const dupe = x.createOp(s.teamA);
    await x.append(alice, id, dupe);
    await bad(x.append(alice, id, dupe), "CONFLICT");
    await bad(x.append(alice, id, x.updateOp(s.teamA, dupe.targetId, 1, { title: "y" })));
    await bad(x.append(alice, id, x.archiveOp(s.teamA, dupe.targetId, 1)));
    expect((await x.get(alice, id))!.opCount).toBe(3);

    // State rules: an op, a discard and a publish need an open changeset.
    const closed = await x.newChangeset(alice);
    await bad(x.publish(alice, closed), "CONFLICT", { reason: "empty" });
    await x.append(alice, closed, x.createOp(s.teamA));
    await x.discard(alice, closed);
    await bad(x.append(alice, closed, x.createOp(s.teamA)), "CONFLICT");
    await bad(x.discard(alice, closed), "CONFLICT");
    await bad(x.publish(alice, closed), "CONFLICT", { reason: "discarded" });
    const done = await x.newChangeset(alice);
    await x.append(alice, done, x.createOp(s.teamA));
    await x.publish(alice, done);
    await bad(x.append(alice, done, x.createOp(s.teamA)), "CONFLICT");
    await bad(x.discard(alice, done), "CONFLICT");

    // A create whose targetId is already an issue fails at publish with reason exists.
    const exists = await x.newChangeset(alice);
    await x.append(alice, exists, {
      ...x.createOp(s.teamA),
      targetId: i1.issueId,
      patch: { issueId: i1.issueId, teamId: s.teamA, title: "Again" },
    });
    await bad(x.publish(alice, exists), "CONFLICT", { reason: "exists", opSeq: 1 });

    // Limits: 100 ops fit, the 101st is a VALIDATION. The 100 creates also publish in one mutation.
    const full = await x.newChangeset(alice);
    for (let i = 0; i < 100; i++)
      await x.append(alice, full, x.createOp(s.teamA, { title: `n${i}` }));
    await bad(x.append(alice, full, x.createOp(s.teamA)));
    const started = Date.now();
    const big = await x.publish(alice, full);
    expect(big.published).toHaveLength(100);
    expect(new Set(big.published.map((p: { key: string }) => p.key)).size).toBe(100);
    expect(Date.now() - started).toBeLessThan(20_000);

    // listMyChangesets: status filter, order and the team of the first op.
    const list = await alice.query(api.changesets.listMyChangesets, w);
    const times = list.map((r: { updatedAt: number }) => r.updatedAt);
    expect(times).toEqual(times.toSorted((a: number, b: number) => b - a));
    const byStatus = async (status: string) =>
      (await alice.query(api.changesets.listMyChangesets, { ...w, status })).length;
    expect(await byStatus("discarded")).toBe(1);
    expect(await byStatus("published")).toBe(2);
    expect(list.find((r: { changesetId: string }) => r.changesetId === closed)).toMatchObject({
      teamId: s.teamA,
      status: "discarded",
      opCount: 1,
    });
    expect(
      list.find((r: { changesetId: string }) => r.changesetId === defaultSource),
    ).toMatchObject({
      teamId: null,
      opCount: 0,
    });
    await bad(alice.query(api.changesets.listMyChangesets, { ...w, status: "bogus" }));
  });

  it("changeset mutations write operations and replay cleanly", async () => {
    const x = await setup();
    const { s, w, alice, bob } = x;
    const scope = `user:${s.alice.memberId}`;
    const changesetOps = async () => (await x.allOps()).filter((op) => op.rootKind === "changeset");

    // createChangeset: one `create` with the full row, rootRev 1.
    const id = newLogicalId();
    const createOpId = newLogicalId();
    const args = { ...w, operationId: createOpId, changesetId: id, name: "Draft", source: "cli" };
    expect(await alice.mutation(api.changesets.createChangeset, args)).toEqual({ changesetId: id });
    expect(await changesetOps()).toHaveLength(1);
    expect((await changesetOps())[0]).toMatchObject({
      kind: "create",
      scopeKey: scope,
      rootKind: "changeset",
      rootId: id,
      rootRev: 1,
      entityKind: "changeset",
      entityId: id,
      source: "cli",
      patch: { id, name: "Draft", status: "open", opCount: 0, ownerMemberId: s.alice.memberId },
    });
    // The same call, and the same changesetId under a new operationId, write nothing.
    await alice.mutation(api.changesets.createChangeset, { ...args, name: "Other" });
    await alice.mutation(api.changesets.createChangeset, { ...args, operationId: newLogicalId() });
    expect(await changesetOps()).toHaveLength(1);
    expect((await x.get(alice, id))!.rev).toBe(1);
    // The operationId of another call, or of another member's call, is a CONFLICT.
    await expect(
      alice.mutation(api.changesets.createChangeset, { ...args, changesetId: newLogicalId() }),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(bob.mutation(api.changesets.createChangeset, args)).rejects.toMatchObject(
      code("CONFLICT"),
    );

    // appendChangesetOp: an `update` on the changeset root that carries the new row and opCount.
    const op1 = x.createOp(s.teamA, { title: "One" });
    const appendId = newLogicalId();
    expect(await x.append(alice, id, op1, appendId)).toEqual({ seq: 1 });
    expect(await x.append(alice, id, op1, appendId)).toEqual({ seq: 1 });
    expect(await x.append(alice, id, x.createOp(s.teamA))).toEqual({ seq: 2 });
    const ops = await changesetOps();
    expect(ops).toHaveLength(3);
    expect(ops[1]).toMatchObject({
      kind: "update",
      scopeKey: scope,
      rootKind: "changeset",
      rootId: id,
      rootRev: 2,
      entityKind: "changesetOp",
      operationId: appendId,
      patch: { seq: 1, opCount: 1, changesetId: id, opType: "create", targetId: op1.targetId },
    });
    // The op row is named after the operation: a client's optimistic row has the same id.
    expect(ops[1]!.entityId).toBe(appendId);
    expect((ops[1]!.patch as { id: string }).id).toBe(appendId);
    expect(ops[1]!.entityId).toBe(ops[1]!.patch.id);
    expect(ops[2]).toMatchObject({ rootRev: 3, patch: { seq: 2, opCount: 2 } });
    expect(await x.get(alice, id)).toMatchObject({ opCount: 2, rev: 3 });
    // The same operationId on a changeset of the same member that is not this one, or as another kind, is a CONFLICT.
    const other = await x.newChangeset(alice);
    await expect(x.append(alice, other, x.createOp(s.teamA), appendId)).rejects.toMatchObject(
      code("CONFLICT"),
    );
    // A replay never skips the access checks, and another member's operationId never replays.
    await expect(x.append(alice, id, x.createOp(s.teamB), appendId)).rejects.toMatchObject(
      code("FORBIDDEN"),
    );
    await expect(
      x.append(bob, await x.newChangeset(bob), x.createOp(s.teamA), appendId),
    ).rejects.toMatchObject(code("CONFLICT"));
    await expect(x.append(bob, id, x.createOp(s.teamA), appendId)).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
    await expect(x.publish(alice, id, appendId)).rejects.toMatchObject(code("CONFLICT"));
    await expect(x.discard(alice, id, appendId)).rejects.toMatchObject(code("CONFLICT"));
    // create, two appends, and the empty changesets of `other` and Bob.
    expect(await changesetOps()).toHaveLength(5);

    // publishChangeset: the changeset's `update` plus one issue operation per op.
    const before = (await x.allOps()).length;
    const publishId = newLogicalId();
    const done = await x.publish(alice, id, publishId);
    const all = await x.allOps();
    expect(all.length).toBe(before + 3);
    const published = all.find((op) => op.operationId === publishId)!;
    expect(published).toMatchObject({
      kind: "update",
      scopeKey: scope,
      rootKind: "changeset",
      rootId: id,
      rootRev: 4,
      entityKind: "changeset",
      source: "cli",
      patch: { status: "published" },
    });
    for (const seq of [1, 2]) {
      const issueOp = all.find((op) => op.operationId === `${publishId}:${seq}`)!;
      expect(issueOp).toMatchObject({
        kind: "create",
        rootKind: "issue",
        rootRev: 1,
        scopeKey: `team:${s.teamA}`,
        source: "cli",
        actor: { kind: "member", id: s.alice.memberId },
        patch: { title: expect.any(String), createdBy: { kind: "member", id: s.alice.memberId } },
      });
      expect(issueOp.rootId).toBe(done.published[seq - 1].targetId);
    }
    expect(await x.get(alice, id)).toMatchObject({ status: "published", rev: 4 });
    expect(await x.publish(alice, id, publishId)).toEqual(done);
    expect((await x.allOps()).length).toBe(before + 3);
    // Another member's use of the publish operationId is never a replay: NOT_FOUND on Alice's changeset, CONFLICT on their own.
    await expect(x.publish(bob, id, publishId)).rejects.toMatchObject(code("NOT_FOUND"));
    const bobOwn = await x.newChangeset(bob);
    await x.append(bob, bobOwn, x.createOp(s.teamA));
    await expect(x.publish(bob, bobOwn, publishId)).rejects.toMatchObject(code("CONFLICT"));
    expect((await x.get(bob, bobOwn))!.status).toBe("open");

    // discardChangeset: an `archive` with the discard patch; a replay writes nothing.
    const toDiscard = await x.newChangeset(alice);
    const discardId = newLogicalId();
    expect(await x.discard(alice, toDiscard, discardId)).toBeNull();
    const after = (await x.allOps()).length;
    expect(await x.discard(alice, toDiscard, discardId)).toBeNull();
    expect((await x.allOps()).length).toBe(after);
    const discardOp = (await x.allOps()).find((op) => op.operationId === discardId)!;
    expect(discardOp).toMatchObject({
      kind: "archive",
      scopeKey: scope,
      rootKind: "changeset",
      rootId: toDiscard,
      rootRev: 2,
      entityKind: "changeset",
      patch: { status: "discarded", archivedAt: expect.any(Number) },
    });
    expect(await x.get(alice, toDiscard)).toMatchObject({ status: "discarded", rev: 2 });
    expect((await x.get(alice, toDiscard))!.archivedAt).toBeDefined();
  });
});
