import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { restoreDoc, deleteDoc } from "../convex/model/docs";
import { deleteIssues, restoreIssues } from "../convex/model/issueTrash";
import { loadIssue } from "../convex/model/issues";
import { claimLease, releaseAgentLease, renewLease } from "../convex/model/leases";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace } from "./helpers";

// Trash, server half: `issues:deleteIssues` / `restoreIssues` and `docs:deleteDoc` / `restoreDoc`,
// and every write a trashed item refuses. The pull request link cases live in
// `githubLinking.test.ts`, which holds the fake GitHub.

const content = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

/** The steps that append `text` as a new paragraph to `json`. */
function appendParagraph(json: unknown, text: string): string[] {
  const node = Node.fromJSON(editorSchema, json);
  const tr = new Transform(node);
  tr.insert(node.content.size, editorSchema.nodes.paragraph.create(null, editorSchema.text(text)));
  return tr.steps.map((step) => JSON.stringify(step.toJSON()));
}

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: { code?: string; reason?: string; field?: string } }).data ?? null;
  }
}

/**
 * Olivia (owner, leads A and B), Alice (member of A), Bob (member of A and B) and Carol (admin, in
 * no team: she reads team rows and cannot write them).
 */
async function setup() {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const carol = t.withIdentity(s.carol.identity);
  type Who = typeof alice;
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const privateScope = `user:${s.alice.memberId}`;

  const createIssue = async (
    extra: {
      teamId?: string;
      parentIssueId?: string;
      sprintId?: string;
      specDocId?: string;
      who?: Who;
    } = {},
  ) => {
    const { teamId = s.teamA, who = olivia, ...rest } = extra;
    const issueId = newLogicalId();
    await who.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title: "Work",
      ...rest,
    });
    return issueId;
  };
  const createDoc = async (who: Who, scopeKey: string, folderId?: string) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title: "Spec",
      ...(folderId === undefined ? {} : { folderId }),
    });
    await who.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: content("hello"),
    });
    return docId;
  };

  const trash = (who: Who, issueIds: string[], operationId = newLogicalId()) =>
    who.mutation(api.issues.deleteIssues, { ...w, operationId, issueIds });
  const restore = (who: Who, issueIds: string[], operationId = newLogicalId()) =>
    who.mutation(api.issues.restoreIssues, { ...w, operationId, issueIds });
  const trashDoc = (who: Who, docId: string, operationId = newLogicalId()) =>
    who.mutation(api.docs.deleteDoc, { ...w, operationId, docId });
  const restoreDocOf = (who: Who, docId: string, operationId = newLogicalId()) =>
    who.mutation(api.docs.restoreDoc, { ...w, operationId, docId });
  const update = (who: Who, issueId: string, patch: Record<string, unknown>) =>
    who.mutation(api.issues.updateIssue, { ...w, operationId: newLogicalId(), issueId, patch });

  const issueRow = (id: string) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first())!,
    );
  const docRow = (id: string) =>
    t.run(
      async (ctx) =>
        (await ctx.db
          .query("docs")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first())!,
    );
  const opsOf = (rootId: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((op) => op.rootId === rootId),
    );
  const listed = async () =>
    (await olivia.query(api.issues.listTeamIssues, { ...w, teamId: s.teamA })).map((row) => row.id);

  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    scopeA,
    scopeB,
    privateScope,
    createIssue,
    createDoc,
    trash,
    restore,
    trashDoc,
    restoreDocOf,
    update,
    issueRow,
    docRow,
    opsOf,
    listed,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("delete and restore round trips", () => {
  it("moves a team issue to the Trash and back, with one operation each", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const before = await x.issueRow(id);

    const op = newLogicalId();
    expect(await x.trash(x.alice, [id], op)).toEqual({ changed: [id], skipped: [] });
    const trashed = await x.issueRow(id);
    expect(trashed.deletedAt).toEqual(expect.any(Number));
    expect(trashed.archivedAt).toBe(trashed.deletedAt);
    expect(trashed.rev).toBe(before.rev + 1);
    expect(await x.listed()).not.toContain(id);
    expect((await x.opsOf(id)).at(-1)).toMatchObject({
      operationId: `${op}:${id}`,
      kind: "archive",
      rootRev: trashed.rev,
      patch: { archivedAt: trashed.archivedAt, deletedAt: trashed.deletedAt },
    });

    expect(await x.restore(x.alice, [id])).toEqual({ changed: [id], skipped: [] });
    const restored = await x.issueRow(id);
    expect(restored).not.toHaveProperty("deletedAt");
    expect(restored).not.toHaveProperty("archivedAt");
    expect(await x.listed()).toContain(id);
    expect((await x.opsOf(id)).at(-1)).toMatchObject({
      kind: "update",
      rootRev: restored.rev,
      patch: { archivedAt: null, deletedAt: null },
    });
  });

  it.each(["team", "private"] as const)("moves a %s doc to the Trash and back", async (kind) => {
    const x = await setup();
    const scope = kind === "team" ? x.scopeA : x.privateScope;
    const docId = await x.createDoc(x.alice, scope);

    await x.trashDoc(x.alice, docId);
    const trashed = await x.docRow(docId);
    expect(trashed.deletedAt).toEqual(expect.any(Number));
    expect(trashed.archivedAt).toBe(trashed.deletedAt);
    expect((await x.opsOf(docId)).at(-1)).toMatchObject({
      kind: "archive",
      scopeKey: scope,
      rootRev: trashed.rev,
      patch: { archivedAt: trashed.archivedAt, deletedAt: trashed.deletedAt },
    });

    await x.restoreDocOf(x.alice, docId);
    const restored = await x.docRow(docId);
    expect(restored).not.toHaveProperty("deletedAt");
    expect(restored).not.toHaveProperty("archivedAt");
    expect((await x.opsOf(docId)).at(-1)).toMatchObject({
      kind: "update",
      rootRev: restored.rev,
      patch: { archivedAt: null, deletedAt: null },
    });
  });

  it("does not let another member see or restore a private doc", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.privateScope);
    await x.trashDoc(x.alice, docId);
    for (const who of [x.bob, x.olivia]) {
      expect(await errorOf(() => x.restoreDocOf(who, docId))).toMatchObject({ code: "NOT_FOUND" });
      expect(await errorOf(() => x.trashDoc(who, docId))).toMatchObject({ code: "NOT_FOUND" });
      expect(await who.query(api.docs.getDoc, { ...x.w, docId })).toBeNull();
    }
    expect((await x.docRow(docId)).deletedAt).toBeDefined();
  });

  it("refuses a doc to a member who cannot write its scope", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    expect(await errorOf(() => x.trashDoc(x.carol, docId))).toMatchObject({ code: "FORBIDDEN" });
    expect(await x.docRow(docId)).not.toHaveProperty("deletedAt");
    await x.trashDoc(x.alice, docId);
    expect(await errorOf(() => x.restoreDocOf(x.carol, docId))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("deletes an archived item and keeps its archivedAt; restore brings back an archived one", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.alice.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: id,
    });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.w, operationId: newLogicalId(), docId });
    const archivedIssue = (await x.issueRow(id)).archivedAt;
    const archivedDoc = (await x.docRow(docId)).archivedAt;

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    expect(await x.trash(x.alice, [id])).toEqual({ changed: [id], skipped: [] });
    await x.trashDoc(x.alice, docId);
    const issue = await x.issueRow(id);
    const doc = await x.docRow(docId);
    expect(issue.archivedAt).toBe(archivedIssue);
    expect(issue.deletedAt).toBeGreaterThan(issue.archivedAt!);
    expect(doc.archivedAt).toBe(archivedDoc);
    expect(doc.deletedAt).toBeGreaterThan(doc.archivedAt!);

    // An item that was only archived is restored too.
    const other = await x.createIssue();
    const otherDoc = await x.createDoc(x.alice, x.scopeA);
    await x.alice.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: other,
    });
    await x.alice.mutation(api.docs.archiveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId: otherDoc,
    });
    expect(await x.restore(x.alice, [other])).toEqual({ changed: [other], skipped: [] });
    await x.restoreDocOf(x.alice, otherDoc);
    expect(await x.issueRow(other)).not.toHaveProperty("archivedAt");
    expect(await x.docRow(otherDoc)).not.toHaveProperty("archivedAt");
  });
});

describe("replays and batches", () => {
  it("changes nothing on a replayed issue call and answers the same", async () => {
    const x = await setup();
    const a = await x.createIssue();
    const b = await x.createIssue();
    await x.trash(x.alice, [b]);
    const op = newLogicalId();
    const first = await x.trash(x.alice, [a, b], op);
    expect(first).toEqual({ changed: [a], skipped: [b] });

    const snapshot = async () => ({
      rows: [await x.issueRow(a), await x.issueRow(b)],
      ops: [...(await x.opsOf(a)), ...(await x.opsOf(b))].length,
    });
    // `b` comes back before the replay: the call already ran, so it stays.
    await x.restore(x.alice, [b]);
    const after = await snapshot();
    expect(await x.trash(x.alice, [a, b], op)).toEqual(first);
    expect(await snapshot()).toEqual(after);

    const back = newLogicalId();
    const restored = await x.restore(x.alice, [a, b], back);
    expect(restored).toEqual({ changed: [a], skipped: [b] });
    const afterRestore = await snapshot();
    expect(await x.restore(x.alice, [a, b], back)).toEqual(restored);
    expect(await snapshot()).toEqual(afterRestore);

    // One operationId is one call: a restore cannot reuse the delete's.
    expect(await errorOf(() => x.restore(x.alice, [a], op))).toMatchObject({ code: "CONFLICT" });
  });

  it("changes nothing on a replayed doc call, and refuses another call's operationId", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const op = newLogicalId();
    await x.trashDoc(x.alice, docId, op);
    const trashed = await x.docRow(docId);
    await x.trashDoc(x.alice, docId, op);
    expect(await x.docRow(docId)).toEqual(trashed);

    const back = newLogicalId();
    await x.restoreDocOf(x.alice, docId, back);
    const restored = await x.docRow(docId);
    await x.restoreDocOf(x.alice, docId, back);
    // The delete replayed after the restore still changes nothing.
    await x.trashDoc(x.alice, docId, op);
    expect(await x.docRow(docId)).toEqual(restored);

    const archive = newLogicalId();
    await x.alice.mutation(api.docs.archiveDoc, { ...x.w, operationId: archive, docId });
    expect(await errorOf(() => x.trashDoc(x.alice, docId, archive))).toMatchObject({
      code: "CONFLICT",
    });
    const rename = newLogicalId();
    await x.restoreDocOf(x.alice, docId);
    await x.alice.mutation(api.docs.updateDoc, {
      ...x.w,
      operationId: rename,
      docId,
      patch: { title: "Renamed" },
    });
    expect(await errorOf(() => x.restoreDocOf(x.alice, docId, rename))).toMatchObject({
      code: "CONFLICT",
    });
  });

  it("skips missing and already deleted ids, and one forbidden id refuses the call", async () => {
    const x = await setup();
    const live = await x.createIssue();
    const gone = await x.createIssue();
    const inB = await x.createIssue({ teamId: x.s.teamB });
    const missing = newLogicalId();
    await x.trash(x.olivia, [gone]);
    const goneRow = await x.issueRow(gone);

    // Alice is not in team B (she cannot even read it), Carol reads team A without writing it.
    for (const [who, ids] of [
      [x.alice, [live, inB]],
      [x.carol, [missing, live]],
    ] as const) {
      expect(await errorOf(() => x.trash(who, [...ids]))).toMatchObject({ code: "FORBIDDEN" });
      expect(await errorOf(() => x.restore(who, [...ids, gone]))).toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await x.issueRow(live)).not.toHaveProperty("deletedAt");
    expect(await x.issueRow(inB)).not.toHaveProperty("deletedAt");
    expect(await x.issueRow(gone)).toEqual(goneRow);

    expect(await x.trash(x.alice, [missing, gone, live])).toEqual({
      changed: [live],
      skipped: [missing, gone],
    });
    expect(await x.issueRow(gone)).toEqual(goneRow);
    await x.restore(x.alice, [live]);
    expect(await x.restore(x.alice, [missing, live, gone])).toEqual({
      changed: [gone],
      skipped: [missing, live],
    });
  });

  it("takes 1 to 50 distinct ids", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const many = (count: number) => Array.from({ length: count }, () => newLogicalId());
    for (const call of [x.trash, x.restore]) {
      for (const ids of [[], many(51), [id, id]]) {
        expect(await errorOf(() => call(x.alice, ids))).toMatchObject({
          code: "VALIDATION",
          field: "issueIds",
        });
      }
      expect(await errorOf(() => call(x.alice, [id], "nope"))).toMatchObject({
        code: "VALIDATION",
        field: "operationId",
      });
    }
    expect((await x.trash(x.alice, [...many(49), id])).changed).toEqual([id]);
  });

  it("restores at the trial cap", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc(x.alice, x.scopeA);
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    vi.stubEnv("TRIAL_MAX_ISSUES_PER_WORKSPACE", "1");
    vi.stubEnv("TRIAL_MAX_DOCS_PER_WORKSPACE", "1");
    await x.trash(x.alice, [id]);
    await x.trashDoc(x.alice, docId);
    expect(await errorOf(() => x.createIssue())).toMatchObject({ code: "TRIAL_LIMIT_REACHED" });
    expect(await errorOf(() => x.createDoc(x.alice, x.scopeA))).toMatchObject({
      code: "TRIAL_LIMIT_REACHED",
    });
    expect((await x.restore(x.alice, [id])).changed).toEqual([id]);
    await x.restoreDocOf(x.alice, docId);
    expect(await x.docRow(docId)).not.toHaveProperty("deletedAt");
  });

  it("refuses an agent on all four functions", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
    });
    const issues = () => ({ operationId: newLogicalId(), issueIds: [id] });
    const doc = () => ({ operationId: newLogicalId(), docId });
    const calls = [
      () => runAsAgent(x.t, agent.keyHash, (ctx) => deleteIssues(ctx, ctx.access, issues())),
      () => runAsAgent(x.t, agent.keyHash, (ctx) => restoreIssues(ctx, ctx.access, issues())),
      () => runAsAgent(x.t, agent.keyHash, (ctx) => deleteDoc(ctx, ctx.access, doc())),
      () => runAsAgent(x.t, agent.keyHash, (ctx) => restoreDoc(ctx, ctx.access, doc())),
    ];
    for (const call of calls) {
      expect(await errorOf(call)).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
    }
    expect(await x.issueRow(id)).not.toHaveProperty("deletedAt");
    expect(await x.docRow(docId)).not.toHaveProperty("deletedAt");
  });
});

describe("a trashed issue takes no writes", () => {
  const comment = (x: Awaited<ReturnType<typeof setup>>, issueId: string) =>
    x.alice.mutation(api.comments.addComment, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body: "A note",
    });
  const save = (x: Awaited<ReturnType<typeof setup>>, issueId: string, baseRev = 0) =>
    x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      baseRev,
      content: content("text"),
    });

  it("refuses body saves, comments, updates, moves and being a parent", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const child = await x.createIssue();
    const { commentId } = await comment(x, id);
    await x.trash(x.alice, [id]);

    const refused = {
      save: () => save(x, id),
      addComment: () => comment(x, id),
      editComment: () =>
        x.alice.mutation(api.comments.editComment, {
          ...x.w,
          operationId: newLogicalId(),
          commentId,
          body: "Changed",
        }),
      deleteComment: () =>
        x.alice.mutation(api.comments.deleteComment, {
          ...x.w,
          operationId: newLogicalId(),
          commentId,
        }),
      update: () => x.update(x.alice, id, { title: "New" }),
      move: () =>
        x.olivia.mutation(api.issues.moveIssue, {
          ...x.w,
          operationId: newLogicalId(),
          issueId: id,
          toTeamId: x.s.teamB,
        }),
      parentOnUpdate: () => x.update(x.alice, child, { parentIssueId: id }),
      parentOnCreate: () => x.createIssue({ parentIssueId: id }),
    };
    for (const [name, run] of Object.entries(refused)) {
      expect({ name, error: await errorOf(run) }).toMatchObject({
        name,
        error: { code: "CONFLICT", reason: "deleted" },
      });
    }
  });

  const upload = (
    x: Awaited<ReturnType<typeof setup>>,
    who: Awaited<ReturnType<typeof setup>>["alice"],
    issueId: string,
  ) =>
    who.mutation(api.attachments.generateUploadUrl, {
      ...x.w,
      teamId: x.s.teamA,
      rootKind: "issue",
      rootId: issueId,
      size: 64,
      contentType: "image/png",
    });

  it("refuses an upload, and tells only a writer that the issue is in the Trash", async () => {
    const x = await setup();
    const id = await x.createIssue();
    await x.trash(x.alice, [id]);
    expect(await errorOf(() => upload(x, x.alice, id))).toMatchObject({
      code: "CONFLICT",
      reason: "deleted",
    });
    expect(await errorOf(() => upload(x, x.carol, id))).toMatchObject({ code: "FORBIDDEN" });
    expect(await x.t.run((ctx) => ctx.db.query("attachments").collect())).toEqual([]);
    await x.restore(x.alice, [id]);
    expect((await upload(x, x.alice, id)).uploadUrl).toEqual(expect.any(String));
  });

  it("keeps what an archived issue takes today", async () => {
    const x = await setup();
    const id = await x.createIssue();
    await x.alice.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: id,
    });
    await comment(x, id);
    await save(x, id);
    await upload(x, x.alice, id);
    await x.createIssue({ parentIssueId: id });
  });

  it("releases the lease on delete and refuses a claim and a renewal, not a release", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
    });
    const lease = () => ({ issueId: id, operationId: newLogicalId(), tokenHash: "hash" });
    const claim = () =>
      runAsAgent(x.t, agent.keyHash, async (ctx) =>
        claimLease(ctx, ctx.access, {
          issue: await loadIssue(ctx, ctx.access, id),
          operationId: newLogicalId(),
          tokenHash: "hash",
        }),
      );
    const renew = () =>
      runAsAgent(x.t, agent.keyHash, (ctx) => renewLease(ctx, ctx.access, lease()));
    const release = () =>
      runAsAgent(x.t, agent.keyHash, (ctx) => releaseAgentLease(ctx, ctx.access, lease()));
    const rows = () => x.t.run((ctx) => ctx.db.query("issueLeases").collect());

    await claim();
    const op = newLogicalId();
    await x.trash(x.alice, [id], op);
    const [row] = await rows();
    expect(row!.archivedAt).toEqual(expect.any(Number));
    expect(row).not.toHaveProperty("holder");
    expect((await x.opsOf(row!.id)).at(-1)).toMatchObject({
      operationId: `${op}:${id}:lease`,
      kind: "archive",
    });
    expect(await errorOf(claim)).toMatchObject({ code: "CONFLICT" });
    expect(await errorOf(renew)).toMatchObject({ code: "CONFLICT", reason: "deleted" });
    expect(await errorOf(release)).toMatchObject({ code: "CONFLICT", reason: "not_held" });

    // A holder that outlived the delete (none does today) may still be released, never renewed.
    await x.restore(x.alice, [id]);
    await claim();
    await x.t.run(async (ctx) => {
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first();
      await ctx.db.patch(issue!._id, { archivedAt: 1, deletedAt: 1 });
    });
    expect(await errorOf(renew)).toMatchObject({ code: "CONFLICT", reason: "deleted" });
    expect((await release()).lease.holder).toBeNull();
  });
});

describe("what a restore drops", () => {
  it("clears a closed or archived sprint and keeps an open one", async () => {
    const x = await setup();
    const sprint = async (startsOn: string, endsOn: string) =>
      (
        await x.olivia.mutation(api.sprints.createSprint, {
          ...x.w,
          operationId: newLogicalId(),
          teamId: x.s.teamA,
          startsOn,
          endsOn,
        })
      ).sprintId;
    const closed = await sprint("2027-01-04", "2027-01-17");
    const archived = await sprint("2027-02-01", "2027-02-14");
    const open = await sprint("2027-03-01", "2027-03-14");
    const ids = [
      await x.createIssue({ sprintId: closed }),
      await x.createIssue({ sprintId: archived }),
      await x.createIssue({ sprintId: open }),
    ];
    await x.trash(x.alice, ids);
    await x.t.run(async (ctx) => {
      for (const [id, patch] of [
        [closed, { closedAt: 1 }],
        [archived, { archivedAt: 1 }],
      ] as const) {
        const row = await ctx.db
          .query("sprints")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        await ctx.db.patch(row!._id, patch);
      }
    });

    await x.restore(x.alice, ids);
    expect(await x.issueRow(ids[0]!)).not.toHaveProperty("sprintId");
    expect(await x.issueRow(ids[1]!)).not.toHaveProperty("sprintId");
    expect((await x.issueRow(ids[2]!)).sprintId).toBe(open);
    expect((await x.opsOf(ids[0]!)).at(-1)!.patch).toEqual({
      archivedAt: null,
      deletedAt: null,
      sprintId: null,
      updatedBy: { kind: "member", id: x.s.alice.memberId },
    });
  });

  it("clears a deleted or missing parent, and keeps a live one or one restored with it", async () => {
    const x = await setup();
    const parent = await x.createIssue();
    const child = await x.createIssue({ parentIssueId: parent });
    await x.trash(x.alice, [parent, child]);

    // Both come back in one call, child first: the link stays.
    await x.restore(x.alice, [child, parent]);
    expect((await x.issueRow(child)).parentIssueId).toBe(parent);

    await x.trash(x.alice, [parent, child]);
    await x.restore(x.alice, [child]);
    expect(await x.issueRow(child)).not.toHaveProperty("parentIssueId");
    expect((await x.opsOf(child)).at(-1)!.patch).toMatchObject({ parentIssueId: null });

    // A purged parent.
    const orphanParent = await x.createIssue();
    const orphan = await x.createIssue({ parentIssueId: orphanParent });
    await x.trash(x.alice, [orphan]);
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", orphanParent))
        .first();
      await ctx.db.delete(row!._id);
    });
    await x.restore(x.alice, [orphan]);
    expect(await x.issueRow(orphan)).not.toHaveProperty("parentIssueId");

    // A live parent in a team the restoring member cannot read.
    const inB = await x.createIssue({ teamId: x.s.teamB });
    const crossTeam = await x.createIssue({ parentIssueId: inB });
    await x.trash(x.alice, [crossTeam]);
    await x.restore(x.alice, [crossTeam]);
    expect((await x.issueRow(crossTeam)).parentIssueId).toBe(inB);
  });

  it("drops the rule evaluation state, so rules start fresh", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const kept = await x.createIssue();
    await x.t.run(async (ctx) => {
      for (const issueId of [id, kept]) {
        await ctx.db.insert("ruleEvaluationState", {
          workspaceId: x.s.workspaceId,
          issueId,
          ruleId: newLogicalId(),
          ruleVersion: 1,
          evaluatedAt: 1,
        });
      }
    });
    await x.trash(x.alice, [id]);
    await x.restore(x.alice, [id]);
    const states = await x.t.run((ctx) => ctx.db.query("ruleEvaluationState").collect());
    expect(states.map((state) => state.issueId)).toEqual([kept]);
  });

  it("puts a doc at the scope root when its folder is gone, else keeps the folder", async () => {
    const x = await setup();
    const folder = async (name: string) => {
      const folderId = newLogicalId();
      await x.alice.mutation(api.docFolders.createDocFolder, {
        ...x.w,
        operationId: newLogicalId(),
        folderId,
        scopeKey: x.scopeA,
        name,
      });
      return folderId;
    };
    const kept = await folder("kept");
    const archived = await folder("archived");
    const inKept = await x.createDoc(x.alice, x.scopeA, kept);
    const inArchived = await x.createDoc(x.alice, x.scopeA, archived);
    await x.trashDoc(x.alice, inKept);
    await x.trashDoc(x.alice, inArchived);
    await x.alice.mutation(api.docFolders.archiveDocFolder, {
      ...x.w,
      operationId: newLogicalId(),
      folderId: archived,
    });
    await x.restoreDocOf(x.alice, inKept);
    await x.restoreDocOf(x.alice, inArchived);
    expect((await x.docRow(inKept)).folderId).toBe(kept);
    expect(await x.docRow(inArchived)).not.toHaveProperty("folderId");
    expect((await x.opsOf(inArchived)).at(-1)!.patch).toMatchObject({ folderId: null });
  });

  it("revokes grants and unreadable spec links on doc delete, and does not bring them back", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    await x.alice.mutation(api.docGrants.grantToTeam, {
      ...x.w,
      operationId: newLogicalId(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: x.s.teamB,
      role: "view",
    });
    const issue = await x.createIssue({ teamId: x.s.teamB, specDocId: docId });
    await x.trashDoc(x.alice, docId);
    await x.restoreDocOf(x.alice, docId);
    const grants = await x.t.run((ctx) => ctx.db.query("docGrants").collect());
    expect(grants.map((grant) => grant.archivedAt !== undefined)).toEqual([true]);
    expect(await x.issueRow(issue)).not.toHaveProperty("specDocId");
  });
});

describe("a doc deleted during a live session", () => {
  it("keeps the text typed in OT, ends the session and restores with it", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA);
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(content("hello"), "typed just before #delete"),
    });
    const body = () =>
      x.alice.query(api.bodies.getBody, { ...x.w, rootKind: "doc", rootId: docId });
    // Nothing has materialized the steps yet.
    expect((await body())?.rev).toBe(1);

    await x.trashDoc(x.alice, docId);
    const trashed = await x.docRow(docId);
    expect(trashed).not.toHaveProperty("otSession");
    expect(trashed.otEpoch).toBe(otEpoch + 1);
    expect(trashed.inlineTags).toEqual(["delete"]);
    expect((await x.opsOf(docId)).at(-1)!.patch).toMatchObject({
      otSession: null,
      otEpoch: otEpoch + 1,
      inlineTags: ["delete"],
    });
    await x.t.finishAllScheduledFunctions(() => vi.runAllTimers());

    await x.restoreDocOf(x.alice, docId);
    expect(JSON.stringify((await body())?.content)).toContain("typed just before #delete");
    const again = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    // A new session, on the epoch after the one the delete closed.
    expect(again.otEpoch).toBe(otEpoch + 2);
  });
});
