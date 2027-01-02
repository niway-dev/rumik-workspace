import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// Plan 1, item 1: `specDocId` / `specDocKey` and `descriptionJson` on `issues.create`, and
// `specDocId` / `specDocKey` on `issues.update`, through the HTTP transport.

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
  return { status: response.status, json: (parsed.data ?? parsed) as Json, error: parsed.error };
}

const paragraphs = (...texts: string[]) => ({
  type: "doc",
  content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

/** Bob (teams A and B) delegates an agent; Olivia (owner) writes the docs and the human issues. */
async function setup(opts: { scopes?: Scope[]; teamIds?: string[] } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    scopes: opts.scopes ?? ["read", "drafts:write", "publish", "lease"],
    ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
  });
  const run = (name: string, body: unknown = {}, key = agent.key) => call(t, name, key, body);
  const createDoc = async (scopeKey: string, title: string) => {
    const docId = newLogicalId();
    await olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title,
    });
    const view = await olivia.query(api.docs.getDoc, { ...w, docId });
    return { docId, key: view!.key };
  };
  const issueRow = (issueId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  const operationsOf = (operationId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("operations")
        .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
        .collect(),
    );
  const issuesCount = () => t.run(async (ctx) => (await ctx.db.query("issues").collect()).length);
  const createIssue = async (title: string, extra: Record<string, unknown> = {}) => {
    const created = await run("issues.create", {
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamKey: "TMA",
      title,
      ...extra,
    });
    return created;
  };
  return {
    t,
    s,
    w,
    olivia,
    agent,
    run,
    createDoc,
    issueRow,
    operationsOf,
    issuesCount,
    createIssue,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const base = (extra: Record<string, unknown> = {}) => ({
  operationId: newLogicalId(),
  issueId: newLogicalId(),
  teamKey: "TMA",
  title: "Spec'd issue",
  ...extra,
});

describe("issues.create: specDocId, specDocKey and descriptionJson (publish key, live)", () => {
  it("links the spec doc by key and writes the description with the issue", async () => {
    const x = await setup();
    const spec = await x.createDoc("ws", "Spec");
    const request = base({
      specDocKey: spec.key,
      descriptionJson: JSON.stringify(paragraphs("Build the thing")),
    });
    const created = await x.run("issues.create", request);
    expect(created.status).toBe(200);
    expect(created.json).toMatchObject({ draft: false, issueId: request.issueId });
    expect((await x.issueRow(request.issueId))?.specDocId).toBe(spec.docId);

    const got = await x.run("issues.get", { key: created.json.key });
    expect(got.json.description.doc).toEqual(paragraphs("Build the thing"));
    expect(got.json.issue.specDocId).toBe(spec.docId);
  });

  it("takes the spec doc by id and a team doc of the issue's own team", async () => {
    const x = await setup();
    const spec = await x.createDoc(`team:${x.s.teamA}`, "Team spec");
    const request = base({ specDocId: spec.docId });
    expect((await x.run("issues.create", request)).status).toBe(200);
    expect((await x.issueRow(request.issueId))?.specDocId).toBe(spec.docId);
  });

  it("refuses both specDocId and specDocKey, and writes nothing", async () => {
    const x = await setup();
    const spec = await x.createDoc("ws", "Spec");
    const refused = await x.run(
      "issues.create",
      base({ specDocId: spec.docId, specDocKey: spec.key }),
    );
    expect(refused.status).toBe(400);
    expect(refused.error).toMatchObject({ code: "VALIDATION", data: { field: "specDocKey" } });
    expect(await x.issuesCount()).toBe(0);
  });

  it("answers an unknown and an unreadable spec key alike: 404", async () => {
    const x = await setup();
    const other = await x.createDoc(`user:${x.s.olivia.memberId}`, "Olivia's private draft");
    const unknown = await x.run("issues.create", base({ specDocKey: "DOC-999" }));
    const unreadable = await x.run("issues.create", base({ specDocKey: other.key }));
    const notAKey = await x.run("issues.create", base({ specDocKey: "RMK-1" }));
    for (const response of [unknown, unreadable, notAKey]) {
      expect(response.status).toBe(404);
      expect(response.error).toEqual({ code: "NOT_FOUND", message: "Document not found" });
    }
    expect(await x.issuesCount()).toBe(0);
  });

  it("refuses a doc the whole team cannot read, even when the key can", async () => {
    const x = await setup();
    const other = await x.createDoc(`team:${x.s.teamB}`, "Team B only");
    const byKey = await x.run("issues.create", base({ specDocKey: other.key }));
    expect(byKey.status).toBe(400);
    expect(byKey.error).toMatchObject({ code: "VALIDATION", data: { field: "specDocId" } });
    const byId = await x.run("issues.create", base({ specDocId: other.docId }));
    expect(byId.status).toBe(400);
    expect(byId.error.data).toMatchObject({ field: "specDocId" });
    const missing = await x.run("issues.create", base({ specDocId: newLogicalId() }));
    expect(missing.error.data).toMatchObject({ field: "specDocId" });
    expect(await x.issuesCount()).toBe(0);
  });

  it("replays a retry by operationId: one issue, one description", async () => {
    const x = await setup();
    const spec = await x.createDoc("ws", "Spec");
    const request = base({
      specDocKey: spec.key,
      descriptionJson: JSON.stringify(paragraphs("Once")),
    });
    const first = await x.run("issues.create", request);
    const retry = await x.run("issues.create", request);
    expect(retry.status).toBe(200);
    expect(retry.json).toEqual({ ...first.json, replayed: true });
    expect(await x.issuesCount()).toBe(1);
    const got = await x.run("issues.get", { key: first.json.key });
    expect(got.json.description).toMatchObject({
      doc: paragraphs("Once"),
      bodyRev: expect.any(Number),
    });
  });

  it("refuses a description that is not a ProseMirror document, and writes nothing", async () => {
    const x = await setup();
    for (const descriptionJson of ["not json", JSON.stringify({ type: "nope" })]) {
      const refused = await x.run("issues.create", base({ descriptionJson }));
      expect(refused.status).toBe(400);
      expect(refused.error).toMatchObject({
        code: "VALIDATION",
        data: { field: "descriptionJson" },
      });
    }
    expect(await x.issuesCount()).toBe(0);
  });

  it("takes a description far over 64 KiB (the route has the document body cap)", async () => {
    const x = await setup();
    const big = JSON.stringify(paragraphs("x".repeat(300 * 1024)));
    const created = await x.run("issues.create", base({ descriptionJson: big }));
    expect(created.status).toBe(200);
    const tooBig = await x.run(
      "issues.create",
      base({ descriptionJson: JSON.stringify(paragraphs("x".repeat(600 * 1024))) }),
    );
    expect(tooBig.status).toBe(400);
    expect(tooBig.error.data).toMatchObject({ field: "descriptionJson" });
  });

  it("is refused by a key without drafts:write, before anything is read", async () => {
    const x = await setup({ scopes: ["read", "publish"] });
    const spec = await x.createDoc("ws", "Spec");
    const refused = await x.run("issues.create", base({ specDocKey: spec.key }));
    expect(refused.status).toBe(403);
    expect(await x.issuesCount()).toBe(0);
  });
});

describe("issues.create: the private draft path (no publish scope)", () => {
  const draftScopes: Scope[] = ["read", "drafts:write"];

  it("keeps specDocId and descriptionJson in the create op, and a retry finds the same changeset", async () => {
    const x = await setup({ scopes: draftScopes });
    const spec = await x.createDoc("ws", "Spec");
    const request = base({
      specDocKey: spec.key,
      descriptionJson: JSON.stringify(paragraphs("Draft text")),
    });
    const first = await x.run("issues.create", request);
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ draft: true });
    const [op] = await x.operationsOf(request.operationId);
    expect(op!.patch).toMatchObject({
      opType: "create",
      targetId: request.issueId,
      patch: {
        specDocId: spec.docId,
        descriptionJson: JSON.stringify(paragraphs("Draft text")),
        title: "Spec'd issue",
      },
    });
    expect((op!.patch as Json).patch.specDocKey).toBeUndefined();
    const retry = await x.run("issues.create", request);
    expect(retry.json).toEqual({ ...first.json, replayed: true });
    expect(await x.issuesCount()).toBe(0);
  });

  it("refuses both spec fields, an unreadable key, a doc the team cannot read and a bad description", async () => {
    const x = await setup({ scopes: draftScopes });
    const spec = await x.createDoc("ws", "Spec");
    const other = await x.createDoc(`user:${x.s.olivia.memberId}`, "Olivia's private draft");
    const both = await x.run(
      "issues.create",
      base({ specDocId: spec.docId, specDocKey: spec.key }),
    );
    expect(both.error).toMatchObject({ code: "VALIDATION", data: { field: "specDocKey" } });
    const hidden = await x.run("issues.create", base({ specDocKey: other.key }));
    expect(hidden.status).toBe(404);
    const bad = await x.run("issues.create", base({ descriptionJson: "not json" }));
    expect(bad.status).toBe(400);
    expect(bad.error.data.field).toBe("patch.descriptionJson");
    const huge = await x.run(
      "issues.create",
      base({ descriptionJson: JSON.stringify(paragraphs("x".repeat(70 * 1024))) }),
    );
    expect(huge.status).toBe(400);
    expect(huge.error.data.field).toBe("patch.descriptionJson");
    // Nothing was left behind: not an issue, not a changeset.
    const changesets = await x.t.run(
      async (ctx) => (await ctx.db.query("changesets").collect()).length,
    );
    expect(changesets).toBe(0);
  });

  it("refuses at draft time a doc the issue's team cannot read", async () => {
    const x = await setup({ scopes: draftScopes });
    const other = await x.createDoc(`team:${x.s.teamB}`, "Team B only");
    const refused = await x.run("issues.create", base({ specDocId: other.docId }));
    expect(refused.status).toBe(400);
    expect(refused.error.data).toMatchObject({ field: "specDocId" });
  });
});

describe("issues.update: specDocId and specDocKey in the patch", () => {
  async function withIssue(x: Setup) {
    const created = await x.createIssue("Needs a spec");
    return { key: created.json.key as string, issueId: created.json.issueId as string };
  }

  it("sets the spec doc by key, by id, and clears it with null", async () => {
    const x = await setup();
    const issue = await withIssue(x);
    const spec = await x.createDoc("ws", "Spec");
    const second = await x.createDoc(`team:${x.s.teamA}`, "Second");

    const byKey = await x.run("issues.update", {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocKey: spec.key },
    });
    expect(byKey.status).toBe(200);
    expect((await x.issueRow(issue.issueId))?.specDocId).toBe(spec.docId);

    await x.run("issues.update", {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocId: second.docId },
    });
    expect((await x.issueRow(issue.issueId))?.specDocId).toBe(second.docId);

    await x.run("issues.update", {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocId: null },
    });
    expect((await x.issueRow(issue.issueId))?.specDocId).toBeUndefined();

    await x.run("issues.update", {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocKey: spec.key },
    });
    await x.run("issues.update", {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocKey: null },
    });
    expect((await x.issueRow(issue.issueId))?.specDocId).toBeUndefined();
  });

  it("refuses both fields, even when one is null, and changes nothing", async () => {
    const x = await setup();
    const issue = await withIssue(x);
    const spec = await x.createDoc("ws", "Spec");
    for (const patch of [
      { specDocId: spec.docId, specDocKey: spec.key },
      { specDocId: null, specDocKey: spec.key },
      { specDocId: spec.docId, specDocKey: null },
      { title: "Renamed", specDocId: null, specDocKey: null },
    ]) {
      const refused = await x.run("issues.update", {
        key: issue.key,
        operationId: newLogicalId(),
        patch,
      });
      expect(refused.status).toBe(400);
      expect(refused.error).toMatchObject({ code: "VALIDATION", data: { field: "specDocKey" } });
    }
    const row = await x.issueRow(issue.issueId);
    expect(row?.title).toBe("Needs a spec");
    expect(row?.specDocId).toBeUndefined();
  });

  it("answers an unknown and an unreadable key alike: 404", async () => {
    const x = await setup();
    const issue = await withIssue(x);
    const hidden = await x.createDoc(`user:${x.s.olivia.memberId}`, "Olivia's private draft");
    for (const specDocKey of ["DOC-999", hidden.key, "nope"]) {
      const refused = await x.run("issues.update", {
        key: issue.key,
        operationId: newLogicalId(),
        patch: { specDocKey },
      });
      expect(refused.status).toBe(404);
      expect(refused.error).toEqual({ code: "NOT_FOUND", message: "Document not found" });
    }
    expect((await x.issueRow(issue.issueId))?.specDocId).toBeUndefined();
  });

  it("refuses a doc the whole team cannot read, by key and by id", async () => {
    const x = await setup();
    const issue = await withIssue(x);
    const other = await x.createDoc(`team:${x.s.teamB}`, "Team B only");
    for (const patch of [{ specDocKey: other.key }, { specDocId: other.docId }]) {
      const refused = await x.run("issues.update", {
        key: issue.key,
        operationId: newLogicalId(),
        patch,
      });
      expect(refused.status).toBe(400);
      expect(refused.error).toMatchObject({ code: "VALIDATION", data: { field: "specDocId" } });
    }
    expect((await x.issueRow(issue.issueId))?.specDocId).toBeUndefined();
  });

  it("replays a retried key-based update by operationId, and needs the publish scope", async () => {
    const x = await setup();
    const issue = await withIssue(x);
    const spec = await x.createDoc("ws", "Spec");
    const request = {
      key: issue.key,
      operationId: newLogicalId(),
      patch: { specDocKey: spec.key },
    };
    const first = await x.run("issues.update", request);
    const retry = await x.run("issues.update", request);
    expect(retry.status).toBe(200);
    expect(retry.json).toEqual(first.json);
    expect((await x.operationsOf(request.operationId)).length).toBe(1);

    const readOnly = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.bob.memberId,
      scopes: ["read", "drafts:write"],
    });
    const refused = await x.run(
      "issues.update",
      { key: issue.key, operationId: newLogicalId(), patch: { specDocKey: null } },
      readOnly.key,
    );
    expect(refused.status).toBe(403);
    expect((await x.issueRow(issue.issueId))?.specDocId).toBe(spec.docId);
  });
});

describe("issues: docIds and docKeys, the documents linked besides the spec", () => {
  async function three(x: Setup) {
    return {
      spec: await x.createDoc("ws", "Spec"),
      notes: await x.createDoc(`team:${x.s.teamA}`, "Notes"),
      research: await x.createDoc("ws", "Research"),
    };
  }
  const update = (x: Setup, key: string, patch: Record<string, unknown>) =>
    x.run("issues.update", { key, operationId: newLogicalId(), patch });

  it("creates with three documents by key; issues.get returns the ids and the keys, spec first", async () => {
    const x = await setup();
    const { spec, notes, research } = await three(x);
    const created = await x.run(
      "issues.create",
      base({ specDocKey: spec.key, docKeys: [notes.key, research.key, notes.key] }),
    );
    expect(created.status).toBe(200);
    const got = await x.run("issues.get", { key: created.json.key });
    expect(got.json.issue.specDocId).toBe(spec.docId);
    expect(got.json.issue.docIds).toEqual([notes.docId, research.docId]);
    expect(got.json.docs).toEqual([
      { id: spec.docId, key: spec.key },
      { id: notes.docId, key: notes.key },
      { id: research.docId, key: research.key },
    ]);
  });

  it("leaves a linked document the key cannot read out of docs, without its key", async () => {
    const x = await setup();
    const { spec, notes, research } = await three(x);
    const draft = await x.createDoc(`user:${x.s.olivia.memberId}`, "Private");
    const created = await x.createIssue("Stale link", {
      specDocKey: spec.key,
      docKeys: [notes.key, research.key],
    });
    const row = (await x.issueRow(created.json.issueId))!;
    await x.t.run((ctx) =>
      ctx.db.patch(row._id, { docIds: [notes.docId, draft.docId, research.docId] }),
    );

    const got = await x.run("issues.get", { key: created.json.key });
    expect(got.status).toBe(200);
    expect(got.json.issue.docIds).toEqual([notes.docId, draft.docId, research.docId]);
    expect(got.json.docs).toEqual([
      { id: spec.docId, key: spec.key },
      { id: notes.docId, key: notes.key },
      { id: research.docId, key: research.key },
    ]);
    expect(JSON.stringify(got.json)).not.toContain(draft.key);
  });

  it("creates with docIds, and an issue without documents has neither field", async () => {
    const x = await setup();
    const { notes } = await three(x);
    const linked = await x.createIssue("By id", { docIds: [notes.docId] });
    expect((await x.issueRow(linked.json.issueId))?.docIds).toEqual([notes.docId]);
    const empty = await x.createIssue("None", { docKeys: [] });
    const got = await x.run("issues.get", { key: empty.json.key });
    expect(got.json.issue.docIds).toBeUndefined();
    expect(got.json.docs).toBeUndefined();
  });

  it("replaces the list on update, keeps it on an unrelated patch and clears it with []", async () => {
    const x = await setup();
    const { notes, research } = await three(x);
    const { json } = await x.createIssue("Update", { docKeys: [notes.key] });
    const ids = async () => (await x.issueRow(json.issueId))?.docIds;

    expect((await update(x, json.key, { docKeys: [research.key, notes.key] })).status).toBe(200);
    expect(await ids()).toEqual([research.docId, notes.docId]);
    await update(x, json.key, { title: "Renamed" });
    expect(await ids()).toEqual([research.docId, notes.docId]);
    await update(x, json.key, { docIds: [notes.docId] });
    expect(await ids()).toEqual([notes.docId]);
    await update(x, json.key, { docKeys: [] });
    expect(await ids()).toBeUndefined();
    await update(x, json.key, { docIds: [notes.docId] });
    await update(x, json.key, { docIds: [] });
    expect(await ids()).toBeUndefined();
  });

  it("keeps the other documents on an old call that only sends specDocId", async () => {
    const x = await setup();
    const { spec, notes, research } = await three(x);
    const { json } = await x.createIssue("Old call", { docKeys: [notes.key, research.key] });
    expect((await update(x, json.key, { specDocId: spec.docId })).status).toBe(200);
    expect(await x.issueRow(json.issueId)).toMatchObject({
      specDocId: spec.docId,
      docIds: [notes.docId, research.docId],
    });
    await update(x, json.key, { specDocId: null });
    expect((await x.issueRow(json.issueId))?.docIds).toEqual([notes.docId, research.docId]);
  });

  it("refuses docIds with docKeys, and more than 20, on create and update", async () => {
    const x = await setup();
    const { notes } = await three(x);
    const both = { docIds: [notes.docId], docKeys: [notes.key] };
    const create = await x.run("issues.create", base(both));
    expect(create.status).toBe(400);
    expect(create.error).toMatchObject({ code: "VALIDATION", data: { field: "docKeys" } });
    const many = Array.from({ length: 21 }, (_, i) => `DOC-${i + 100}`);
    const tooMany = await x.run("issues.create", base({ docKeys: many }));
    expect(tooMany.error).toMatchObject({ code: "VALIDATION", data: { field: "docIds" } });
    expect(await x.issuesCount()).toBe(0);

    const { json } = await x.createIssue("Update");
    const patched = await update(x, json.key, { ...both, title: "Renamed" });
    expect(patched.error).toMatchObject({ code: "VALIDATION", data: { field: "docKeys" } });
    expect((await x.issueRow(json.issueId))?.title).toBe("Update");
  });

  it("answers an unknown and an unreadable key alike: 404, and writes nothing", async () => {
    const x = await setup();
    const { notes } = await three(x);
    const hidden = await x.createDoc(`user:${x.s.olivia.memberId}`, "Olivia's private draft");
    const { json } = await x.createIssue("Keys");
    for (const bad of ["DOC-999", hidden.key, "nope"]) {
      const docKeys = [notes.key, bad];
      for (const response of [
        await x.run("issues.create", base({ docKeys })),
        await update(x, json.key, { docKeys }),
      ]) {
        expect(response.status).toBe(404);
        expect(response.error).toEqual({ code: "NOT_FOUND", message: "Document not found" });
      }
    }
    expect(await x.issuesCount()).toBe(1);
    expect((await x.issueRow(json.issueId))?.docIds).toBeUndefined();
  });

  it("refuses a doc the issue's team cannot read", async () => {
    const x = await setup();
    const other = await x.createDoc(`team:${x.s.teamB}`, "Team B only");
    const created = await x.run("issues.create", base({ docKeys: [other.key] }));
    expect(created.error).toMatchObject({ code: "VALIDATION", data: { field: "docIds" } });
    const { json } = await x.createIssue("Team");
    const patched = await update(x, json.key, { docIds: [other.docId] });
    expect(patched.error).toMatchObject({ code: "VALIDATION", data: { field: "docIds" } });
  });

  it("refuses the spec doc among the other documents of the same call", async () => {
    const x = await setup();
    const { spec } = await three(x);
    const request = { specDocKey: spec.key, docKeys: [spec.key] };
    const created = await x.run("issues.create", base(request));
    expect(created.error).toMatchObject({ code: "VALIDATION", data: { field: "docIds" } });
    const { json } = await x.createIssue("Same");
    const patched = await update(x, json.key, request);
    expect(patched.error).toMatchObject({ code: "VALIDATION", data: { field: "docIds" } });
  });

  it("keeps the ids in the private draft's create op", async () => {
    const x = await setup({ scopes: ["read", "drafts:write"] });
    const { spec, notes } = await three(x);
    const request = base({ specDocKey: spec.key, docKeys: [notes.key] });
    const drafted = await x.run("issues.create", request);
    expect(drafted.json).toMatchObject({ draft: true });
    const [op] = await x.operationsOf(request.operationId);
    expect((op!.patch as Json).patch).toMatchObject({
      specDocId: spec.docId,
      docIds: [notes.docId],
    });
    expect((op!.patch as Json).patch.docKeys).toBeUndefined();
  });
});
