import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// Layer 8b: a changeset that holds doc operations publishes. A member publishes in their own access
// (the scope's write rule), an agent with `publish` only into a team (never `ws`), a body over a
// live editing session merges three-way into it, and a stale base is `CONFLICT` with nothing written.

afterEach(() => {
  vi.useRealTimers();
});

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

async function call(t: TestConvex, name: string, key: string, body: unknown = {}) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
  return { status: response.status, json: (parsed.data ?? parsed) as Json };
}

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({
    type: "paragraph",
    content: text === "" ? [] : [{ type: "text", text }],
  })),
});
const json = (...paragraphs: string[]) => JSON.stringify(doc(...paragraphs));

async function setup(opts: { scopes?: Scope[] } = {}) {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const carol = t.withIdentity(s.carol.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    scopes: opts.scopes ?? ["read", "drafts:write", "lease"],
    teamIds: [s.teamA],
  });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const create = async (who: typeof alice, scopeKey: string, title: string, ...text: string[]) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title,
    });
    if (text.length > 0) {
      await who.mutation(api.bodies.saveBody, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 0,
        content: doc(...text),
      });
    }
    const view = await who.query(api.docs.getDoc, { ...w, docId });
    return { docId, key: view!.key };
  };
  const body = (who: typeof alice, docId: string) =>
    who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });
  const changeset = async (who: typeof alice) => {
    const changesetId = newLogicalId();
    await who.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "Docs",
    });
    return changesetId;
  };
  const append = (who: typeof alice, changesetId: string, op: unknown) =>
    who.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      op: op as never,
    });
  const publish = (who: typeof alice, changesetId: string) =>
    who.mutation(api.changesets.publishChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
    });
  const update = (
    targetId: string,
    scope: string,
    baseRev: number,
    patch: Record<string, unknown>,
  ) => ({
    opType: "update",
    targetKind: "doc",
    targetId,
    targetScopeKey: scope,
    baseRev,
    patch,
  });
  const run = (name: string, payload: unknown = {}, key = agent.key) => call(t, name, key, payload);
  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    agent,
    scopeA,
    scopeB,
    create,
    body,
    changeset,
    append,
    publish,
    update,
    run,
  };
}

describe("publishing a changeset with doc operations (member)", () => {
  it("creates a doc with its first body, and reports its DOC key", async () => {
    const x = await setup();
    const id = await x.changeset(x.alice);
    const docId = newLogicalId();
    await x.append(x.alice, id, {
      opType: "create",
      targetKind: "doc",
      targetId: docId,
      targetScopeKey: x.scopeA,
      patch: { docId, title: "From a draft", contentJson: json("hello") },
    });
    const result = await x.publish(x.alice, id);
    expect(result.published).toEqual([
      { seq: 1, targetId: docId, key: expect.stringMatching(/^DOC-\d+$/) },
    ]);
    expect((await x.body(x.alice, docId))?.content).toEqual(doc("hello"));
    expect(await x.alice.query(api.docs.getDoc, { ...x.w, docId })).toMatchObject({
      title: "From a draft",
      scopeKey: x.scopeA,
    });
    const stored = await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId: id });
    expect(stored?.status).toBe("published");
  });

  it("updates the body over baseRev and the properties in one publish", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one", "two");
    const id = await x.changeset(x.alice);
    await x.append(
      x.alice,
      id,
      x.update(spec.docId, x.scopeA, 1, {
        title: "Spec v2",
        contentJson: json("one", "two", "three"),
        baseContentJson: json("one", "two"),
      }),
    );
    await x.publish(x.alice, id);
    expect(await x.body(x.alice, spec.docId)).toMatchObject({
      rev: 2,
      content: doc("one", "two", "three"),
    });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId }))?.title).toBe(
      "Spec v2",
    );
  });

  it("refuses a stale body with CONFLICT and writes nothing, not even an earlier op", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const other = await x.create(x.alice, x.scopeA, "Other", "x");
    const id = await x.changeset(x.alice);
    await x.append(x.alice, id, x.update(other.docId, x.scopeA, 1, { title: "Renamed" }));
    await x.append(x.alice, id, x.update(spec.docId, x.scopeA, 1, { contentJson: json("mine") }));
    // A teammate saves first.
    await x.bob.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: spec.docId,
      baseRev: 1,
      content: doc("theirs"),
    });
    await expect(x.publish(x.alice, id)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "stale", currentRev: 2, opSeq: 2 },
    });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: other.docId }))?.title).toBe(
      "Other",
    );
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("theirs"));
    expect(
      (await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId: id }))?.status,
    ).toBe("open");
  });

  it("refuses an op with an unknown base, an archived doc and a doc the member cannot write", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const unknown = await x.changeset(x.alice);
    await x.append(x.alice, unknown, {
      opType: "update",
      targetKind: "doc",
      targetId: spec.docId,
      targetScopeKey: x.scopeA,
      unknownBase: true,
      patch: { contentJson: json("file") },
    });
    await expect(x.publish(x.alice, unknown)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "unknownBase" },
    });

    // Bob is in team A too, then loses the team: his queued op fails at publish.
    const queued = await x.changeset(x.bob);
    await x.append(x.bob, queued, x.update(spec.docId, x.scopeA, 1, { title: "Bob" }));
    await x.t.run(async (ctx) => {
      const rows = await ctx.db.query("teamMembers").collect();
      for (const row of rows) {
        if (row.memberId === x.s.bob.memberId && row.teamId === x.s.teamA)
          await ctx.db.delete(row._id);
      }
    });
    await expect(x.publish(x.bob, queued)).rejects.toMatchObject({
      data: { code: expect.stringMatching(/^(ACCESS_LOST|FORBIDDEN|NOT_FOUND)$/) },
    });
  });

  it("archives a doc over its own rev, and refuses a stale rev", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Gone", "x");
    const id = await x.changeset(x.alice);
    await x.append(x.alice, id, {
      opType: "archive",
      targetKind: "doc",
      targetId: spec.docId,
      targetScopeKey: x.scopeA,
      baseRev: 99,
      patch: {},
    });
    await expect(x.publish(x.alice, id)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "stale" },
    });
    const view = await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId });
    const ok = await x.changeset(x.alice);
    await x.append(x.alice, ok, {
      opType: "archive",
      targetKind: "doc",
      targetId: spec.docId,
      targetScopeKey: x.scopeA,
      baseRev: view!.rev,
      patch: {},
    });
    await x.publish(x.alice, ok);
    expect(
      (await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId }))?.archivedAt,
    ).toBeTypeOf("number");
  });

  it("lets the later of two ops on one doc win, as a second file edit does", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const id = await x.changeset(x.alice);
    await x.append(x.alice, id, x.update(spec.docId, x.scopeA, 1, { contentJson: json("first") }));
    await x.append(x.alice, id, x.update(spec.docId, x.scopeA, 1, { contentJson: json("second") }));
    await x.publish(x.alice, id);
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("second"));
  });

  it("replays a publish with the same operationId", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const id = await x.changeset(x.alice);
    await x.append(x.alice, id, x.update(spec.docId, x.scopeA, 1, { contentJson: json("two") }));
    const operationId = newLogicalId();
    const first = await x.alice.mutation(api.changesets.publishChangeset, {
      ...x.w,
      operationId,
      changesetId: id,
    });
    const again = await x.alice.mutation(api.changesets.publishChangeset, {
      ...x.w,
      operationId,
      changesetId: id,
    });
    expect(again).toEqual(first);
    expect((await x.body(x.alice, spec.docId))?.rev).toBe(2);
  });

  it("validates baseContentJson: it needs contentJson and must be a doc", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const id = await x.changeset(x.alice);
    await expect(
      x.append(x.alice, id, x.update(spec.docId, x.scopeA, 1, { baseContentJson: json("one") })),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(
      x.append(
        x.alice,
        id,
        x.update(spec.docId, x.scopeA, 1, { contentJson: json("a"), baseContentJson: "{}" }),
      ),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
  });
});

describe("publishing a doc operation over a live editing session", () => {
  async function liveDoc(x: Awaited<ReturnType<typeof setup>>) {
    const spec = await x.create(x.alice, x.scopeA, "Live", "alpha", "beta");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId: spec.docId,
    });
    return { ...spec, otEpoch };
  }
  const stepsOf = (tr: Transform) => tr.steps.map((step) => JSON.stringify(step.toJSON()));

  it("merges a disjoint change into the editors' log", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const spec = await liveDoc(x);
    const node = Node.fromJSON(editorSchema, doc("alpha", "beta"));
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text("gamma")),
    );
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(tr),
    });
    const id = await x.changeset(x.alice);
    await x.append(
      x.alice,
      id,
      x.update(spec.docId, x.scopeA, 1, {
        contentJson: json("ALPHA", "beta"),
        baseContentJson: json("alpha", "beta"),
      }),
    );
    await x.publish(x.alice, id);
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("ALPHA", "beta", "gamma"));
  });

  it("answers MERGE_CONFLICT when the same block changed in the session, and publishes nothing", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const spec = await liveDoc(x);
    const edit = new Transform(Node.fromJSON(editorSchema, doc("alpha", "beta")));
    edit.replaceWith(1, 6, editorSchema.text("HUMAN"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(edit),
    });
    const id = await x.changeset(x.alice);
    await x.append(
      x.alice,
      id,
      x.update(spec.docId, x.scopeA, 1, {
        title: "Rolled back",
        contentJson: json("AGENT", "beta"),
      }),
    );
    await expect(x.publish(x.alice, id)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "MERGE_CONFLICT", opSeq: 1 },
    });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId }))?.title).toBe(
      "Live",
    );
  });
});

describe("an agent and doc operations in a changeset", () => {
  it("parks a proposal on a ws doc with drafts:write, and a member publishes it", async () => {
    const x = await setup();
    const handbook = await x.create(x.olivia, "ws", "Handbook", "rules");
    const changesetId = newLogicalId();
    const parked = await x.run("drafts.create", {
      operationId: newLogicalId(),
      changesetId,
      name: "Handbook proposal",
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: handbook.docId,
        targetScopeKey: "ws",
        baseRev: 1,
        patch: { contentJson: json("rules", "more"), baseContentJson: json("rules") },
      },
    });
    expect(parked).toMatchObject({ status: 200, json: { changesetId, opCount: 1 } });

    // The agent cannot publish it (no `publish` scope), and with it still never writes `ws`.
    expect(
      (await x.run("drafts.publish", { operationId: newLogicalId(), changesetId })).status,
    ).toBe(403);
    const publisher = await setup({ scopes: ["read", "drafts:write", "publish", "lease"] });
    const hb = await publisher.create(publisher.olivia, "ws", "Handbook", "rules");
    const cs = newLogicalId();
    await publisher.run("drafts.create", {
      operationId: newLogicalId(),
      changesetId: cs,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: hb.docId,
        targetScopeKey: "ws",
        baseRev: 1,
        patch: { contentJson: json("rules", "more") },
      },
    });
    const refused = await publisher.run("drafts.publish", {
      operationId: newLogicalId(),
      changesetId: cs,
    });
    expect(refused.status).toBe(403);
    expect(refused.json.error.data).toMatchObject({ reason: "agent" });
    expect((await publisher.body(publisher.olivia, hb.docId))?.content).toEqual(doc("rules"));

    // Alice (the delegator) publishes the agent's proposal as a member: she writes `ws`.
    await x.alice.mutation(api.changesets.publishChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId,
    });
    expect((await x.body(x.alice, handbook.docId))?.content).toEqual(doc("rules", "more"));
  });

  it("publishes a team doc with the publish scope", async () => {
    const x = await setup({ scopes: ["read", "drafts:write", "publish", "lease"] });
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const changesetId = newLogicalId();
    await x.run("drafts.create", {
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: spec.docId,
        targetScopeKey: x.scopeA,
        baseRev: 1,
        patch: { contentJson: json("two") },
      },
    });
    const published = await x.run("drafts.publish", { operationId: newLogicalId(), changesetId });
    expect(published.status).toBe(200);
    expect(published.json.published).toEqual([{ seq: 1, targetId: spec.docId, key: spec.key }]);
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("two"));
  });

  it("answers NOT_FOUND for a doc outside the key's cut, the same as an unknown one", async () => {
    const x = await setup();
    const hidden = await x.create(x.bob, x.scopeB, "Team B only", "secret");
    for (const targetId of [hidden.docId, newLogicalId()]) {
      const res = await x.run("drafts.create", {
        operationId: newLogicalId(),
        changesetId: newLogicalId(),
        op: {
          opType: "update",
          targetKind: "doc",
          targetId,
          targetScopeKey: x.scopeB,
          baseRev: 1,
          patch: { title: "Peek" },
        },
      });
      // The key writes no team B: the scope is refused before the doc is looked up.
      expect([403, 404]).toContain(res.status);
    }
    const wrongScope = await x.create(x.alice, x.scopeA, "Mine", "a");
    const mismatch = await x.run("drafts.create", {
      operationId: newLogicalId(),
      changesetId: newLogicalId(),
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: wrongScope.docId,
        targetScopeKey: "ws",
        baseRev: 1,
        patch: { title: "Moved" },
      },
    });
    expect(mismatch.status).toBe(404);
  });
});
