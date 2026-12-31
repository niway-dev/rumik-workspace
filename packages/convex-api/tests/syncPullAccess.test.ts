import { applyPage, pageRowKeys } from "@rumik/application/sync";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { appendOperationWith } from "../convex/lib/guard";
import { MAX_PULL_ROOTS } from "../convex/sync";
import { feedSetup } from "./feed";
import { identityFor } from "./helpers";

type Page = { scopeKey: string; ops: FeedOp[]; hasMore: boolean };

const rowMapKey = (table: string, id: string) => `${table}\u0000${id}`;

function replicaOf(replies: Page[][]) {
  const rows = new Map<string, LocalRow>();
  const hydrate: string[] = [];
  for (const scopes of replies) {
    const wanted = new Map(
      pageRowKeys(scopes, new Set()).map((key) => [
        rowMapKey(key.table, key.id),
        rows.get(rowMapKey(key.table, key.id)) ?? null,
      ]),
    );
    const { batch } = applyPage(scopes, new Set(), wanted);
    for (const row of batch.upserts) rows.set(rowMapKey(row.table, row.id), row);
    for (const { table, id } of batch.deletes) rows.delete(rowMapKey(table, id));
    hydrate.push(...(batch.hydrate ?? []).map((entry) => entry.rootId));
  }
  return { row: (table: string, id: string) => rows.get(rowMapKey(table, id)), hydrate };
}

async function setup() {
  const x = await feedSetup();
  const { t, s, w, olivia, heads, pull } = x;
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;

  const join = async (name: string, teamId: string) => {
    const identity = identityFor(`${name.toLowerCase()}@example.com`);
    const memberId = newLogicalId();
    await t.run((ctx) =>
      ctx.db.insert("members", {
        id: memberId,
        workspaceId: s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: 0,
        updatedAt: 0,
        createdBy: { kind: "system", id: "system" },
        userId: identity.tokenIdentifier,
        email: identity.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: name,
      }),
    );
    await olivia.mutation(api.teams.addTeamMember, { ...w, teamId, memberId });
    return { memberId, identity };
  };

  const pullAll = async (who: typeof olivia) => {
    const start = await heads(who);
    const cursors = Object.fromEntries(Object.keys(start.heads).map((key) => [key, 0]));
    const replies: Page[][] = [];
    for (;;) {
      const reply = await pull(who, start.accessVersion, { ...cursors });
      if (reply.kind !== "ok") throw new Error(`pull answered ${reply.kind}`);
      const scopes = reply.scopes as Page[];
      replies.push(scopes);
      for (const scope of scopes) {
        for (const op of scope.ops) cursors[scope.scopeKey] = op.seq;
      }
      if (!scopes.some((scope) => scope.hasMore)) break;
    }
    const ops = replies.flat().flatMap((scope) => scope.ops);
    return {
      replies,
      ops,
      cursors,
      heads: start.heads,
      text: JSON.stringify(replies).toLowerCase(),
      of: (rootId: string, scopeKey?: string) =>
        ops.filter(
          (op) => op.rootId === rootId && (scopeKey === undefined || op.scopeKey === scopeKey),
        ),
    };
  };

  const move = (issueId: string, toTeamId: string) =>
    olivia.mutation(api.issues.moveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      toTeamId,
    });
  const retitle = (issueId: string, title: string) =>
    olivia.mutation(api.issues.updateIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      patch: { title },
    });
  const createDoc = async (title: string, extra: { tags?: string[] } = {}) => {
    const docId = newLogicalId();
    await olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey: scopeA,
      title,
      ...extra,
    });
    return docId;
  };
  const updateDoc = (docId: string, patch: { title?: string; tags?: string[] }) =>
    olivia.mutation(api.docs.updateDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      patch,
    });

  return { ...x, scopeA, scopeB, join, pullAll, move, retitle, createDoc, updateDoc };
}

const exitOf = (op: FeedOp) => ({
  kind: "exit",
  fromScopeKey: op.scopeKey,
  entityKind: op.rootKind,
  entityId: op.rootId,
  patch: expect.toSatisfy((patch: object) => Object.keys(patch).length === 0),
});

describe("syncPull follows current access", () => {
  it("delivers the earlier operations of a moved issue as exits in the team it left", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeA, scopeB, pullAll, move, retitle } = x;
    const labelId = (
      await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: scopeB,
        name: "Quartz label",
        color: "#112233",
      })
    ).labelId;
    const projectId = (
      await olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: scopeB,
        name: "Quartz project",
      })
    ).projectId;
    const issueId = await x.issue(olivia, s.teamB, {
      title: "Quartz from B",
      labelIds: [labelId],
      projectId,
    });
    await move(issueId, s.teamA);
    await olivia.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      baseRev: 0,
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    await retitle(issueId, "Quartz in A");
    await move(issueId, s.teamB);
    await retitle(issueId, "Quartz after");
    const dana = await x.join("Dana", s.teamA);
    const stored = (await x.operations())
      .filter((op) => op.scopeKey === scopeA && op.rootId === issueId)
      .sort((a, b) => a.seq - b.seq);

    for (const person of [s.alice, dana]) {
      const page = await pullAll(as(person));
      expect(page.text).not.toContain("quartz");
      const delivered = page.of(issueId, scopeA);
      expect(delivered.map((op) => [op.seq, op.operationId, op.rootRev])).toEqual(
        stored.map((op) => [op.seq, op.operationId, op.rootRev]),
      );
      for (const op of delivered) {
        if (op.kind === "pointer") expect(op.patch).toHaveProperty("headRev");
        else expect(op).toMatchObject(exitOf(op));
      }
      expect(delivered.some((op) => op.kind === "pointer")).toBe(true);
      expect(page.cursors).toEqual(page.heads);
      const replica = replicaOf(page.replies);
      expect(replica.row("issues", issueId)).toBeUndefined();
      expect(replica.hydrate).not.toContain(issueId);
    }
  });

  it("delivers the earlier operations of a moved doc as exits in the team it left", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeA, scopeB, pullAll } = x;
    const docId = await x.createDoc("Quartz handbook", { tags: ["quartz-one"] });
    await x.updateDoc(docId, { title: "Quartz manual", tags: ["quartz-two"] });
    await olivia.mutation(api.docs.moveDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: scopeB,
    });
    const dana = await x.join("Dana", s.teamA);

    for (const person of [s.alice, dana]) {
      const page = await pullAll(as(person));
      expect(page.text).not.toContain("quartz");
      expect(page.of(docId, scopeA).length).toBeGreaterThan(2);
      for (const op of page.of(docId)) expect(op).toMatchObject(exitOf(op));
      expect(replicaOf(page.replies).row("docs", docId)).toBeUndefined();
    }
  });

  it("delivers the earlier operations of a moved view as exits in the team it left", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeA, scopeB, pullAll } = x;
    const viewId = newLogicalId();
    const own = `user:${s.olivia.memberId}`;
    const filters = (teamId: string) => ({ v: 1, teams: [teamId], priority: [1] });
    await olivia.mutation(api.views.createView, {
      ...w,
      operationId: newLogicalId(),
      viewId,
      scopeKey: scopeA,
      name: "Quartz view",
      filters: filters(s.teamA),
      display: { layout: "list", groupBy: "none", orderBy: "manual" },
    });
    const update = (patch: { name?: string; filters?: unknown }) =>
      olivia.mutation(api.views.updateView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
        ...patch,
      });
    const moveView = (toScopeKey: string) =>
      olivia.mutation(api.views.moveView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
        toScopeKey,
      });
    await update({ name: "Quartz view renamed" });
    await moveView(own);
    await update({ filters: filters(s.teamB) });
    await moveView(scopeB);
    const dana = await x.join("Dana", s.teamA);

    for (const person of [s.alice, dana]) {
      const page = await pullAll(as(person));
      expect(page.text).not.toContain("quartz");
      expect(page.text).not.toContain('"filters"');
      expect(page.of(viewId, scopeA).length).toBeGreaterThan(2);
      for (const op of page.of(viewId)) expect(op).toMatchObject(exitOf(op));
    }
  });

  it("delivers a revoked grant as exits followed by its final archive", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeB, pullAll } = x;
    const erin = await x.join("Erin", s.teamB);
    const docId = await x.createDoc("Quartz brief");
    const grantId = newLogicalId();
    await olivia.mutation(api.docGrants.grantToTeam, {
      ...w,
      operationId: newLogicalId(),
      grantId,
      docId,
      granteeTeamId: s.teamB,
      role: "view",
    });
    await x.updateDoc(docId, { title: "Quartz brief v2" });
    await olivia.mutation(api.docGrants.revokeDocGrant, { ...w, docId, granteeTeamId: s.teamB });
    const frank = await x.join("Frank", s.teamB);

    for (const person of [erin, frank]) {
      const page = await pullAll(as(person));
      expect(page.text).not.toContain("quartz");
      const delivered = page.of(grantId, scopeB);
      expect(delivered).toHaveLength(3);
      for (const op of delivered.slice(0, -1)) expect(op).toMatchObject(exitOf(op));
      expect(delivered.at(-1)).toMatchObject({
        kind: "archive",
        patch: { docTitle: "", docSlug: "", docStatus: "revoked" },
      });
      expect(replicaOf(page.replies).row("docGrants", grantId)).toBeUndefined();
    }
  });

  it("delivers a grant that is active again as it was written", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeB, pullAll } = x;
    const erin = await x.join("Erin", s.teamB);
    const docId = await x.createDoc("Quartz brief");
    const grantId = newLogicalId();
    const grant = () =>
      olivia.mutation(api.docGrants.grantToTeam, {
        ...w,
        operationId: newLogicalId(),
        grantId,
        docId,
        granteeTeamId: s.teamB,
        role: "view",
      });
    await grant();
    await olivia.mutation(api.docGrants.revokeDocGrant, { ...w, docId, granteeTeamId: s.teamB });
    await x.updateDoc(docId, { title: "Quartz brief final" });
    await grant();

    const page = await pullAll(as(erin));
    expect(page.of(grantId, scopeB).map((op) => op.kind)).toEqual(["create", "archive", "update"]);
    const row = replicaOf(page.replies).row("docGrants", grantId);
    expect(row?.data.docTitle).toBe("Quartz brief final");
  });

  it("delivers every operation of an unreadable grant with no archive as an exit", async () => {
    const x = await setup();
    const { t, s, w, as, olivia, scopeB, pullAll } = x;
    const erin = await x.join("Erin", s.teamB);
    const docId = await x.createDoc("Quartz brief");
    const grantId = newLogicalId();
    await olivia.mutation(api.docGrants.grantToTeam, {
      ...w,
      operationId: newLogicalId(),
      grantId,
      docId,
      granteeTeamId: s.teamB,
      role: "view",
    });
    await x.updateDoc(docId, { title: "Quartz brief v2" });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("docGrants")
        .withIndex("by_logical_id", (q) => q.eq("id", grantId))
        .first();
      await ctx.db.delete(row!._id);
    });

    const page = await pullAll(as(erin));
    expect(page.text).not.toContain("quartz");
    const delivered = page.of(grantId, scopeB);
    expect(delivered).toHaveLength(2);
    for (const op of delivered) expect(op).toMatchObject(exitOf(op));
    expect(replicaOf(page.replies).row("docGrants", grantId)).toBeUndefined();
  });

  it("gives a reader of the team an item returned to the full current row", async () => {
    const x = await setup();
    const { s, as, olivia, scopeA, pullAll, move, retitle, fetchRoot } = x;
    const issueId = await x.issue(olivia, s.teamA, { title: "First title" });
    await retitle(issueId, "Second title");
    await move(issueId, s.teamB);
    await retitle(issueId, "Title in B");
    await move(issueId, s.teamA);
    await retitle(issueId, "Final title");

    const alice = as(s.alice);
    const page = await pullAll(alice);
    const delivered = page.of(issueId, scopeA);
    const left = delivered.findIndex((op) => op.kind === "exit" && op.rootRev === 3);
    for (const op of delivered.slice(0, left)) expect(op).toMatchObject(exitOf(op));
    expect(delivered.slice(left + 1).map((op) => op.kind)).toEqual(["enter", "update"]);
    const current = await fetchRoot(alice, "issue", issueId);
    if (current.kind !== "ok") throw new Error("unreachable");
    const row = replicaOf(page.replies).row("issues", issueId);
    const { updatedAt: _, ...expected } = current.row;
    expect(row?.data).toMatchObject(expected);
  });

  it("gives a member of both teams the item in its new team and keeps the issue history", async () => {
    const x = await setup();
    const { s, w, as, olivia, scopeB, pullAll, move, retitle } = x;
    const issueId = await x.issue(olivia, s.teamA, { title: "Original title" });
    await retitle(issueId, "Renamed title");
    await move(issueId, s.teamB);

    const bob = as(s.bob);
    const page = await pullAll(bob);
    expect(replicaOf(page.replies).row("issues", issueId)).toMatchObject({
      scopeKey: scopeB,
      data: { title: "Renamed title" },
    });
    const history = JSON.stringify(
      await bob.query(api.issues.listIssueActivity, { ...w, issueId }),
    );
    expect(history).toContain("Original title");
    expect(history).toContain("Renamed title");
  });

  it("delivers notifications of a team the recipient cannot read as exits", async () => {
    const x = await setup();
    const { t, s, w, as, olivia, pullAll } = x;
    const issueId = await x.issue(olivia, s.teamA, {
      title: "Quartz rollout",
      assigneeMemberId: s.bob.memberId,
    });
    await olivia.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body: "@Bob the quartz detail",
    });
    const ids = (await t.run((ctx) => ctx.db.query("notifications").collect())).map(
      (row) => row.id,
    );
    expect(ids.length).toBeGreaterThan(1);
    const notificationOps = (page: Awaited<ReturnType<typeof pullAll>>) =>
      page.ops.filter((op) => op.rootKind === "notification");

    const bob = as(s.bob);
    const before = await pullAll(bob);
    expect(before.text).toContain("quartz");

    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });
    const after = await pullAll(bob);
    expect(after.text).not.toContain("quartz");
    expect(notificationOps(after).map((op) => [op.seq, op.operationId])).toEqual(
      notificationOps(before).map((op) => [op.seq, op.operationId]),
    );
    for (const op of notificationOps(after)) expect(op).toMatchObject(exitOf(op));
    const replica = replicaOf(after.replies);
    for (const id of ids) expect(replica.row("notifications", id)).toBeUndefined();
    for (const id of ids) expect(replica.hydrate).not.toContain(id);

    const dana = await x.join("Dana", s.teamA);
    expect(notificationOps(await pullAll(as(dana)))).toEqual([]);

    await olivia.mutation(api.teams.addTeamMember, {
      ...w,
      teamId: s.teamA,
      memberId: s.bob.memberId,
    });
    expect(notificationOps(await pullAll(bob))).toEqual(notificationOps(before));
  });

  it("ends a page at the root limit and drains every operation", async () => {
    const x = await setup();
    const { t, s, as, heads, pull, scopeA, scopeB } = x;
    const scopes = ["ws", `user:${s.bob.memberId}`, scopeA, scopeB] as const;
    await t.run(async (ctx) => {
      for (const scope of scopes) {
        for (let i = 0; i < 200; i++) {
          const id = newLogicalId();
          await appendOperationWith(
            ctx.db,
            s.workspaceId,
            { kind: "system", id: "system" },
            {
              kind: "update",
              scopeKey: scope as "ws",
              rootKind: "doc",
              rootId: id,
              rootRev: 1,
              entityKind: "doc",
              entityId: id,
              patch: {},
            },
          );
        }
      }
    });

    const bob = as(s.bob);
    const start = await heads(bob);
    const cursors = Object.fromEntries(scopes.map((scope) => [scope, 0]));
    const seen: Record<string, number[]> = {};
    const rootsPerCall: number[] = [];
    for (let call = 0; call < 10; call++) {
      const reply = await pull(bob, start.accessVersion, { ...cursors });
      if (reply.kind !== "ok") throw new Error("unreachable");
      const ops = reply.scopes.flatMap((scope) => scope.ops);
      rootsPerCall.push(
        new Set(ops.filter((op) => op.rootKind === "doc").map((op) => op.rootId)).size,
      );
      for (const scope of reply.scopes) {
        for (const op of scope.ops) {
          (seen[scope.scopeKey] ??= []).push(op.seq);
          cursors[scope.scopeKey] = op.seq;
        }
      }
      if (!reply.scopes.some((scope) => scope.hasMore)) break;
    }

    expect(rootsPerCall[0]).toBe(MAX_PULL_ROOTS);
    expect(Math.max(...rootsPerCall)).toBe(MAX_PULL_ROOTS);
    expect(cursors).toEqual(start.heads);
    for (const scope of scopes) {
      expect(seen[scope]).toEqual(Array.from({ length: start.heads[scope]! }, (_, i) => i + 1));
    }
  });
});
