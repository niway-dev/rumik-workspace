import { applyOp } from "@rumik/application/sync";
import { CLOSED_DRAFT_RETENTION_MS } from "@rumik/domain/docs";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import { mentionTextNode } from "@rumik/markdown/mentions";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { MAX_CHANGESET_OP_BYTES } from "../convex/model/changesets";
import { getDocDraftVersion, listDocDraftVersions } from "../convex/model/draftVersions";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// Publish mode (docs/features/docs-bank.md): a doc whose edits wait in each member's private draft
// until they publish. One gate in `saveBody`, `docs:setDocEditMode`, `changesets:saveDocDraft`, the
// images a draft holds, and what an agent may do with such a doc.

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Json = Record<string, any>;

const para = (text: string) => ({
  type: "paragraph",
  content: text === "" ? [] : [{ type: "text", text }],
});
const doc = (...paragraphs: string[]) => ({ type: "doc", content: paragraphs.map(para) });
const json = (...paragraphs: string[]) => JSON.stringify(doc(...paragraphs));
const EMPTY = { type: "doc", content: [{ type: "paragraph" }] };

const stepsOf = (tr: Transform) => tr.steps.map((step) => JSON.stringify(step.toJSON()));

function appendParagraph(base: unknown, text: string): string[] {
  const node = Node.fromJSON(editorSchema, base);
  const tr = new Transform(node);
  tr.insert(node.content.size, editorSchema.nodes.paragraph.create(null, editorSchema.text(text)));
  return stepsOf(tr);
}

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

async function errorOf(run: () => Promise<unknown>) {
  try {
    await run();
    return null;
  } catch (error) {
    return (error as { data?: Json }).data ?? null;
  }
}

async function setup() {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity); // teams A and B
  const alice = t.withIdentity(s.alice.identity); // team A
  const bob = t.withIdentity(s.bob.identity); // teams A and B
  const carol = t.withIdentity(s.carol.identity); // admin, no team
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    scopes: ["read", "drafts:write", "publish"],
    teamIds: [s.teamA],
  });
  const op = () => ({ ...w, operationId: newLogicalId() });

  const create = async (who: typeof alice, scopeKey: string, ...text: string[]) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title: "Spec" });
    if (text.length > 0) {
      await who.mutation(api.bodies.saveBody, {
        ...op(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 0,
        content: doc(...text),
      });
    }
    return docId;
  };
  const setMode = (who: typeof alice, docId: string, mode: "live" | "publish") =>
    who.mutation(api.docs.setDocEditMode, { ...op(), docId, mode });
  const publishDocIn = async (...text: string[]) => {
    const docId = await create(alice, scopeA, ...(text.length === 0 ? ["one"] : text));
    await setMode(alice, docId, "publish");
    return docId;
  };
  const save = (who: typeof alice, docId: string, baseRev: number, content: unknown, extra = {}) =>
    who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content,
      ...extra,
    });
  const body = (who: typeof alice, docId: string) =>
    who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });
  const view = (who: typeof alice, docId: string) => who.query(api.docs.getDoc, { ...w, docId });
  const row = (docId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
  const operations = () =>
    t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);
  const saveDraft = (
    who: typeof alice,
    docId: string,
    changesetId: string,
    input: Partial<{
      baseRev: number;
      contentJson: string;
      baseContentJson: string;
      expectedSavedAt: number;
      operationId: string;
    }> = {},
  ) =>
    who.mutation(api.changesets.saveDocDraft, {
      ...op(),
      changesetId,
      docId,
      baseRev: 1,
      contentJson: json("one", "mine"),
      baseContentJson: json("one"),
      ...input,
    });
  const changesetOps = (changesetId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changesetId))
        .collect(),
    );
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
    op,
    create,
    setMode,
    publishDocIn,
    save,
    body,
    view,
    row,
    operations,
    saveDraft,
    changesetOps,
    run,
  };
}

type X = Awaited<ReturnType<typeof setup>>;

/** Grows the live session of `docId` past the 512 KiB body cap. */
async function growPastCap(x: X, docId: string) {
  const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
  let current: unknown = doc("one");
  let version = 1;
  for (let i = 0; i < 9; i += 1) {
    const node = Node.fromJSON(editorSchema, current);
    const tr = new Transform(node);
    tr.insert(
      node.content.size,
      editorSchema.nodes.paragraph.create(null, editorSchema.text(`${i}:` + "x".repeat(60_000))),
    );
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version,
      clientId: "a",
      steps: stepsOf(tr),
    });
    version += tr.steps.length;
    current = tr.doc.toJSON();
  }
  return otEpoch;
}

describe("docs:setDocEditMode", () => {
  it("turns publish mode on and off, shows it in the view and clears it in the feed with null", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    expect(await x.view(x.alice, docId)).not.toHaveProperty("editMode");
    const on = await x.setMode(x.alice, docId, "publish");
    expect(await x.view(x.bob, docId)).toMatchObject({ editMode: "publish", rev: on.rev });
    const off = await x.setMode(x.bob, docId, "live");
    expect(off.rev).toBe(on.rev + 1);
    expect(await x.view(x.alice, docId)).not.toHaveProperty("editMode");
    const last = await x.t.run(
      async (ctx) =>
        (await ctx.db.query("operations").collect())
          .filter((o) => o.rootId === docId && o.entityKind === "doc")
          .at(-1)!,
    );
    expect(last.patch).toMatchObject({ editMode: null });
    expect(await x.body(x.alice, docId)).toMatchObject({ rev: 1, content: doc("one") });
  });

  it("replays the same operationId with the same answer and writes nothing", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const args = { ...x.w, operationId: newLogicalId(), docId, mode: "publish" as const };
    const first = await x.alice.mutation(api.docs.setDocEditMode, args);
    const before = await x.operations();
    expect(await x.alice.mutation(api.docs.setDocEditMode, args)).toEqual(first);
    expect(await x.operations()).toBe(before);
  });

  it("does nothing when the mode already is the one asked for", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const rev = (await x.view(x.alice, docId))!.rev;
    const before = await x.operations();
    expect(await x.setMode(x.alice, docId, "publish")).toEqual({ rev });
    expect(await x.operations()).toBe(before);
  });

  it("is for ws and team docs, and for whoever changes the doc's properties", async () => {
    const x = await setup();
    const mine = await x.create(x.alice, `user:${x.s.alice.memberId}`, "one");
    expect(await errorOf(() => x.setMode(x.alice, mine, "publish"))).toMatchObject({
      code: "VALIDATION",
    });

    const ws = await x.create(x.olivia, "ws", "one");
    await x.setMode(x.alice, ws, "publish");
    expect(await x.view(x.alice, ws)).toMatchObject({ editMode: "publish" });

    const teamDoc = await x.create(x.alice, x.scopeA, "one");
    expect(await errorOf(() => x.setMode(x.carol, teamDoc, "publish"))).toMatchObject({
      code: "FORBIDDEN",
    });
    // An `edit` grant opens the body only.
    await x.bob.mutation(api.docGrants.grantToTeam, {
      ...x.op(),
      grantId: newLogicalId(),
      docId: await x.create(x.bob, x.scopeB, "b"),
      granteeTeamId: x.s.teamA,
      role: "edit",
    });
    const granted = await x.t.run(
      async (ctx) => (await ctx.db.query("docGrants").collect())[0]!.docId,
    );
    expect(await errorOf(() => x.setMode(x.alice, granted, "publish"))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("stays when the doc moves to another scope", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    await x.bob.mutation(api.docs.moveDoc, { ...x.op(), docId, toScopeKey: x.scopeB });
    expect(await x.view(x.bob, docId)).toMatchObject({
      scopeKey: x.scopeB,
      editMode: "publish",
    });
  });

  it("flushes a live session in the same mutation, and the doc opens for editing again in live mode", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("one"), "typed just before #lateTag"),
    });

    await x.setMode(x.bob, docId, "publish");

    expect(await x.body(x.alice, docId)).toMatchObject({
      rev: 2,
      content: doc("one", "typed just before #lateTag"),
    });
    const closed = await x.row(docId);
    expect(closed?.otSession).toBeUndefined();
    expect(closed?.otEpoch).toBe(otEpoch + 1);
    expect(closed?.inlineTags).toEqual(["latetag"]);
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.submitSteps, {
          ...x.w,
          docId,
          otEpoch,
          version: 2,
          clientId: "a",
          steps: appendParagraph(doc("one"), "too late"),
        }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "OT_INACTIVE" });
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await x.body(x.alice, docId))?.rev).toBe(2);

    await x.setMode(x.alice, docId, "live");
    const again = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    expect(again.baseBodyRev).toBe(2);
    expect(again.otEpoch).toBeGreaterThan(closed!.otEpoch);
    expect(
      await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId, otEpoch: again.otEpoch }),
    ).toBe(1);
  });

  it("refuses an oversized session with its message and changes nothing", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA, "one");
    const otEpoch = await growPastCap(x, docId);
    const before = await x.operations();
    const refused = await errorOf(() => x.setMode(x.alice, docId, "publish"));
    expect(refused).toMatchObject({ code: "VALIDATION", field: "content" });
    expect(String(refused?.message)).toMatch(/smaller/i);
    expect(await x.operations()).toBe(before);
    const stored = await x.row(docId);
    expect(stored?.editMode).toBeUndefined();
    expect(stored?.otSession?.epoch).toBe(otEpoch);
    expect((await x.body(x.alice, docId))?.rev).toBe(1);
  });
});

describe("the single gate: body writers against a publish-mode doc", () => {
  it("enterOt refuses with PUBLISH_MODE", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    expect(
      await errorOf(() => x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId })),
    ).toMatchObject({ code: "CONFLICT", reason: "PUBLISH_MODE" });
  });

  it("saveBody refuses without publish, and saves with it for a member who may write", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const before = await x.operations();
    expect(await errorOf(() => x.save(x.alice, docId, 1, doc("sneaky")))).toMatchObject({
      code: "CONFLICT",
      reason: "PUBLISH_MODE",
    });
    expect(
      await errorOf(() => x.save(x.alice, docId, 1, doc("x"), { publish: false })),
    ).toMatchObject({ reason: "PUBLISH_MODE" });
    expect(await x.operations()).toBe(before);
    expect((await x.body(x.alice, docId))?.rev).toBe(1);

    expect(await x.save(x.alice, docId, 1, doc("published"), { publish: true })).toEqual({
      rev: 2,
    });
  });

  it("saveBody with publish keeps the base check", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    expect(
      await errorOf(() => x.save(x.alice, docId, 0, doc("x"), { publish: true })),
    ).toMatchObject({ code: "CONFLICT", currentRev: 1 });
  });

  it("saveBody replays a publish with the same operationId and writes nothing", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const args = {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc" as const,
      rootId: docId,
      baseRev: 1,
      content: doc("published"),
      publish: true,
    };
    await x.alice.mutation(api.bodies.saveBody, args);
    const before = await x.operations();
    expect(await x.alice.mutation(api.bodies.saveBody, args)).toEqual({ rev: 2 });
    expect(await x.operations()).toBe(before);
  });

  it("mergeIncoming refuses with PUBLISH_MODE", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    expect(
      await errorOf(() =>
        x.alice.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 1,
          content: doc("one", "two"),
        }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "PUBLISH_MODE" });
  });

  it("publishChangeset by a member writes the body", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    await x.saveDraft(x.alice, docId, changesetId);
    await x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId });
    expect(await x.body(x.alice, docId)).toMatchObject({ rev: 2, content: doc("one", "mine") });
  });

  it("drafts.publish by an agent key with the publish scope is refused and writes nothing", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const other = await x.create(x.alice, x.scopeA, "x");
    const changesetId = newLogicalId();
    for (const [targetId, patch] of [
      [other, { title: "Renamed by the agent" }],
      [docId, { contentJson: json("one", "agent text") }],
    ] as const) {
      const appended = await x.run("drafts.create", {
        changesetId,
        operationId: newLogicalId(),
        op: {
          opType: "update",
          targetKind: "doc",
          targetId,
          targetScopeKey: x.scopeA,
          baseRev: 1,
          patch,
        },
      });
      expect(appended.status).toBe(200);
    }
    const before = await x.operations();
    const published = await x.run("drafts.publish", {
      operationId: newLogicalId(),
      changesetId,
    });
    expect(published.status).toBe(403);
    expect(published.json.error).toMatchObject({
      code: "FORBIDDEN",
      data: { reason: "PUBLISH_MODE" },
    });
    expect(await x.operations()).toBe(before);
    expect((await x.body(x.alice, docId))?.rev).toBe(1);
    expect((await x.view(x.alice, other))?.title).toBe("Spec");
  });

  it("docs.update by an agent refuses a body with FORBIDDEN and applies nothing of the call", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const key = (await x.view(x.alice, docId))!.key;
    const before = await x.operations();
    const answer = await x.run("docs.update", {
      key,
      operationId: newLogicalId(),
      patch: { title: "Renamed by the agent" },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("agent text") },
    });
    expect(answer.status).toBe(403);
    expect(answer.json.error).toMatchObject({
      code: "FORBIDDEN",
      data: { reason: "PUBLISH_MODE" },
    });
    expect(await x.operations()).toBe(before);
    expect((await x.view(x.alice, docId))?.title).toBe("Spec");
  });

  it("docs.update by an agent refuses a stale body with the same answer, not CONFLICT", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const key = (await x.view(x.alice, docId))!.key;
    const answer = await x.run("docs.update", {
      key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 0, content: doc("agent text") },
    });
    expect(answer.status).toBe(403);
  });

  it("docs.update by an agent still changes properties, and docs.get and docs.list show the mode", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const key = (await x.view(x.alice, docId))!.key;
    const answer = await x.run("docs.update", {
      key,
      operationId: newLogicalId(),
      patch: { title: "Renamed" },
    });
    expect(answer.status).toBe(200);
    expect((await x.run("docs.get", { key })).json.doc).toMatchObject({ editMode: "publish" });
    expect((await x.run("docs.list")).json.docs).toMatchObject([{ editMode: "publish" }]);
  });
});

describe("changesets:saveDocDraft", () => {
  it("creates an app draft with one update op, then replaces its text in place keeping the first base", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    expect(first).toEqual({ changesetId, savedAt: expect.any(Number) });
    const [made] = await x.changesetOps(changesetId);
    expect(made).toMatchObject({
      opType: "update",
      targetKind: "doc",
      targetId: docId,
      targetScopeKey: x.scopeA,
      baseRev: 1,
      savedAt: first.savedAt,
      patch: { contentJson: json("one", "mine"), baseContentJson: json("one") },
    });

    await x.save(x.bob, docId, 1, doc("one", "bob published"), { publish: true });
    const second = await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      baseRev: 2,
      contentJson: json("one", "mine again"),
      baseContentJson: json("one", "bob published"),
    });
    expect(second.savedAt).toBeGreaterThan(first.savedAt);
    const ops = await x.changesetOps(changesetId);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      id: made!.id,
      baseRev: 1,
      savedAt: second.savedAt,
      patch: { contentJson: json("one", "mine again"), baseContentJson: json("one") },
    });
    expect(await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId })).toMatchObject(
      { status: "open", source: "app", opCount: 1 },
    );
    expect((await x.body(x.alice, docId))?.content).toEqual(doc("one", "bob published"));
  });

  it("sends the replica only the changed keys for a replacement, without opCount", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    const second = await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      contentJson: json("one", "v2"),
    });
    const [made] = await x.changesetOps(changesetId);
    const feed = await x.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((o) => o.entityKind === "changesetOp"),
    );
    expect(feed).toHaveLength(2);
    expect(feed[1]).toMatchObject({
      kind: "update",
      entityId: made!.id,
      scopeKey: `user:${x.s.alice.memberId}`,
    });
    expect(feed[1]!.patch).toEqual({
      patch: { contentJson: json("one", "v2"), baseContentJson: json("one") },
      savedAt: second.savedAt,
    });
    const scopeKey = `user:${x.s.alice.memberId}`;
    let page: { tableIndex: number; cursor: string | null } | null = null;
    const rows: Json[] = [];
    do {
      const result: any = await x.alice.query(api.sync.bootstrapScope, {
        ...x.w,
        scopeKey,
        ...(page === null ? {} : { page }),
      });
      rows.push(
        ...result.rows.filter((r: Json) => r.table === "changesetOps").map((r: Json) => r.row),
      );
      page = result.next;
    } while (page !== null);
    expect(rows).toMatchObject([{ id: made!.id, savedAt: second.savedAt }]);
    expect(rows[0]!.patch.contentJson).toBe(json("one", "v2"));
  });

  it("keeps the text only in the last feed entry, and every device still ends with it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const scopeKey = `user:${x.s.alice.memberId}`;
    const saves: { operationId: string; expectedSavedAt?: number; contentJson: string }[] = [];
    const answers: { changesetId: string; savedAt: number }[] = [];
    for (let i = 1; i <= 6; i += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const last = answers.at(-1);
      saves.push({
        operationId: newLogicalId(),
        contentJson: json("one", `v${i}`),
        ...(last === undefined ? {} : { expectedSavedAt: last.savedAt }),
      });
      answers.push(await x.saveDraft(x.alice, docId, changesetId, saves.at(-1)));
    }

    const feed = await x.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect())
        .filter((o) => o.scopeKey === scopeKey && o.rootId === changesetId)
        .sort((a, b) => a.seq - b.seq),
    );
    // The changeset's `create`, then one entry per save: no row is gone and no `seq` is skipped.
    expect(feed).toHaveLength(7);
    expect(feed.map((o) => o.seq)).toEqual(feed.map((_, i) => feed[0]!.seq + i));
    const texts = feed.map((o) => (o.patch as Json).patch?.contentJson).filter(Boolean);
    expect(texts).toEqual([json("one", "v6")]);

    // A retry of any save, its text gone or not, gets its first answer.
    for (const [i, save] of saves.entries()) {
      expect(await x.saveDraft(x.alice, docId, changesetId, save)).toEqual(answers[i]);
    }

    // A device that stopped after any entry, with the row as it was then, catches up.
    const pulled = await x.alice.query(api.sync.syncPull, {
      ...x.w,
      clientAccessVersion: (await x.alice.query(api.sync.syncHeads, x.w)).accessVersion,
      cursors: { [scopeKey]: feed[0]!.seq - 1 },
    });
    const ops = (pulled as Json).scopes.find((s: Json) => s.scopeKey === scopeKey).ops as FeedOp[];
    const [stored] = await x.changesetOps(changesetId);
    for (let seen = 0; seen < feed.length; seen += 1) {
      const had =
        seen < 2
          ? null
          : {
              ...stored!,
              savedAt: answers[seen - 2]!.savedAt,
              patch: { contentJson: json("one", `v${seen - 1}`), baseContentJson: json("one") },
            };
      let row: LocalRow | null =
        had === null
          ? null
          : { table: "changesetOps", id: stored!.id, scopeKey, rev: 0, data: had };
      for (const feedOp of ops.slice(seen)) {
        if (feedOp.entityKind !== "changesetOp") continue;
        row = applyOp(feedOp, row).batch.upserts[0] ?? row;
      }
      expect(row?.data).toMatchObject({
        savedAt: answers.at(-1)!.savedAt,
        patch: { contentJson: json("one", "v6"), baseContentJson: json("one") },
      });
    }
  });

  it("answers DRAFT_MOVED when another device saved, and writes nothing", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      contentJson: json("one", "laptop"),
    });
    const before = await x.operations();
    for (const stale of [{ expectedSavedAt: first.savedAt }, {}]) {
      expect(
        await errorOf(() =>
          x.saveDraft(x.alice, docId, changesetId, { ...stale, contentJson: json("phone") }),
        ),
      ).toMatchObject({ code: "CONFLICT", reason: "DRAFT_MOVED" });
    }
    expect(await x.operations()).toBe(before);
    expect((await x.changesetOps(changesetId))[0]!.patch.contentJson).toBe(json("one", "laptop"));
    expect(
      await errorOf(() =>
        x.saveDraft(x.alice, docId, newLogicalId(), { expectedSavedAt: first.savedAt }),
      ),
    ).toMatchObject({ reason: "DRAFT_MOVED" });
  });

  it("is not discarded by a caller that saw an older save", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    const second = await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      contentJson: json("one", "laptop"),
    });
    const discard = (expectedSavedAt: number) =>
      x.alice.mutation(api.changesets.discardChangeset, {
        ...x.op(),
        changesetId,
        expectedSavedAt,
      });
    expect(await errorOf(() => discard(first.savedAt))).toMatchObject({
      code: "CONFLICT",
      reason: "DRAFT_MOVED",
    });
    expect((await x.changesetOps(changesetId))[0]!.patch.contentJson).toBe(json("one", "laptop"));
    expect(
      await x.saveDraft(x.alice, docId, changesetId, { expectedSavedAt: second.savedAt }),
    ).toMatchObject({ changesetId });
    const [op] = await x.changesetOps(changesetId);
    await discard(op!.savedAt!);
  });

  it("replays the same operationId with the same answer and writes nothing", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const operationId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId, { operationId });
    const before = await x.operations();
    expect(await x.saveDraft(x.alice, docId, changesetId, { operationId })).toEqual(first);
    expect(await x.operations()).toBe(before);

    const next = { operationId: newLogicalId(), expectedSavedAt: first.savedAt };
    const second = await x.saveDraft(x.alice, docId, changesetId, next);
    const after = await x.operations();
    expect(await x.saveDraft(x.alice, docId, changesetId, next)).toEqual(second);
    expect(await x.operations()).toBe(after);
  });

  it("never touches another member's draft", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    const before = await x.changesetOps(changesetId);
    expect(
      await errorOf(() =>
        x.saveDraft(x.bob, docId, changesetId, { expectedSavedAt: first.savedAt }),
      ),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(await errorOf(() => x.saveDraft(x.bob, docId, changesetId))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await x.changesetOps(changesetId)).toEqual(before);
    const rows = await x.t.run(async (ctx) =>
      (await ctx.db.query("changesets").collect()).filter((c) => c.id === changesetId),
    );
    expect(rows).toHaveLength(1);
  });

  it("never touches a closed draft", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId);
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    const before = await x.changesetOps(changesetId);
    expect(
      await errorOf(() =>
        x.saveDraft(x.alice, docId, changesetId, { expectedSavedAt: first.savedAt }),
      ),
    ).toMatchObject({ code: "CONFLICT", reason: "discarded" });
    expect(await x.changesetOps(changesetId)).toEqual(before);
  });

  it("never touches a changeset with several ops, another target or an agent's proposal", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const other = await x.create(x.alice, x.scopeA, "x");
    const update = (targetId: string) => ({
      opType: "update",
      targetKind: "doc",
      targetId,
      targetScopeKey: x.scopeA,
      baseRev: 1,
      patch: { contentJson: json("appended") },
    });
    const make = async (...targets: string[]) => {
      const changesetId = newLogicalId();
      await x.alice.mutation(api.changesets.createChangeset, {
        ...x.op(),
        changesetId,
        name: "Docs",
      });
      for (const target of targets) {
        await x.alice.mutation(api.changesets.appendChangesetOp, {
          ...x.op(),
          changesetId,
          op: update(target),
        });
      }
      return changesetId;
    };
    const proposal = newLogicalId();
    await x.run("drafts.create", {
      changesetId: proposal,
      operationId: newLogicalId(),
      op: update(docId),
    });
    for (const changesetId of [
      await make(docId, other),
      await make(other),
      await make(),
      proposal,
    ]) {
      const before = await x.changesetOps(changesetId);
      const [op] = before;
      expect(
        await errorOf(() =>
          x.saveDraft(
            x.alice,
            docId,
            changesetId,
            op === undefined ? {} : { expectedSavedAt: op.createdAt },
          ),
        ),
      ).toMatchObject({ code: "CONFLICT", reason: "NOT_A_DRAFT" });
      expect(await x.changesetOps(changesetId)).toEqual(before);
    }
  });

  it("replaces an app draft made by appending an op, whose savedAt is its createdAt", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.op(),
      changesetId,
      name: "Docs",
    });
    await x.alice.mutation(api.changesets.appendChangesetOp, {
      ...x.op(),
      changesetId,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: docId,
        targetScopeKey: x.scopeA,
        baseRev: 1,
        patch: { contentJson: json("appended") },
      },
    });
    const [op] = await x.changesetOps(changesetId);
    const saved = await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: op!.createdAt,
    });
    expect(saved.savedAt).toBeGreaterThan(op!.createdAt);
  });

  it("is open to an `edit` grantee, and to nobody who only reads", async () => {
    const x = await setup();
    const docId = await x.create(x.bob, x.scopeB, "one");
    await x.setMode(x.bob, docId, "publish");
    await x.bob.mutation(api.docGrants.grantToTeam, {
      ...x.op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: x.s.teamA,
      role: "edit",
    });
    const changesetId = newLogicalId();
    await x.saveDraft(x.alice, docId, changesetId);
    expect((await x.changesetOps(changesetId))[0]).toMatchObject({ targetScopeKey: x.scopeB });
    // Publishing goes through `saveBody`, which an `edit` grant covers.
    expect(await x.save(x.alice, docId, 1, doc("one", "mine"), { publish: true })).toEqual({
      rev: 2,
    });

    const teamDoc = await x.publishDocIn();
    expect(await errorOf(() => x.saveDraft(x.carol, teamDoc, newLogicalId()))).toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("is refused for an archived or a private doc", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    expect(await errorOf(() => x.saveDraft(x.alice, docId, newLogicalId()))).toMatchObject({
      code: "CONFLICT",
    });
    const mine = await x.create(x.alice, `user:${x.s.alice.memberId}`, "one");
    expect(await errorOf(() => x.saveDraft(x.alice, mine, newLogicalId()))).toMatchObject({
      code: "VALIDATION",
    });
  });

  it("takes baseRev 0 for a doc with no body, with the empty doc as base, and publishes over it", async () => {
    const x = await setup();
    const docId = await x.create(x.alice, x.scopeA);
    await x.setMode(x.alice, docId, "publish");
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId,
      docId,
      baseRev: 0,
      contentJson: json("first words"),
    });
    const [op] = await x.changesetOps(changesetId);
    expect(op).toMatchObject({ baseRev: 0 });
    expect(JSON.parse(op!.patch.baseContentJson)).toEqual(EMPTY);
    await x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId });
    expect((await x.body(x.alice, docId))?.content).toEqual(doc("first words"));
    for (const baseRev of [-1, 1.5]) {
      expect(
        await errorOf(() => x.saveDraft(x.alice, docId, newLogicalId(), { baseRev })),
      ).toMatchObject({ code: "VALIDATION", field: "baseRev" });
    }
    // Only this mutation takes 0.
    expect(
      await errorOf(() =>
        x.alice.mutation(api.changesets.appendChangesetOp, {
          ...x.op(),
          changesetId: newLogicalId(),
          op: {
            opType: "update",
            targetKind: "doc",
            targetId: docId,
            targetScopeKey: x.scopeA,
            baseRev: 0,
            patch: { contentJson: json("x") },
          },
        }),
      ),
    ).not.toBeNull();
  });

  it("validates and neutralizes the content as a body save does", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    for (const contentJson of ["nope", '{"type":"paragraph"}', "[]"]) {
      expect(
        await errorOf(() => x.saveDraft(x.alice, docId, newLogicalId(), { contentJson })),
      ).toMatchObject({ code: "VALIDATION" });
    }
    const changesetId = newLogicalId();
    const mention = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ ...mentionTextNode(x.s.bob.memberId), text: "@Bob" }],
        },
      ],
    };
    await x.saveDraft(x.alice, docId, changesetId, { contentJson: JSON.stringify(mention) });
    expect((await x.changesetOps(changesetId))[0]!.patch.contentJson).not.toContain("Bob");
  });

  it("leaves the base out when the op would pass the op size cap", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const big = json(...Array.from({ length: 8 }, () => "y".repeat(62_000)));
    expect(big.length * 2).toBeGreaterThan(MAX_CHANGESET_OP_BYTES);
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId, {
      contentJson: json("short"),
      baseContentJson: big,
    });
    expect((await x.changesetOps(changesetId))[0]!.patch.baseContentJson).toBeDefined();
    await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      contentJson: big,
    });
    const [op] = await x.changesetOps(changesetId);
    expect(op!.patch).toEqual({ contentJson: big });
    expect(op).toMatchObject({ baseRev: 1 });

    const other = newLogicalId();
    await x.saveDraft(x.alice, docId, other, { contentJson: big, baseContentJson: big });
    expect((await x.changesetOps(other))[0]!.patch).toEqual({ contentJson: big });
  });

  it("shares the body save rate limit", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    let savedAt: number | undefined;
    let limited: Json | null = null;
    for (let i = 0; i < 70 && limited === null; i += 1) {
      limited = await errorOf(async () => {
        const result = await x.saveDraft(
          x.alice,
          docId,
          changesetId,
          savedAt === undefined ? {} : { expectedSavedAt: savedAt },
        );
        savedAt = result.savedAt;
      });
    }
    expect(limited).toMatchObject({ code: "RATE_LIMITED" });
  });

  it("is private to its author: a teammate sees neither the draft nor its feed", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    await x.saveDraft(x.alice, docId, changesetId);
    expect(await x.bob.query(api.changesets.listMyChangesets, x.w)).toEqual([]);
    expect(await x.bob.query(api.changesets.getChangeset, { ...x.w, changesetId })).toBeNull();
    const scopeKey = `user:${x.s.alice.memberId}`;
    expect(
      await errorOf(() => x.bob.query(api.sync.bootstrapScope, { ...x.w, scopeKey })),
    ).toMatchObject({ code: "ACCESS_LOST" });
    const shared = await x.t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter(
        (o) => JSON.stringify(o.patch).includes("mine") && o.scopeKey !== scopeKey,
      ),
    );
    expect(shared).toEqual([]);
  });
});

describe("images in a draft", () => {
  const image = (id: string) =>
    JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "image", attrs: { src: `attachment:${id}` } }] },
      ],
    });
  const HOUR = 3_600_000;

  const pending = (x: X, memberId: string, docId: string) =>
    x.t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        storageId: await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])])),
        contentType: "image/png",
        size: 3,
        sha256: id,
        uploadedBy: { kind: "member", id: memberId },
        state: "pending",
        createdAt: Date.now() - 25 * HOUR,
      });
      return id;
    });
  const collect = (x: X) => x.t.mutation(internal.attachments.collectGarbage, {});
  const ids = (x: X) =>
    x.t.run(async (ctx) => (await ctx.db.query("attachments").collect()).map((a) => a.id));

  it("keeps a pending image older than 24 hours while its author's open draft names it", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
    const x = await setup();
    const docId = await x.publishDocIn();
    const kept = await pending(x, x.s.alice.memberId, docId);
    await pending(x, x.s.alice.memberId, docId);
    const othersUpload = await pending(x, x.s.bob.memberId, docId);
    const changesetId = newLogicalId();
    await x.saveDraft(x.alice, docId, changesetId, {
      contentJson: JSON.stringify({
        type: "doc",
        content: [kept, othersUpload].map((id) => ({
          type: "paragraph",
          content: [{ type: "image", attrs: { src: `attachment:${id}` } }],
        })),
      }),
    });

    await collect(x);
    expect(await ids(x)).toEqual([kept]);
    const urlsFor = async (who: typeof x.alice) => {
      const { urls } = await who.query(api.attachments.resolveUrls, {
        ...x.w,
        rootKind: "doc",
        rootId: docId,
        window: Math.floor(Date.now() / HOUR),
      });
      return urls;
    };
    expect((await urlsFor(x.alice))[kept]).toBeDefined();
    expect((await urlsFor(x.bob))[kept]).toBeUndefined();

    vi.useFakeTimers({ now: Date.now() });
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    await collect(x);
    expect(await ids(x)).toEqual([kept]);
    vi.advanceTimersByTime(CLOSED_DRAFT_RETENTION_MS + HOUR);
    await collect(x);
    expect(await ids(x)).toEqual([]);
  });

  it("does not let kept rows hide the garbage behind them", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const kept: string[] = [];
    for (let i = 0; i < 101; i += 1) kept.push(await pending(x, x.s.alice.memberId, docId));
    await x.saveDraft(x.alice, docId, newLogicalId(), {
      contentJson: JSON.stringify({
        type: "doc",
        content: kept.map((id) => ({
          type: "paragraph",
          content: [{ type: "image", attrs: { src: `attachment:${id}` } }],
        })),
      }),
    });
    const garbage = await pending(x, x.s.alice.memberId, await x.create(x.alice, x.scopeA, "z"));
    vi.useFakeTimers();
    await collect(x);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await ids(x);
    expect(left).not.toContain(garbage);
    expect(left).toHaveLength(101);
  });

  it("keeps an image whose drafts are too large to read in one pass, and reaches the garbage behind it", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const unchecked = await pending(x, x.s.alice.memberId, docId);
    const first = newLogicalId();
    await x.saveDraft(x.alice, docId, first);
    await x.t.run(async (ctx) => {
      const changeset = await ctx.db
        .query("changesets")
        .withIndex("by_logical_id", (q) => q.eq("id", first))
        .unique();
      const draft = await ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_seq", (q) => q.eq("changesetId", first))
        .unique();
      const { _id, _creationTime, ...changesetRow } = changeset!;
      const { _id: _opId, _creationTime: _opCreated, ...opRow } = draft!;
      for (let i = 0; i < 12; i += 1) {
        const id = newLogicalId();
        await ctx.db.insert("changesets", { ...changesetRow, id });
        await ctx.db.insert("changesetOps", {
          ...opRow,
          id: newLogicalId(),
          changesetId: id,
          patch: { contentJson: "x".repeat(900_000) },
        });
      }
    });
    vi.useFakeTimers();
    vi.advanceTimersByTime(1000);
    await x.saveDraft(x.bob, docId, newLogicalId());
    const garbage = await pending(x, x.s.bob.memberId, docId);
    await collect(x);
    expect(await ids(x)).toContain(garbage);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await ids(x);
    expect(left).toContain(unchecked);
    expect(left).not.toContain(garbage);
  });

  // Long enough that removing the image is not a cut of over one third.
  const around = (...blocks: unknown[]) =>
    JSON.stringify({ type: "doc", content: [para("kept ".repeat(100)), ...blocks] });
  const imageBlock = (id: string) => ({
    type: "paragraph",
    content: [{ type: "image", attrs: { src: `attachment:${id}` } }],
  });

  it("does not read drafts closed longer ago than the window", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    await x.saveDraft(x.alice, docId, changesetId);
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    // More closed text than one pass may read: reading it would keep the image as "unknown".
    await x.t.run(async (ctx) => {
      const changeset = await ctx.db.query("changesets").unique();
      const draftOp = await ctx.db.query("changesetOps").unique();
      const { _id, _creationTime, ...changesetRow } = changeset!;
      const { _id: _opId, _creationTime: _opCreated, ...opRow } = draftOp!;
      for (let i = 0; i < 12; i += 1) {
        const id = newLogicalId();
        await ctx.db.insert("changesets", { ...changesetRow, id });
        await ctx.db.insert("changesetOps", {
          ...opRow,
          id: newLogicalId(),
          changesetId: id,
          patch: { contentJson: "x".repeat(900_000) },
        });
      }
    });
    vi.advanceTimersByTime(CLOSED_DRAFT_RETENTION_MS + HOUR);
    await pending(x, x.s.alice.memberId, docId);
    await collect(x);
    expect(await ids(x)).toEqual([]);
  });

  it("drops the pending image of a draft that no longer names it, when no version holds it", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const id = await pending(x, x.s.alice.memberId, docId);
    const changesetId = newLogicalId();
    let savedAt: number | undefined;
    // The second save stores the first text; the next ones, within 10 minutes, store nothing.
    for (const contentJson of [around(), around(para("a")), around(imageBlock(id)), around()]) {
      const expected = savedAt === undefined ? {} : { expectedSavedAt: savedAt };
      savedAt = (await x.saveDraft(x.alice, docId, changesetId, { ...expected, contentJson }))
        .savedAt;
    }
    await collect(x);
    expect(await ids(x)).toEqual([]);
  });

  it("keeps a pending image that only a safety version names, even long after the draft closed", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.publishDocIn();
    const id = await pending(x, x.s.alice.memberId, docId);
    const changesetId = newLogicalId();
    const first = await x.saveDraft(x.alice, docId, changesetId, {
      contentJson: around(imageBlock(id)),
    });
    await x.saveDraft(x.alice, docId, changesetId, {
      expectedSavedAt: first.savedAt,
      contentJson: around(),
    });
    await collect(x);
    expect(await ids(x)).toEqual([id]);

    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    vi.advanceTimersByTime(CLOSED_DRAFT_RETENTION_MS + HOUR);
    await collect(x);
    expect(await ids(x)).toEqual([id]);
  });

  it.each([undefined, "published" as const])(
    "keeps the images of a draft closed 6 days ago and drops them after 7 (reason: %s)",
    async (reason) => {
      vi.useFakeTimers();
      const x = await setup();
      const docId = await x.publishDocIn();
      const id = await pending(x, x.s.alice.memberId, docId);
      const changesetId = newLogicalId();
      await x.saveDraft(x.alice, docId, changesetId, { contentJson: image(id) });
      await x.alice.mutation(api.changesets.discardChangeset, {
        ...x.op(),
        changesetId,
        ...(reason === undefined ? {} : { reason }),
      });
      vi.advanceTimersByTime(6 * 24 * HOUR);
      await collect(x);
      expect(await ids(x)).toEqual([id]);
      vi.advanceTimersByTime(24 * HOUR + 1);
      await collect(x);
      expect(await ids(x)).toEqual([]);
    },
  );
});

describe("safety versions of a draft", () => {
  const MINUTE = 60_000;

  /** A draft of a publish-mode doc; `write` replaces its text the way the editor's autosave does. */
  async function draft() {
    vi.useFakeTimers();
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    let savedAt: number | undefined;
    const write = async (contentJson: string, input: { operationId?: string } = {}) => {
      const expected = savedAt === undefined ? {} : { expectedSavedAt: savedAt };
      const saved = await x.saveDraft(x.alice, docId, changesetId, {
        ...expected,
        ...input,
        contentJson,
      });
      savedAt = saved.savedAt;
      return saved;
    };
    const wait = (minutes: number) => vi.advanceTimersByTime(minutes * MINUTE);
    const stored = () =>
      x.t.run(async (ctx) => ({
        versions: await ctx.db.query("docDraftVersions").collect(),
        bodies: await ctx.db.query("docDraftVersionBodies").collect(),
      }));
    const list = async (who = x.alice, cursor: string | null = null) =>
      await who.query(api.changesets.listDocDraftVersions, { ...x.w, docId, cursor });
    const read = (versionId: string, who = x.alice) =>
      who.query(api.changesets.getDocDraftVersion, { ...x.w, docId, versionId });
    const texts = async () =>
      await Promise.all((await list()).page.map(async (v) => (await read(v.id)).contentJson));
    const discard = (input: { reason?: "published"; operationId?: string } = {}) =>
      x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId, ...input });
    return { x, docId, changesetId, write, wait, stored, list, read, texts, discard };
  }

  const sized = (length: number) => json("x".repeat(length - json("x").length + 1));

  it("keeps the text of every tenth minute across 30 saves a minute apart", async () => {
    const d = await draft();
    const saved: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      saved.push((await d.write(json(`take ${i}`))).savedAt);
      d.wait(1);
    }
    expect(await d.texts()).toEqual([json("take 20"), json("take 10"), json("take 0")]);
    expect((await d.list()).page.map((v) => [v.kind, v.savedAt])).toEqual([
      ["checkpoint", saved[20]],
      ["checkpoint", saved[10]],
      ["checkpoint", saved[0]],
    ]);
  });

  it("stores the text before a cut of over one third even within 10 minutes, and not at one third", async () => {
    const d = await draft();
    await d.write(sized(600));
    await d.write(sized(300 + 1));
    expect(await d.texts()).toEqual([sized(600)]);
    await d.write(sized(300));
    // Exactly one third smaller than the previous text: not "more than".
    await d.write(sized(200));
    expect(await d.texts()).toEqual([sized(600)]);
    await d.write(sized(133));
    expect(await d.texts()).toEqual([sized(200), sized(600)]);
  });

  it("skips a text equal to the new one or to the newest version", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    await d.write(json("a"));
    d.wait(11);
    await d.write(json("c"));
    expect(await d.texts()).toEqual([json("a")]);
    d.wait(11);
    await d.write(json("c"));
    expect(await d.texts()).toEqual([json("a")]);
  });

  it("never keeps more than 5, and leaves no body behind", async () => {
    const d = await draft();
    for (let i = 0; i < 9; i += 1) {
      await d.write(json(`take ${i}`));
      d.wait(11);
    }
    expect(await d.texts()).toEqual([7, 6, 5, 4, 3].map((i) => json(`take ${i}`)));
    const { versions, bodies } = await d.stored();
    expect(versions).toHaveLength(5);
    expect(bodies.map((b) => b.versionId).sort()).toEqual(versions.map((v) => v.id).sort());
  });

  it("stores nothing when a save is replayed", async () => {
    const d = await draft();
    await d.write(json("a"));
    const operationId = newLogicalId();
    await d.write(json("b"), { operationId });
    d.wait(11);
    await d.write(json("b"), { operationId });
    expect(await d.texts()).toEqual([json("a")]);
  });

  it("lists a thrown away draft once, pointing at its op instead of copying the text", async () => {
    const d = await draft();
    await d.write(json("thrown away"));
    d.wait(3);
    const operationId = newLogicalId();
    const closedAt = Date.now();
    await d.discard({ operationId });
    await d.discard({ operationId });
    const [op] = await d.x.changesetOps(d.changesetId);
    const { versions, bodies } = await d.stored();
    expect(versions).toEqual([
      expect.objectContaining({ kind: "discarded", opId: op!.id, createdAt: closedAt }),
    ]);
    expect(bodies).toEqual([]);
    expect(await d.read(versions[0]!.id)).toMatchObject({
      kind: "discarded",
      savedAt: op!.savedAt,
      contentJson: json("thrown away"),
    });
  });

  it("does not list a draft closed because it was published, and keeps its versions", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    await d.discard({ reason: "published" });
    expect((await d.list()).page.map((v) => v.kind)).toEqual(["checkpoint"]);
    expect(await d.texts()).toEqual([json("a")]);
  });

  it("lists no discarded draft for a changeset that is not the editor's draft of a doc", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.op(),
      changesetId,
      name: "from the CLI",
      source: "cli",
    });
    await x.alice.mutation(api.changesets.appendChangesetOp, {
      ...x.op(),
      changesetId,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: docId,
        targetScopeKey: x.scopeA,
        baseRev: 1,
        patch: { contentJson: json("proposed") },
      },
    });
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    expect(await x.t.run((ctx) => ctx.db.query("docDraftVersions").collect())).toEqual([]);
  });

  it("saves over and discards a draft whose op holds no body yet", async () => {
    const x = await setup();
    const docId = await x.publishDocIn();
    const titleOnly = async () => {
      const changesetId = newLogicalId();
      await x.alice.mutation(api.changesets.createChangeset, {
        ...x.op(),
        changesetId,
        name: "title",
      });
      await x.alice.mutation(api.changesets.appendChangesetOp, {
        ...x.op(),
        changesetId,
        op: {
          opType: "update",
          targetKind: "doc",
          targetId: docId,
          targetScopeKey: x.scopeA,
          baseRev: 1,
          patch: { title: "Renamed" },
        },
      });
      return changesetId;
    };
    const saved = await titleOnly();
    const [op] = await x.changesetOps(saved);
    await x.saveDraft(x.alice, docId, saved, { expectedSavedAt: op!.createdAt });
    await x.alice.mutation(api.changesets.discardChangeset, {
      ...x.op(),
      changesetId: await titleOnly(),
    });
    expect(await x.t.run((ctx) => ctx.db.query("docDraftVersions").collect())).toEqual([]);
  });

  it("gives a teammate, an admin and an agent nothing", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    const [version] = (await d.list()).page;
    for (const other of [d.x.bob, d.x.carol, d.x.olivia]) {
      expect((await d.list(other)).page).toEqual([]);
      expect(await errorOf(() => d.read(version!.id, other))).toMatchObject({ code: "NOT_FOUND" });
    }
    for (const personalScope of [false, true]) {
      const agent = await seedAgent(d.x.t, {
        workspaceId: d.x.s.workspaceId,
        memberId: d.x.s.alice.memberId,
        scopes: ["read", "drafts:write", "publish"],
        personalScope,
      });
      await runAsAgent(d.x.t, agent.keyHash, async (ctx) => {
        await expect(
          listDocDraftVersions(ctx, ctx.access, { docId: d.docId }),
        ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
        await expect(
          getDocDraftVersion(ctx, ctx.access, { docId: d.docId, versionId: version!.id }),
        ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
        expect(await ctx.db.query("docDraftVersions").collect()).toEqual([]);
        expect(await ctx.db.query("docDraftVersionBodies").collect()).toEqual([]);
      });
    }
  });

  it("refuses the owner once they can no longer read the document", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    const [version] = (await d.list()).page;
    await d.x.olivia.mutation(api.teams.removeTeamMember, {
      ...d.x.w,
      teamId: d.x.s.teamA,
      memberId: d.x.s.alice.memberId,
    });
    expect(await errorOf(() => d.list())).toMatchObject({ code: "NOT_FOUND" });
    expect(await errorOf(() => d.read(version!.id))).toMatchObject({ code: "NOT_FOUND" });
  });

  it("pages the list newest first", async () => {
    const d = await draft();
    await d.x.t.run(async (ctx) => {
      for (let i = 0; i < 51; i += 1) {
        await ctx.db.insert("docDraftVersions", {
          id: newLogicalId(),
          workspaceId: d.x.s.workspaceId,
          scopeKey: `user:${d.x.s.alice.memberId}`,
          changesetId: d.changesetId,
          docId: d.docId,
          kind: "checkpoint",
          savedAt: i,
          createdAt: i,
        });
      }
    });
    const first = await d.list();
    expect(first.page.map((v) => v.savedAt)).toEqual(Array.from({ length: 50 }, (_, i) => 50 - i));
    expect(first.isDone).toBe(false);
    const second = await d.list(d.x.alice, first.continueCursor);
    expect(second.page.map((v) => v.savedAt)).toEqual([0]);
    expect(second.isDone).toBe(true);
  });

  it("lists by when each text was written, not by when a draft was closed", async () => {
    const d = await draft();
    const old = await d.write(json("thrown away"));
    d.wait(1);
    const other = newLogicalId();
    const first = await d.x.saveDraft(d.x.alice, d.docId, other, { contentJson: json("b1") });
    await d.x.saveDraft(d.x.alice, d.docId, other, {
      expectedSavedAt: first.savedAt,
      contentJson: json("b2"),
    });
    d.wait(30);
    await d.discard();
    expect((await d.list()).page.map((v) => [v.kind, v.savedAt])).toEqual([
      ["checkpoint", first.savedAt],
      ["discarded", old.savedAt],
    ]);
  });

  it("gives the versions of a closed draft the time they expire, and an open draft's none", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    expect((await d.list()).page[0]).not.toHaveProperty("expiresAt");
    d.wait(5);
    const closedAt = Date.now();
    await d.discard();
    const expiresAt = closedAt + CLOSED_DRAFT_RETENTION_MS;
    const page = (await d.list()).page;
    expect(page.map((v) => [v.kind, v.expiresAt])).toEqual([
      ["discarded", expiresAt],
      ["checkpoint", expiresAt],
    ]);
    expect((await d.read(page[0]!.id)).expiresAt).toBe(expiresAt);
  });

  it.each([
    ["discarded", undefined],
    ["published", "published" as const],
  ])("reads a %s draft until the seventh day and not from it", async (_status, reason) => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    await d.discard(reason === undefined ? {} : { reason });
    const versions = (await d.list()).page;
    const expiresAt = versions[0]!.expiresAt!;
    // A transaction's clock can run a few milliseconds past the one that was set.
    vi.setSystemTime(expiresAt - 1000);
    for (const version of versions) {
      expect((await d.read(version.id)).contentJson).toEqual(expect.any(String));
    }
    vi.setSystemTime(expiresAt);
    for (const version of versions) {
      expect(await errorOf(() => d.read(version.id))).toMatchObject({ code: "NOT_FOUND" });
    }
    // Still listed, so a page boundary stays where it was: the client hides it.
    expect((await d.list()).page).toHaveLength(versions.length);
  });

  it("never reaches the feed or a bootstrap", async () => {
    const d = await draft();
    await d.write(json("a"));
    await d.write(json("b"));
    await d.discard();
    const { versions } = await d.stored();
    expect(versions.map((v) => v.kind).sort()).toEqual(["checkpoint", "discarded"]);
    const scopeKey = `user:${d.x.s.alice.memberId}`;
    const rows: unknown[] = [];
    let page: { tableIndex: number; cursor: string | null } | undefined;
    for (;;) {
      const result = await d.x.alice.query(api.sync.bootstrapScope, {
        ...d.x.w,
        scopeKey,
        ...(page === undefined ? {} : { page }),
      });
      rows.push(result);
      if (result.next === null) break;
      page = result.next;
    }
    const synced =
      JSON.stringify(rows) +
      JSON.stringify(await d.x.t.run((ctx) => ctx.db.query("operations").collect()));
    for (const version of versions) expect(synced).not.toContain(version.id);
    expect(synced).not.toContain("docDraftVersion");
  });
});
