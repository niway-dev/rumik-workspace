import { newLogicalId } from "@rumik/domain/scope";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { editorSchema } from "@rumik/markdown/schema";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyOp } from "../../application/src/sync/apply";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

// AC7: `docs.inlineTags` is the projection of a saved body's `#tags`, written by every body save and
// OT materialization in the same mutation, and carried to replicas by the doc's own scope feed. The
// manual `docs.tags` are never touched.

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({
    type: "paragraph",
    content: text === "" ? [] : [{ type: "text", text }],
  })),
});

afterEach(() => {
  vi.useRealTimers();
});

async function setup() {
  const x = await feedSetup();
  prosemirrorSyncTest.register(x.t);
  presenceTest.register(x.t);
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice); // team A only
  const bob = as(s.bob); // teams A and B
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const create = async (
    who: typeof alice,
    scopeKey: string,
    extra: Record<string, unknown> = {},
  ) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title: "Spec",
      ...extra,
    });
    return docId;
  };
  const save = (who: typeof alice, docId: string, baseRev: number, ...paragraphs: string[]) =>
    who.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content: doc(...paragraphs),
    });
  const row = (docId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
  /** The doc row as a replica bootstraps it from `scopeKey`, or undefined when it is not there. */
  const replicaRow = async (who: typeof alice, scopeKey: string, docId: string) => {
    const all = await x.bootstrapAll(who, scopeKey);
    return all.rows.find((entry) => entry.table === "docs" && entry.row.id === docId)?.row;
  };
  /** The feed `update` operations of the doc that carry `inlineTags`, as a reader pulls them. */
  const feedTagOps = async (who: typeof alice, scopeKey: string, docId: string) => {
    const { accessVersion } = await x.heads(who);
    const pulled = await x.pull(who, accessVersion, { ...(await warmCursors(who)), [scopeKey]: 0 });
    if (pulled.kind !== "ok") throw new Error("reconcile");
    const scope = pulled.scopes.find((entry) => entry.scopeKey === scopeKey);
    return (scope?.ops ?? []).filter(
      (op) => op.rootId === docId && op.kind === "update" && "inlineTags" in op.patch,
    );
  };
  const warmCursors = async (who: typeof alice) => {
    const { heads } = await x.heads(who);
    return Object.fromEntries(Object.keys(heads).map((scope) => [scope, 0]));
  };
  return { ...x, olivia, alice, bob, scopeA, scopeB, create, save, row, replicaRow, feedTagOps };
}

describe("docs.inlineTags: body save", () => {
  it("projects the tags of a saved body, in order and as keys, and leaves manual tags alone", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, { tags: ["launch", "manual-only"] });
    expect((await x.row(docId))?.inlineTags).toBeUndefined();

    await x.save(x.alice, docId, 0, "Ship #Launch and #Q4-plan", "see #launch again, #fix-1");
    const stored = await x.row(docId);
    expect(stored?.inlineTags).toEqual(["launch", "q4-plan", "fix-1"]);
    expect(stored?.tags).toEqual(["launch", "manual-only"]);

    // The replica's copy of the row (bootstrap) says the same, and `getDoc` too.
    const replica = await x.replicaRow(x.alice, x.scopeA, docId);
    expect(replica).toMatchObject({
      inlineTags: ["launch", "q4-plan", "fix-1"],
      tags: ["launch", "manual-only"],
    });
    const view = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(view?.inlineTags).toEqual(["launch", "q4-plan", "fix-1"]);
  });

  it("uses the shared grammar: headings, colors, numbers, mid-word hashes are not tags", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, "a#b #ff00aa #123 c#d #ok", "# Heading");
    expect((await x.row(docId))?.inlineTags).toEqual(["ok"]);
  });

  it("puts the change on the doc's scope feed with a higher rootRev, and only when tags changed", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const before = (await x.row(docId))!.rev;
    await x.save(x.alice, docId, 0, "#one");
    const ops = await x.feedTagOps(x.alice, x.scopeA, docId);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      kind: "update",
      rootKind: "doc",
      entityKind: "doc",
      patch: { inlineTags: ["one"] },
      rootRev: before + 1,
    });
    expect((await x.row(docId))?.rev).toBe(before + 1);

    // The same tags in a different body: no new operation, no `rev` bump.
    await x.save(x.alice, docId, 1, "#one, rewritten around it");
    expect(await x.feedTagOps(x.alice, x.scopeA, docId)).toHaveLength(1);
    expect((await x.row(docId))?.rev).toBe(before + 1);
  });

  it("removing the last inline tag clears only the inline list; a manual tag of the same name survives", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, { tags: ["launch"] });
    await x.save(x.alice, docId, 0, "#launch");
    expect((await x.row(docId))?.inlineTags).toEqual(["launch"]);

    await x.save(x.alice, docId, 1, "no tags any more");
    const stored = await x.row(docId);
    expect(stored?.inlineTags).toEqual([]);
    expect(stored?.tags).toEqual(["launch"]);

    const ops = await x.feedTagOps(x.alice, x.scopeA, docId);
    expect(ops.map((op) => op.patch)).toEqual([{ inlineTags: ["launch"] }, { inlineTags: [] }]);
    // The operations never mention the manual list.
    expect(ops.every((op) => !("tags" in op.patch))).toBe(true);
    expect(await x.replicaRow(x.alice, x.scopeA, docId)).toMatchObject({
      inlineTags: [],
      tags: ["launch"],
    });
  });

  it("a manual tag edit does not touch inline tags and an inline change does not touch manual tags", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, "#inline");
    await x.alice.mutation(api.docs.updateDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      patch: { tags: ["manual"] },
    });
    expect(await x.row(docId)).toMatchObject({ tags: ["manual"], inlineTags: ["inline"] });
    await x.save(x.alice, docId, 1, "#other");
    expect(await x.row(docId)).toMatchObject({ tags: ["manual"], inlineTags: ["other"] });
  });

  it("caps the projection at 100 tags", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const many = Array.from({ length: 130 }, (_, index) => `#t${index}`).join(" ");
    await x.save(x.alice, docId, 0, many);
    const stored = (await x.row(docId))?.inlineTags ?? [];
    expect(stored).toHaveLength(100);
    expect(stored[0]).toBe("t0");
  });
});

describe("docs.inlineTags: legacy rows", () => {
  it("a row without the field reads as no inline tags and is not rewritten for a tag-free body", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, { tags: ["old"] });
    // The row as it was before the projection existed: `inlineTags` was never written.
    expect(Object.keys((await x.row(docId))!)).not.toContain("inlineTags");
    const rev = (await x.row(docId))!.rev;

    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.inlineTags).toBeUndefined();
    await x.save(x.alice, docId, 0, "nothing tagged here");
    const stored = await x.row(docId);
    expect(stored?.inlineTags).toBeUndefined();
    expect(stored?.rev).toBe(rev);
    expect(await x.feedTagOps(x.alice, x.scopeA, docId)).toEqual([]);

    await x.save(x.alice, docId, 1, "now #tagged");
    expect((await x.row(docId))?.inlineTags).toEqual(["tagged"]);
    expect((await x.row(docId))?.tags).toEqual(["old"]);
  });

  it("an old client that ignores the field still reads the row it always read", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, { tags: ["old"] });
    await x.save(x.alice, docId, 0, "#new");
    const replica = (await x.replicaRow(x.alice, x.scopeA, docId))!;
    // Every field an old client reads is still there with its old meaning.
    expect(replica).toMatchObject({ id: docId, title: "Spec", tags: ["old"], status: "draft" });
  });
});

describe("docs.inlineTags: who can read them", () => {
  it("a team-B doc's inline tags reach team-B readers only; two readers see their own scopes", async () => {
    const x = await setup();
    const docA = await x.create(x.alice, x.scopeA);
    const docB = await x.create(x.bob, x.scopeB);
    await x.save(x.alice, docA, 0, "#only-a");
    await x.save(x.bob, docB, 0, "#secret-b");

    // Alice (team A only): her doc, no trace of team B's tags anywhere in her feed or lookups.
    expect(await x.replicaRow(x.alice, x.scopeA, docA)).toMatchObject({ inlineTags: ["only-a"] });
    const aliceView = JSON.stringify([
      await x.bootstrapAll(x.alice, "ws"),
      await x.bootstrapAll(x.alice, x.scopeA),
      await x.bootstrapAll(x.alice, `user:${x.s.alice.memberId}`),
      await x.feedTagOps(x.alice, x.scopeA, docA),
    ]);
    expect(aliceView).not.toContain("secret-b");
    expect(aliceView).not.toContain(docB);
    await expect(x.bootstrap(x.alice, x.scopeB)).rejects.toMatchObject(code("ACCESS_LOST"));
    expect(await x.alice.query(api.docs.getDoc, { ...x.w, docId: docB })).toBeNull();
    await expect(
      x.alice.query(api.docs.listDocs, { ...x.w, scopeKey: x.scopeB }),
    ).rejects.toMatchObject(code("FORBIDDEN"));

    // Bob (teams A and B) reads both, each from the scope the doc lives in.
    expect(await x.replicaRow(x.bob, x.scopeA, docA)).toMatchObject({ inlineTags: ["only-a"] });
    expect(await x.replicaRow(x.bob, x.scopeB, docB)).toMatchObject({ inlineTags: ["secret-b"] });
    expect((await x.feedTagOps(x.bob, x.scopeB, docB)).map((op) => op.patch)).toEqual([
      { inlineTags: ["secret-b"] },
    ]);
    // ... and a doc stays in its own scope: team A's feed never carries team B's doc.
    expect(await x.replicaRow(x.bob, x.scopeA, docB)).toBeUndefined();
  });

  it("a draft's inline tags stay in its author's user: scope", async () => {
    const x = await setup();
    const draft = await x.create(x.alice, `user:${x.s.alice.memberId}`);
    await x.save(x.alice, draft, 0, "#private-note");
    expect(await x.replicaRow(x.alice, `user:${x.s.alice.memberId}`, draft)).toMatchObject({
      inlineTags: ["private-note"],
    });
    const bobView = JSON.stringify([
      await x.bootstrapAll(x.bob, "ws"),
      await x.bootstrapAll(x.bob, x.scopeA),
      await x.bootstrapAll(x.bob, `user:${x.s.bob.memberId}`),
    ]);
    expect(bobView).not.toContain("private-note");
  });

  it("a team that is only granted the doc gets the title shell and no inline tags", async () => {
    const x = await setup();
    const docA = await x.create(x.alice, x.scopeA);
    await x.save(x.alice, docA, 0, "#internal");
    await x.olivia.mutation(api.docGrants.grantToTeam, {
      ...x.w,
      operationId: newLogicalId(),
      grantId: newLogicalId(),
      docId: docA,
      granteeTeamId: x.s.teamB,
      role: "view",
    });
    const grantee = JSON.stringify(await x.bootstrapAll(x.bob, x.scopeB));
    expect(grantee).toContain(docA); // the shell row is there
    expect(grantee).not.toContain("internal");
  });
});

describe("docs.inlineTags: OT materialization and moves", () => {
  const appendParagraph = (json: unknown, text: string): string[] => {
    const node = Node.fromJSON(editorSchema, json);
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text(text)),
    );
    return tr.steps.map((step) => JSON.stringify(step.toJSON()));
  };

  it("the scheduled materialization projects tags typed in a live session, and their removal", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, { tags: ["manual"] });
    await x.save(x.alice, docId, 0, "start #before");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("start #before"), "typed #live"),
    });
    // Nothing is projected until the job runs: `inlineTags` is a saved-body projection.
    expect((await x.row(docId))?.inlineTags).toEqual(["before"]);

    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.row(docId))?.inlineTags).toEqual(["before", "live"]);
    expect((await x.row(docId))?.tags).toEqual(["manual"]);
    expect((await x.feedTagOps(x.alice, x.scopeA, docId)).at(-1)?.patch).toEqual({
      inlineTags: ["before", "live"],
    });

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("moving a doc out of a live session carries the flushed body's tags in the entering row", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.olivia, x.scopeA);
    await x.save(x.olivia, docId, 0, "#before");
    const { otEpoch } = await x.olivia.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.olivia.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("#before"), "#typed-in-session"),
    });
    const revBefore = (await x.row(docId))!.rev;

    await x.olivia.mutation(api.docs.moveDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      toScopeKey: x.scopeB,
    });
    const moved = (await x.row(docId))!;
    expect(moved.scopeKey).toBe(x.scopeB);
    expect(moved.inlineTags).toEqual(["before", "typed-in-session"]);
    expect(moved.rev).toBe(revBefore + 1);
    // The enter operation is what a team-B replica applies: it carries the tags and a rev above
    // the old row's, so the replica's rev rule keeps it.
    const enter = (await x.operations()).find((op) => op.rootId === docId && op.kind === "enter");
    expect(enter?.rootRev).toBe(moved.rev);
    expect(enter?.patch).toMatchObject({ inlineTags: ["before", "typed-in-session"] });
    expect(await x.replicaRow(x.bob, x.scopeB, docId)).toMatchObject({
      inlineTags: ["before", "typed-in-session"],
    });
  });

  it("publishing a draft carries its inline tags to the workspace", async () => {
    const x = await setup();
    const draft = await x.create(x.alice, `user:${x.s.alice.memberId}`, { tags: ["m"] });
    await x.save(x.alice, draft, 0, "#from-draft");
    await x.alice.mutation(api.docs.publishDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId: draft,
      toScopeKey: "ws",
    });
    expect(await x.replicaRow(x.bob, "ws", draft)).toMatchObject({
      inlineTags: ["from-draft"],
      tags: ["m"],
    });
  });
});

describe("docs.inlineTags: server and replica agree on rev and updatedAt", () => {
  const appendParagraph = (json: unknown, text: string): string[] => {
    const node = Node.fromJSON(editorSchema, json);
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text(text)),
    );
    return tr.steps.map((step) => JSON.stringify(step.toJSON()));
  };

  /**
   * A replica of one doc: bootstrapped now, then fed every later operation of the doc through the
   * application's own apply rules, so what it holds is what a real client would hold.
   */
  async function replicaOf(
    x: Awaited<ReturnType<typeof setup>>,
    who: Awaited<ReturnType<typeof setup>>["alice"],
    scopeKey: string,
    docId: string,
  ) {
    const boot = await x.bootstrapAll(who, scopeKey);
    const bootRow = boot.rows.find((entry) => entry.table === "docs" && entry.row.id === docId);
    let local: LocalRow = {
      table: "docs",
      id: docId,
      scopeKey,
      rev: bootRow!.row.rev as number,
      data: { ...bootRow!.row },
    };
    let cursor = boot.startSeq;
    return {
      /** Pulls what happened since the last call and applies the doc's operations in order. */
      async catchUp() {
        const { heads, accessVersion } = await x.heads(who);
        const cursors = Object.fromEntries(Object.keys(heads).map((scope) => [scope, 0]));
        const pulled = await x.pull(who, accessVersion, { ...cursors, [scopeKey]: cursor });
        if (pulled.kind !== "ok") throw new Error("reconcile");
        const scope = pulled.scopes.find((entry) => entry.scopeKey === scopeKey);
        for (const op of (scope?.ops ?? []) as FeedOp[]) {
          cursor = Math.max(cursor, op.seq);
          if (op.rootId !== docId) continue;
          const applied = applyOp(op, local);
          const upsert = applied.batch.upserts.find((row) => row.id === docId);
          if (upsert !== undefined) local = upsert;
        }
        return local;
      },
    };
  }

  const expectInStep = async (
    x: Awaited<ReturnType<typeof setup>>,
    replica: Awaited<ReturnType<typeof replicaOf>>,
    docId: string,
  ) => {
    const server = (await x.row(docId))!;
    const local = await replica.catchUp();
    expect(local.data.updatedAt).toBe(server.updatedAt);
    expect(local.rev).toBe(server.rev);
    expect(local.data.rev).toBe(server.rev);
    expect(local.data.inlineTags).toEqual(server.inlineTags);
    return server;
  };

  it("a saved body that changes the tags stamps the row with the operation's time", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const created = (await x.row(docId))!;
    const replica = await replicaOf(x, x.alice, x.scopeA, docId);

    await vi.advanceTimersByTimeAsync(5_000);
    await x.save(x.alice, docId, 0, "#one");
    const changed = await expectInStep(x, replica, docId);
    expect(changed.rev).toBe(created.rev + 1);
    expect(changed.updatedAt).toBeGreaterThan(created.updatedAt);
  });

  it("a saved body that keeps the tags writes nothing: row, rev and replica stay put", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, "#one");
    const replica = await replicaOf(x, x.alice, x.scopeA, docId);
    const before = (await x.row(docId))!;
    const opsBefore = (await x.operations()).length;

    await vi.advanceTimersByTimeAsync(5_000);
    await x.save(x.alice, docId, 1, "#one, rewritten around it");
    const after = await expectInStep(x, replica, docId);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.rev).toBe(before.rev);
    // The save adds its pointer operation and nothing else: no inline-tags update.
    const added = (await x.operations()).slice(opsBefore);
    expect(added.filter((op) => op.kind === "update" && op.rootId === docId)).toEqual([]);
  });

  it("a live-session materialization that changes the tags agrees too, and an unchanged one does not move the row", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    await x.save(x.alice, docId, 0, "start #before");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    const replica = await replicaOf(x, x.alice, x.scopeA, docId);

    await vi.advanceTimersByTimeAsync(3_000);
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("start #before"), "typed #live"),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const changed = await expectInStep(x, replica, docId);
    expect(changed.inlineTags).toEqual(["before", "live"]);

    // Text without a tag: the next materialization leaves the row (and so the replica) alone.
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 2,
      clientId: "a",
      steps: appendParagraph(doc("start #before", "typed #live"), "plain words"),
    });
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    const unchanged = await expectInStep(x, replica, docId);
    expect(unchanged.updatedAt).toBe(changed.updatedAt);
    expect(unchanged.rev).toBe(changed.rev);

    await vi.advanceTimersByTimeAsync(70_000);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("saveBody neutralizes persisted mention display names so bodies and revisions store only @member", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    const bodyWithPrivateName = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Owner: " },
            {
              type: "text",
              text: "@Private Display Name",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://mention.rumik.invalid/v1/member/m_secret" },
                },
              ],
            },
          ],
        },
      ],
    };
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      rootKind: "doc",
      rootId: docId,
      operationId: newLogicalId(),
      baseRev: 0,
      content: bodyWithPrivateName,
    });
    const stored = await x.alice.query(api.bodies.getBody, {
      ...x.w,
      rootKind: "doc",
      rootId: docId,
    });
    const serialized = JSON.stringify(stored?.content);
    expect(serialized).not.toContain("Private Display Name");
    expect(serialized).toContain('"@member"');
    expect(serialized).toContain("https://mention.rumik.invalid/v1/member/m_secret");
  });
});
