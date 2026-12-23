import { newLogicalId } from "@rumik/domain/scope";
import { mentionTextNode } from "@rumik/markdown/mentions";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// Layer 7.5 (AC15): `/agent/v1/docs.*` through the HTTP transport. The delegator is Alice (team A);
// Bob (teams A and B) and Olivia (owner) write the human side. Risks 3, 11 and 14 of the spec.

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
  // The envelope is `{ data }` on success and `{ error }` on failure: tests read the payload directly.
  return { status: response.status, json: (parsed.data ?? parsed) as Json };
}

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({
    type: "paragraph",
    content: text === "" ? [] : [{ type: "text", text }],
  })),
});

const stepsOf = (tr: Transform) => tr.steps.map((step) => JSON.stringify(step.toJSON()));

/** The steps that append `text` as a new paragraph to `json`. */
function appendParagraph(json: unknown, text: string): string[] {
  const node = Node.fromJSON(editorSchema, json);
  const tr = new Transform(node);
  tr.insert(node.content.size, editorSchema.nodes.paragraph.create(null, editorSchema.text(text)));
  return stepsOf(tr);
}

const ALL: Scope[] = ["read", "drafts:write", "publish", "lease"];

async function setup(opts: { scopes?: Scope[]; teamIds?: string[]; personalScope?: boolean } = {}) {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    scopes: opts.scopes ?? ALL,
    teamIds: opts.teamIds ?? [s.teamA],
    ...(opts.personalScope === undefined ? {} : { personalScope: opts.personalScope }),
  });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  /** A human-made doc with a body; returns its id and `DOC-n` key. */
  const create = async (
    who: typeof alice,
    scopeKey: string,
    title: string,
    ...paragraphs: string[]
  ) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title,
    });
    if (paragraphs.length > 0) {
      await who.mutation(api.bodies.saveBody, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 0,
        content: doc(...paragraphs),
      });
    }
    const view = await who.query(api.docs.getDoc, { ...w, docId });
    return { docId, key: view!.key };
  };
  const grant = (who: typeof alice, docId: string, granteeTeamId: string, role: "view" | "edit") =>
    who.mutation(api.docGrants.grantToTeam, {
      ...w,
      operationId: newLogicalId(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role,
    });
  const body = (who: typeof alice, docId: string) =>
    who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });
  const run = (name: string, payload: unknown = {}, key = agent.key) => call(t, name, key, payload);
  return { t, s, w, olivia, alice, bob, agent, scopeA, scopeB, create, grant, body, run };
}

describe("docs.list and docs.get (read scope, delegator + key teams + grants)", () => {
  it("lists ws, the key's teams and active grants, never another team's doc or someone's draft", async () => {
    const x = await setup();
    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const a = await x.create(x.alice, x.scopeA, "Team A spec", "a body");
    const b = await x.create(x.bob, x.scopeB, "Team B private", "b body");
    const shared = await x.create(x.bob, x.scopeB, "Team B shared", "shared body");
    await x.grant(x.bob, shared.docId, x.s.teamA, "view");
    const draft = await x.create(x.alice, `user:${x.s.alice.memberId}`, "Alice's own draft");

    const list = await x.run("docs.list");
    expect(list.status).toBe(200);
    const keys = list.json.docs.map((row: Json) => row.key);
    expect(keys).toEqual([ws.key, a.key, shared.key]);
    expect(keys).not.toContain(b.key);
    expect(keys).not.toContain(draft.key);
    const shape = list.json.docs.find((row: Json) => row.key === shared.key);
    expect(shape).toMatchObject({ access: "view", live: false, teamKey: "TMB" });
    expect(shape).not.toHaveProperty("otSession");

    // The team B doc is not found (not forbidden): its existence is not disclosed.
    const hidden = await x.run("docs.get", { key: b.key });
    expect(hidden.status).toBe(404);
    expect((await x.run("docs.get", { key: draft.key })).status).toBe(404);
  });

  it("cuts the list by the key's teamIds and the grant by the same intersection", async () => {
    const x = await setup({ teamIds: [] });
    const a = await x.create(x.alice, x.scopeA, "Team A spec", "a body");
    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const shared = await x.create(x.bob, x.scopeB, "Shared", "shared body");
    await x.grant(x.bob, shared.docId, x.s.teamA, "edit");
    const list = await x.run("docs.list");
    expect(list.json.docs.map((row: Json) => row.key)).toEqual([ws.key]);
    expect((await x.run("docs.get", { key: a.key })).status).toBe(404);
    expect((await x.run("docs.get", { key: shared.key })).status).toBe(404);
  });

  it("returns the body with bodyRev and the links, and hides a revoked grant at once", async () => {
    const x = await setup();
    const target = await x.create(x.alice, x.scopeA, "Target", "t");
    const source = await x.create(x.bob, x.scopeB, "Source", "see");
    await x.bob.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: source.docId,
      baseRev: 1,
      content: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "wikiLink", attrs: { key: target.key } }] },
        ],
      },
    });
    await x.grant(x.bob, source.docId, x.s.teamA, "view");
    const got = await x.run("docs.get", { key: source.key });
    expect(got.json).toMatchObject({ bodyRev: 2, doc: { key: source.key, access: "view" } });
    expect(got.json.content).toMatchObject({ type: "doc" });
    expect(got.json.links).toEqual([
      expect.objectContaining({ targetKind: "doc", targetKey: target.key, targetId: target.docId }),
    ]);

    await x.bob.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: source.docId,
      granteeTeamId: x.s.teamA,
    });
    expect((await x.run("docs.get", { key: source.key })).status).toBe(404);
  });

  it("pages in number order with a cursor and refuses a bad limit or cursor", async () => {
    const x = await setup();
    const made = [];
    for (let i = 0; i < 5; i += 1) made.push(await x.create(x.alice, x.scopeA, `Doc ${i}`));
    const first = await x.run("docs.list", { limit: 2 });
    expect(first.json.docs.map((row: Json) => row.key)).toEqual([made[0]!.key, made[1]!.key]);
    expect(first.json.nextCursor).not.toBeNull();
    const second = await x.run("docs.list", { limit: 2, cursor: first.json.nextCursor });
    expect(second.json.docs.map((row: Json) => row.key)).toEqual([made[2]!.key, made[3]!.key]);
    const third = await x.run("docs.list", { limit: 2, cursor: second.json.nextCursor });
    expect(third.json.docs.map((row: Json) => row.key)).toEqual([made[4]!.key]);
    expect(third.json.nextCursor).toBeNull();
    expect((await x.run("docs.list", { limit: 101 })).status).toBe(400);
    expect((await x.run("docs.list", { cursor: "nope" })).status).toBe(400);
  });

  it("filters the list by scopeKey, and answers nothing for a scope the key cannot read", async () => {
    const x = await setup();
    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const a = await x.create(x.alice, x.scopeA, "Team A spec", "a body");
    const only = await x.run("docs.list", { scopeKey: x.scopeA });
    expect(only.json.docs.map((row: Json) => row.key)).toEqual([a.key]);
    const wsOnly = await x.run("docs.list", { scopeKey: "ws" });
    expect(wsOnly.json.docs.map((row: Json) => row.key)).toEqual([ws.key]);
    const other = await x.run("docs.list", { scopeKey: x.scopeB });
    expect(other.json.docs).toEqual([]);
  });

  it("hides a link whose target the key cannot read (no existence or id disclosure)", async () => {
    const x = await setup();
    const secret = await x.create(x.bob, x.scopeB, "Team B secret", "hidden");
    const open = await x.create(x.alice, x.scopeA, "Open", "open");
    const source = await x.create(x.bob, x.scopeB, "Source", "see");
    await x.bob.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: source.docId,
      baseRev: 1,
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "wikiLink", attrs: { key: secret.key } },
              { type: "wikiLink", attrs: { key: open.key } },
            ],
          },
        ],
      },
    });
    await x.grant(x.bob, source.docId, x.s.teamA, "view");
    const got = await x.run("docs.get", { key: source.key });
    expect(got.json.links.map((link: Json) => link.targetKey)).toEqual([open.key]);
    expect(JSON.stringify(got.json.links)).not.toContain(secret.docId);
  });

  it("shows another draft of the delegator only with personalScope (agentMayRead)", async () => {
    const own = await setup();
    const draft = await own.create(own.alice, `user:${own.s.alice.memberId}`, "Mine", "private");
    expect((await own.run("docs.list")).json.docs).toEqual([]);

    const personal = await setup({ personalScope: true });
    const seen = await personal.create(
      personal.alice,
      `user:${personal.s.alice.memberId}`,
      "Mine",
      "private",
    );
    const list = await personal.run("docs.list");
    expect(list.json.docs.map((row: Json) => row.key)).toEqual([seen.key]);
    expect(draft.key).toBeDefined();
  });
});

describe("docs.create (drafts:write, publish for live)", () => {
  it("creates a live team doc with a body for a publish key", async () => {
    const x = await setup();
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "Live spec",
      scopeKey: x.scopeA,
      body: { operationId: newLogicalId(), content: doc("hello") },
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ draft: false, docId, bodyRev: 1 });
    const row = await x.alice.query(api.docs.getDoc, { ...x.w, docId });
    expect(row).toMatchObject({ scopeKey: x.scopeA, createdBy: { kind: "agent" } });
    expect((await x.body(x.alice, docId))?.content).toEqual(doc("hello"));
  });

  it("makes a private draft without the publish scope, and for a ws target (never a ws row)", async () => {
    const x = await setup({ scopes: ["read", "drafts:write"] });
    const live = newLogicalId();
    const forTeam = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId: live,
      title: "Wants a team",
      scopeKey: x.scopeA,
    });
    expect(forTeam.json).toMatchObject({ draft: true });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: live }))?.scopeKey).toBe(
      `user:${x.s.alice.memberId}`,
    );

    const publisher = await setup();
    const wsDraft = newLogicalId();
    const forWs = await publisher.run("docs.create", {
      operationId: newLogicalId(),
      docId: wsDraft,
      title: "Wants the workspace",
      scopeKey: "ws",
    });
    expect(forWs.json).toMatchObject({ draft: true });
    expect(
      (await publisher.alice.query(api.docs.getDoc, { ...publisher.w, docId: wsDraft }))?.scopeKey,
    ).toBe(`user:${publisher.s.alice.memberId}`);
    const rows = await publisher.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_ws_scope", (q) =>
          q.eq("workspaceId", publisher.s.workspaceId).eq("scopeKey", "ws"),
        )
        .collect(),
    );
    expect(rows).toEqual([]);
  });

  it("refuses a team outside the key and another member's drafts, and replays a retry", async () => {
    const x = await setup();
    const forB = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Not mine",
      scopeKey: x.scopeB,
    });
    expect(forB.status).toBe(403);
    const forBob = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Not mine",
      scopeKey: `user:${x.s.bob.memberId}`,
    });
    expect(forBob.status).toBe(403);

    const request = {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Once",
      scopeKey: x.scopeA,
    };
    const first = await x.run("docs.create", request);
    const retry = await x.run("docs.create", request);
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ docId: request.docId, key: first.json.key });
  });
});

describe("docs.update: direct writes, grants and the body revision", () => {
  it("denies a direct ws write (properties and body) and a view grant, with reason agent for ws", async () => {
    const x = await setup();
    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const patch = await x.run("docs.update", {
      key: ws.key,
      operationId: newLogicalId(),
      patch: { title: "Hacked" },
    });
    expect(patch.status).toBe(403);
    expect(patch.json.error.data).toMatchObject({ reason: "agent" });
    const body = await x.run("docs.update", {
      key: ws.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("hacked") },
    });
    expect(body.status).toBe(403);
    expect((await x.body(x.olivia, ws.docId))?.content).toEqual(doc("ws body"));

    const shared = await x.create(x.bob, x.scopeB, "Shared", "s");
    await x.grant(x.bob, shared.docId, x.s.teamA, "view");
    const viewWrite = await x.run("docs.update", {
      key: shared.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("nope") },
    });
    expect(viewWrite.status).toBe(403);
  });

  it("lets an edit grant change the body only", async () => {
    const x = await setup();
    const shared = await x.create(x.bob, x.scopeB, "Shared", "one");
    await x.grant(x.bob, shared.docId, x.s.teamA, "edit");
    const title = await x.run("docs.update", {
      key: shared.key,
      operationId: newLogicalId(),
      patch: { title: "Renamed" },
    });
    expect(title.status).toBe(403);
    const saved = await x.run("docs.update", {
      key: shared.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("one", "two") },
    });
    expect(saved).toMatchObject({ status: 200, json: { bodyRev: 2 } });
    const row = await x.bob.query(api.docs.getDoc, { ...x.w, docId: shared.docId });
    expect(row?.title).toBe("Shared");
  });

  it("applies a patch and a body atomically, and a stale baseBodyRev changes nothing", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const ok = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      patch: { title: "Spec v2", tags: ["agent"] },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("one", "two") },
    });
    expect(ok.json).toMatchObject({ bodyRev: 2 });
    expect(ok.json.rev).toBeGreaterThan(1);
    const row = await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId });
    expect(row).toMatchObject({ title: "Spec v2", tags: ["agent"] });
    expect((await x.body(x.alice, spec.docId))?.rev).toBe(2);

    // A human saved in between: the agent's write at rev 2 is stale, and its patch rolls back too.
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: spec.docId,
      baseRev: 2,
      content: doc("human"),
    });
    const stale = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      patch: { title: "Lost" },
      body: { operationId: newLogicalId(), baseBodyRev: 2, content: doc("stale") },
    });
    expect(stale.status).toBe(409);
    expect(stale.json.error.data).toMatchObject({ currentRev: 3 });
    const after = await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId });
    expect(after?.title).toBe("Spec v2");
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("human"));
  });

  it("replays a retried update by operationId without writing twice", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    const request = {
      key: spec.key,
      operationId: newLogicalId(),
      patch: { title: "Spec v2" },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("one", "two") },
    };
    const first = await x.run("docs.update", request);
    const retry = await x.run("docs.update", request);
    expect(first.status).toBe(200);
    expect(retry).toMatchObject({ status: 200, json: { bodyRev: 2 } });
    expect((await x.body(x.alice, spec.docId))?.rev).toBe(2);
    expect(retry.json.rev).toBe(first.json.rev);
  });

  it("refuses a patch on a view grant too", async () => {
    const x = await setup();
    const shared = await x.create(x.bob, x.scopeB, "Shared", "s");
    await x.grant(x.bob, shared.docId, x.s.teamA, "view");
    const patched = await x.run("docs.update", {
      key: shared.key,
      operationId: newLogicalId(),
      patch: { title: "Nope" },
    });
    expect(patched.status).toBe(403);
    expect((await x.bob.query(api.docs.getDoc, { ...x.w, docId: shared.docId }))?.title).toBe(
      "Shared",
    );
  });

  it("refuses an empty update and an owner change (not in the patch)", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Spec", "one");
    expect(
      (await x.run("docs.update", { key: spec.key, operationId: newLogicalId() })).status,
    ).toBe(400);
    const owner = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      patch: { ownerMemberId: x.s.bob.memberId },
    });
    expect(owner.status).toBe(400);
  });
});

describe("docs.update over a live OT session (3-way merge + transform, Decision 12)", () => {
  async function liveDoc(x: Awaited<ReturnType<typeof setup>>) {
    const spec = await x.create(x.alice, x.scopeA, "Live", "alpha", "beta");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId: spec.docId,
    });
    return { ...spec, otEpoch };
  }

  it("merges a disjoint agent edit with what editors typed, in the editors' own log", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    // Editors appended a paragraph in OT; the stored body still has rev 1.
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("alpha", "beta"), "gamma"),
    });
    const view = await x.run("docs.get", { key: spec.key });
    expect(view.json.doc.live).toBe(true);
    expect(view.json.bodyRev).toBe(1);

    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    expect(merged).toMatchObject({ status: 200, json: { merged: true } });
    expect(merged.json).not.toHaveProperty("bodyRev");

    // The merge is ordinary steps on top of the editors' version, so their clients rebase over it.
    const steps = await x.alice.query(api.docsCollab.getSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 2,
    });
    expect(steps.steps.length).toBeGreaterThan(0);
  });

  it("returns the merged content before the session materializes it", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("alpha", "beta"), "gamma"),
    });
    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    expect(merged.json.content).toEqual(doc("ALPHA", "beta", "gamma"));
    // `docs.get` still answers the body from before the merge: why the answer carries the text.
    const stale = await x.run("docs.get", { key: spec.key });
    expect(stale.json).toMatchObject({ bodyRev: 1, content: doc("alpha", "beta") });
  });

  it("merges a second write over the same block when its base is the first answer's content", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    const write = (baseContent: unknown, content: unknown) =>
      x.run("docs.update", {
        key: spec.key,
        operationId: newLogicalId(),
        body: { operationId: newLogicalId(), baseBodyRev: 1, baseContent, content },
      });
    const first = await write(doc("alpha", "beta"), doc("ALPHA", "beta"));
    expect(first).toMatchObject({ status: 200, json: { merged: true } });
    // Nothing materialized: the revision is still 1, and only the base moved.
    const second = await write(doc("ALPHA", "beta"), doc("ALPHA again", "beta"));
    expect(second).toMatchObject({
      status: 200,
      json: { merged: true, content: doc("ALPHA again", "beta") },
    });
  });

  it("returns mention labels as neutral text, like the stored body", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    const tr = new Transform(Node.fromJSON(editorSchema, doc("alpha", "beta")));
    const mention = editorSchema.nodeFromJSON({
      ...mentionTextNode(x.s.bob.memberId),
      text: "@Private Person",
    });
    tr.insert(tr.doc.content.size, editorSchema.nodes.paragraph.create(null, mention));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: stepsOf(tr),
    });
    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    const returned = JSON.stringify(merged.json.content);
    expect(returned).toContain("@member");
    expect(returned).not.toContain("Private Person");
  });

  it("returns no content to a key without the read scope", async () => {
    const x = await setup({ scopes: ["publish"] });
    const spec = await liveDoc(x);
    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    expect(merged).toMatchObject({ status: 200, json: { merged: true } });
    expect(merged.json).not.toHaveProperty("content");
  });

  it("accepts an immediate retry of a merge that landed (identical change, no second edit)", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    const request = {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    };
    expect((await x.run("docs.update", request)).json).toMatchObject({ merged: true });
    const before = await x.alice.query(api.docsCollab.latestVersion, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
    });
    const retry = await x.run("docs.update", request);
    expect(retry).toMatchObject({ status: 200, json: { merged: true } });
    // The second merge found nothing left to change, so the editors' log did not move.
    expect(
      await x.alice.query(api.docsCollab.latestVersion, {
        ...x.w,
        docId: spec.docId,
        otEpoch: spec.otEpoch,
      }),
    ).toBe(before);
  });

  it("materializes agent and human edits together and keeps the human's typing", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const spec = await liveDoc(x);
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("alpha", "beta"), "gamma"),
    });
    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    expect(merged.status).toBe(200);
    await vi.advanceTimersByTimeAsync(6_000);
    await x.t.finishInProgressScheduledFunctions();
    expect((await x.body(x.alice, spec.docId))?.content).toEqual(doc("ALPHA", "beta", "gamma"));
  });

  it("answers CONFLICT (MERGE_CONFLICT) and writes nothing when the same block changed on both sides", async () => {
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
    const before = await x.alice.query(api.docsCollab.latestVersion, {
      ...x.w,
      docId: spec.docId,
      otEpoch: spec.otEpoch,
    });
    const conflict = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      patch: { title: "Rolled back" },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("AGENT", "beta") },
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.data).toMatchObject({ reason: "MERGE_CONFLICT" });
    expect(
      await x.alice.query(api.docsCollab.latestVersion, {
        ...x.w,
        docId: spec.docId,
        otEpoch: spec.otEpoch,
      }),
    ).toBe(before);
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: spec.docId }))?.title).toBe(
      "Live",
    );
  });

  it("uses the supplied baseContent when the base revision is no longer kept", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    const unknown = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 77, content: doc("ALPHA", "beta") },
    });
    expect(unknown.status).toBe(409);
    expect(unknown.json.error.data).toMatchObject({ reason: "BASE_UNAVAILABLE" });
    const supplied = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: {
        operationId: newLogicalId(),
        baseBodyRev: 77,
        baseContent: doc("alpha", "beta"),
        content: doc("ALPHA", "beta"),
      },
    });
    expect(supplied.json).toMatchObject({ merged: true });
  });

  it("does not make the agent the session's last editor", async () => {
    const x = await setup();
    const spec = await liveDoc(x);
    await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId: spec.docId });
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", spec.docId))
        .first();
      await ctx.db.patch(row!._id, {
        otSession: { ...row!.otSession!, activeUntil: 0, lastEditorId: x.s.bob.memberId },
      });
    });
    await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA", "beta") },
    });
    const row = await x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", spec.docId))
        .first(),
    );
    expect(row?.otSession?.lastEditorId).toBe(x.s.bob.memberId);
  });
});

describe("docs.publish (publish scope; team only, never ws)", () => {
  async function draftOf(x: Awaited<ReturnType<typeof setup>>) {
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "Proposal",
      body: { operationId: newLogicalId(), content: doc("draft text") },
    });
    // A human comments on the draft: it must not survive the publish.
    return { docId, key: created.json.key as string };
  }

  it("publishes the agent's own draft to a team it writes, restarting the body at rev 1", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    const operationId = newLogicalId();
    const published = await x.run("docs.publish", {
      key: draft.key,
      operationId,
      toScopeKey: x.scopeA,
    });
    expect(published.status).toBe(200);
    expect(published.json.otEpoch).toBe(1);
    const row = await x.alice.query(api.docs.getDoc, { ...x.w, docId: draft.docId });
    expect(row).toMatchObject({ scopeKey: x.scopeA });
    expect(await x.body(x.bob, draft.docId)).toMatchObject({ rev: 1 });
    // Bob (team A) reads it; a retry is a replay, not a second publish.
    expect((await x.bob.query(api.docs.getDoc, { ...x.w, docId: draft.docId }))?.scopeKey).toBe(
      x.scopeA,
    );
    const retry = await x.run("docs.publish", {
      key: draft.key,
      operationId,
      toScopeKey: x.scopeA,
    });
    expect(retry).toMatchObject({ status: 200, json: { otEpoch: 1 } });
  });

  it("refuses ws and a team outside the key, with reason agent for ws", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    const ws = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: "ws",
    });
    expect(ws.status).toBe(403);
    expect(ws.json.error.data).toMatchObject({ reason: "agent" });
    const other = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeB,
    });
    expect(other.status).toBe(403);
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: draft.docId }))?.scopeKey).toBe(
      `user:${x.s.alice.memberId}`,
    );
  });

  it("publishes only a draft this agent made, and needs the publish scope", async () => {
    const x = await setup();
    const human = await x.create(x.alice, `user:${x.s.alice.memberId}`, "Alice's draft", "mine");
    const notMine = await x.run("docs.publish", {
      key: human.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(notMine.status).toBe(404);
    const team = await x.create(x.alice, x.scopeA, "Already live", "x");
    const live = await x.run("docs.publish", {
      key: team.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(live.status).toBe(400);

    const drafts = await setup({ scopes: ["read", "drafts:write"] });
    const draft = await draftOf(drafts);
    const refused = await drafts.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: drafts.scopeA,
    });
    expect(refused.status).toBe(403);
    expect(refused.json.error.data).toMatchObject({ reason: "scope" });
  });

  it("refuses to publish a ws doc and a readable draft the agent did not create, with reason agent", async () => {
    const x = await setup({ personalScope: true });
    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const wsPublish = await x.run("docs.publish", {
      key: ws.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(wsPublish.status).toBe(403);
    expect(wsPublish.json.error.data).toMatchObject({ reason: "agent" });

    // personalScope lets the key read the delegator's own draft, but not publish it.
    const human = await x.create(x.alice, `user:${x.s.alice.memberId}`, "Alice's draft", "mine");
    const read = await x.run("docs.get", { key: human.key });
    expect(read.status).toBe(200);
    const notMine = await x.run("docs.publish", {
      key: human.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(notMine.status).toBe(403);
    expect(notMine.json.error.data).toMatchObject({ reason: "agent" });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: human.docId }))?.scopeKey).toBe(
      `user:${x.s.alice.memberId}`,
    );
  });

  it("flushes a live session of the draft into the body before it publishes", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    // The delegator keeps the agent's draft open in two tabs: an OT session on a `user:` doc.
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId: draft.docId,
    });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: draft.docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: appendParagraph(doc("draft text"), "typed live"),
    });
    const published = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(published.status).toBe(200);
    const body = await x.body(x.bob, draft.docId);
    expect(JSON.stringify(body?.content)).toContain("typed live");
    expect(body?.rev).toBe(1);
  });
});

describe("review hardening: body size, scopes, validation and long logs", () => {
  const big = (n: number) => doc("x".repeat(n));

  it("takes a document body over 64 KiB on docs.create and docs.update, but not on other routes", async () => {
    const x = await setup();
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "Large",
      scopeKey: x.scopeA,
      body: { operationId: newLogicalId(), content: big(100 * 1024) },
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ docId, bodyRev: 1 });
    const key = created.json.key as string;

    const updated = await x.run("docs.update", {
      key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: big(120 * 1024) },
    });
    expect(updated).toMatchObject({ status: 200, json: { bodyRev: 2 } });

    // Every other route keeps the 64 KiB cap (`issues.create` has the document cap, for its description).
    const comment = await x.run("comments.create", {
      key: "RMK-1",
      operationId: newLogicalId(),
      body: "x".repeat(70 * 1024),
    });
    expect(comment.status).toBe(413);
    // And the document routes have a cap of their own: a megabyte of padding is still too much.
    const huge = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Huge",
      scopeKey: x.scopeA,
      body: { operationId: newLogicalId(), content: big(1300 * 1024) },
    });
    expect(huge.status).toBe(413);
  });

  it("lets a drafts:write key update its own draft, but not a live team doc, an edit grant or ws", async () => {
    const x = await setup({ scopes: ["read", "drafts:write"] });
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "Mine",
      scopeKey: x.scopeA,
      body: { operationId: newLogicalId(), content: doc("first") },
    });
    expect(created.json).toMatchObject({ draft: true });
    const key = created.json.key as string;
    const updated = await x.run("docs.update", {
      key,
      operationId: newLogicalId(),
      patch: { title: "Renamed" },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("second") },
    });
    expect(updated).toMatchObject({ status: 200, json: { bodyRev: 2 } });
    expect((await x.body(x.alice, docId))?.content).toEqual(doc("second"));

    const live = await x.create(x.alice, x.scopeA, "Live team doc", "live");
    const onLive = await x.run("docs.update", {
      key: live.key,
      operationId: newLogicalId(),
      patch: { title: "Hacked" },
    });
    expect(onLive.status).toBe(403);
    expect(onLive.json.error.data).toMatchObject({ reason: "scope" });

    const shared = await x.create(x.bob, x.scopeB, "Shared", "one");
    await x.grant(x.bob, shared.docId, x.s.teamA, "edit");
    const onGrant = await x.run("docs.update", {
      key: shared.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("one", "two") },
    });
    expect(onGrant.status).toBe(403);
    expect(onGrant.json.error.data).toMatchObject({ reason: "scope" });

    const ws = await x.create(x.olivia, "ws", "Handbook", "ws body");
    const onWs = await x.run("docs.update", {
      key: ws.key,
      operationId: newLogicalId(),
      patch: { title: "Hacked" },
    });
    expect(onWs.status).toBe(403);
    expect(onWs.json.error.data).toMatchObject({ reason: "agent" });
    expect((await x.body(x.alice, live.docId))?.content).toEqual(doc("live"));
  });

  it("lets a publish-only key update a live team doc without holding drafts:write", async () => {
    const x = await setup({ scopes: ["read", "publish"] });
    const live = await x.create(x.alice, x.scopeA, "Live spec", "v1");
    const updated = await x.run("docs.update", {
      key: live.key,
      operationId: newLogicalId(),
      patch: { title: "Live spec v2" },
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("v2") },
    });
    expect(updated).toMatchObject({ status: 200, json: { bodyRev: 2 } });
    expect((await x.body(x.alice, live.docId))?.content).toEqual(doc("v2"));
  });

  it("refuses a malformed scopeKey and a body.operationId equal to the operationId on docs.create", async () => {
    const x = await setup();
    for (const scopeKey of ["nonsense", "team:", "user:", "ws:extra", ""]) {
      const result = await x.run("docs.create", {
        operationId: newLogicalId(),
        docId: newLogicalId(),
        title: "Bad scope",
        scopeKey,
      });
      expect(result.status, scopeKey).toBe(400);
      expect(result.json.error).toMatchObject({ code: "VALIDATION", data: { field: "scopeKey" } });
    }
    const operationId = newLogicalId();
    const same = await x.run("docs.create", {
      operationId,
      docId: newLogicalId(),
      title: "Same ids",
      scopeKey: x.scopeA,
      body: { operationId, content: doc("x") },
    });
    expect(same.status).toBe(400);
    expect(same.json.error).toMatchObject({ code: "VALIDATION", data: { field: "body" } });
    const rows = await x.t.run((ctx) => ctx.db.query("docs").collect());
    expect(rows).toHaveLength(0);
  });

  it("merges an agent edit over a live log of more than 100 delta rows, and sees a late conflicting edit", async () => {
    const x = await setup();
    const spec = await x.create(x.alice, x.scopeA, "Long log", "alpha");
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, {
      ...x.w,
      docId: spec.docId,
    });
    let version = 1;
    const lines: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const steps = appendParagraph(doc("alpha", ...lines), `line ${i}`);
      await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId: spec.docId,
        otEpoch,
        version,
        clientId: "a",
        steps,
      });
      version += steps.length;
      lines.push(`line ${i}`);
    }
    const merged = await x.run("docs.update", {
      key: spec.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("ALPHA") },
    });
    // The agent rewrote the first paragraph and left the 105 appended lines alone.
    expect(merged).toMatchObject({ status: 200, json: { merged: true } });
    expect(
      await x.alice.query(api.docsCollab.latestVersion, { ...x.w, docId: spec.docId, otEpoch }),
    ).toBeGreaterThan(version);

    // An edit of the first block that lands after those rows still collides with the agent's.
    const second = await x.create(x.alice, x.scopeA, "Late conflict", "alpha");
    const entered = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId: second.docId });
    let v = 1;
    const seen: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const steps = appendParagraph(doc("alpha", ...seen), `row ${i}`);
      await x.alice.mutation(api.docsCollab.submitSteps, {
        ...x.w,
        docId: second.docId,
        otEpoch: entered.otEpoch,
        version: v,
        clientId: "a",
        steps,
      });
      v += steps.length;
      seen.push(`row ${i}`);
    }
    const edit = new Transform(Node.fromJSON(editorSchema, doc("alpha", ...seen)));
    edit.replaceWith(1, 6, editorSchema.text("HUMAN"));
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId: second.docId,
      otEpoch: entered.otEpoch,
      version: v,
      clientId: "a",
      steps: stepsOf(edit),
    });
    const conflict = await x.run("docs.update", {
      key: second.key,
      operationId: newLogicalId(),
      body: { operationId: newLogicalId(), baseBodyRev: 1, content: doc("AGENT") },
    });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.data).toMatchObject({ reason: "MERGE_CONFLICT" });
  });

  it("does not let archived docs starve live ones in docs.list", async () => {
    const x = await setup();
    const archived: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const made = await x.create(x.alice, x.scopeA, `Gone ${i}`);
      await x.alice.mutation(api.docs.archiveDoc, {
        ...x.w,
        operationId: newLogicalId(),
        docId: made.docId,
      });
      archived.push(made.key);
    }
    const live = await x.create(x.alice, x.scopeA, "Still here");
    const list = await x.run("docs.list", { scopeKey: x.scopeA });
    const keys = list.json.docs.map((row: Json) => row.key);
    expect(keys).toEqual([live.key]);
    for (const key of archived) expect(keys).not.toContain(key);
  });
});

describe("teamKey on docs.list, docs.create and docs.publish", () => {
  it("lists by teamKey like scopeKey, and refuses both and a team the key cannot read", async () => {
    const x = await setup();
    await x.create(x.olivia, "ws", "Handbook", "ws body");
    const a = await x.create(x.alice, x.scopeA, "Team A spec", "a body");
    await x.create(x.bob, x.scopeB, "Team B private", "b body");
    const byKey = await x.run("docs.list", { teamKey: "TMA" });
    expect(byKey.status).toBe(200);
    expect(byKey.json.docs.map((row: Json) => row.key)).toEqual([a.key]);
    expect(byKey.json.docs[0]).toMatchObject({ teamKey: "TMA" });

    const both = await x.run("docs.list", { teamKey: "TMA", scopeKey: x.scopeA });
    expect(both.status).toBe(400);
    expect(both.json.error).toMatchObject({ code: "VALIDATION", data: { field: "teamKey" } });
    // Team B is outside the key's teamIds; an unknown key looks the same.
    for (const teamKey of ["TMB", "NOPE"]) {
      const hidden = await x.run("docs.list", { teamKey });
      expect(hidden.status).toBe(404);
      expect(hidden.json.error).toEqual({ code: "NOT_FOUND", message: "Team not found" });
    }
  });

  it("creates a live team doc by teamKey for a publish key, and a draft without publish", async () => {
    const x = await setup();
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "By team key",
      teamKey: "TMA",
      body: { operationId: newLogicalId(), content: doc("hello") },
    });
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ draft: false, docId, bodyRev: 1 });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId }))?.scopeKey).toBe(x.scopeA);

    const drafter = await setup({ scopes: ["read", "drafts:write"] });
    const draftId = newLogicalId();
    const draft = await drafter.run("docs.create", {
      operationId: newLogicalId(),
      docId: draftId,
      title: "Wants a team",
      teamKey: "TMA",
    });
    expect(draft.json).toMatchObject({ draft: true });
    expect(
      (await drafter.alice.query(api.docs.getDoc, { ...drafter.w, docId: draftId }))?.scopeKey,
    ).toBe(`user:${drafter.s.alice.memberId}`);
  });

  it("refuses scopeKey with teamKey, and a team outside the key, on docs.create", async () => {
    const x = await setup();
    const both = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Both",
      teamKey: "TMA",
      scopeKey: x.scopeA,
    });
    expect(both.status).toBe(400);
    expect(both.json.error).toMatchObject({ code: "VALIDATION", data: { field: "teamKey" } });
    for (const teamKey of ["TMB", "NOPE"]) {
      const hidden = await x.run("docs.create", {
        operationId: newLogicalId(),
        docId: newLogicalId(),
        title: "Hidden",
        teamKey,
      });
      expect(hidden.status).toBe(404);
      expect(hidden.json.error.message).toBe("Team not found");
    }
    const rows = await x.t.run(async (ctx) => (await ctx.db.query("docs").collect()).length);
    expect(rows).toBe(0);
  });

  it("replays a retried create by teamKey", async () => {
    const x = await setup();
    const request = {
      operationId: newLogicalId(),
      docId: newLogicalId(),
      title: "Once",
      teamKey: "TMA",
    };
    const first = await x.run("docs.create", request);
    const retry = await x.run("docs.create", request);
    expect(retry.status).toBe(200);
    expect(retry.json).toMatchObject({ docId: request.docId, key: first.json.key });
  });

  async function draftOf(x: Awaited<ReturnType<typeof setup>>) {
    const docId = newLogicalId();
    const created = await x.run("docs.create", {
      operationId: newLogicalId(),
      docId,
      title: "Proposal",
      body: { operationId: newLogicalId(), content: doc("draft text") },
    });
    return { docId, key: created.json.key as string };
  }

  it("publishes by teamKey, with the same result as toScopeKey, and replays a retry", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    const operationId = newLogicalId();
    const published = await x.run("docs.publish", { key: draft.key, operationId, teamKey: "TMA" });
    expect(published).toMatchObject({ status: 200, json: { otEpoch: 1 } });
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: draft.docId }))?.scopeKey).toBe(
      x.scopeA,
    );
    const retry = await x.run("docs.publish", { key: draft.key, operationId, teamKey: "TMA" });
    expect(retry).toMatchObject({ status: 200, json: { otEpoch: 1 } });
  });

  it("still publishes by toScopeKey", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    const published = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: x.scopeA,
    });
    expect(published.status).toBe(200);
  });

  it("needs exactly one of teamKey and toScopeKey, and never publishes to ws or a hidden team", async () => {
    const x = await setup();
    const draft = await draftOf(x);
    const neither = await x.run("docs.publish", { key: draft.key, operationId: newLogicalId() });
    expect(neither.status).toBe(400);
    expect(neither.json.error).toMatchObject({ code: "VALIDATION", data: { field: "teamKey" } });
    const both = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      teamKey: "TMA",
      toScopeKey: x.scopeA,
    });
    expect(both.status).toBe(400);
    expect(both.json.error.data).toMatchObject({ field: "teamKey" });
    // A team key cannot name `ws`; the scope form still answers reason agent.
    const ws = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      toScopeKey: "ws",
    });
    expect(ws.status).toBe(403);
    expect(ws.json.error.data).toMatchObject({ reason: "agent" });
    for (const teamKey of ["TMB", "NOPE"]) {
      const hidden = await x.run("docs.publish", {
        key: draft.key,
        operationId: newLogicalId(),
        teamKey,
      });
      expect(hidden.status).toBe(404);
      expect(hidden.json.error.message).toBe("Team not found");
    }
    expect((await x.alice.query(api.docs.getDoc, { ...x.w, docId: draft.docId }))?.scopeKey).toBe(
      `user:${x.s.alice.memberId}`,
    );
  });

  it("publish by teamKey still needs the publish scope", async () => {
    const x = await setup({ scopes: ["read", "drafts:write"] });
    const draft = await draftOf(x);
    const refused = await x.run("docs.publish", {
      key: draft.key,
      operationId: newLogicalId(),
      teamKey: "TMA",
    });
    expect(refused.status).toBe(403);
  });
});
