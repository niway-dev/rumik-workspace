import { Presence } from "@convex-dev/presence";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { applyPage, pageRowKeys } from "@rumik/application/sync";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "../convex/_generated/api";
import crons from "../convex/crons";
import { componentDocId, presenceRoomId } from "../convex/lib/docOt";
import { purgeDoc } from "../convex/model/docs";
import { purgeIssues } from "../convex/model/issueTrash";
import { loadIssue } from "../convex/model/issues";
import { claimLease } from "../convex/model/leases";
import schema from "../convex/schema";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { modules, newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const presence = new Presence(components.presence);

type Json = Record<string, any>;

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
    return (error as { data?: { code?: string; reason?: string; message?: string } }).data ?? null;
  }
}

/** Every DELETE the R2 client sends; nothing leaves the process. */
function fakeR2() {
  const deleted: string[] = [];
  vi.stubEnv("R2_ACCOUNT_ID", "acct");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKID");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
  vi.stubEnv("R2_BUCKET", "rumik-files");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { host, pathname } = new URL(request.url);
    if (host !== "acct.r2.cloudflarestorage.com" || request.method !== "DELETE") {
      throw new Error(`unexpected fetch ${request.method} ${request.url}`);
    }
    deleted.push(decodeURIComponent(pathname).replace("/rumik-files/", ""));
    return new Response(null, { status: 204 });
  });
  return deleted;
}

/**
 * Olivia (owner, leads A and B), Alice (member of A), Bob (member of A and B) and Carol (admin, in
 * no team: she reads team rows and cannot write them).
 */
async function setup() {
  // Keep `transactionLimits`: without it an over-sized batch passes. See docs/features/issues.md
  const t = convexTest({ schema, modules, transactionLimits: true }) as unknown as ReturnType<
    typeof newTest
  >;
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
  const privateScope = `user:${s.alice.memberId}`;
  const op = () => ({ ...w, operationId: newLogicalId() });

  const createIssue = async (extra: Json = {}, who: Who = alice) => {
    const issueId = newLogicalId();
    await who.mutation(api.issues.createIssue, {
      ...op(),
      issueId,
      teamId: s.teamA,
      title: "Work",
      ...extra,
    });
    return issueId;
  };
  const createDoc = async (who: Who = alice, scopeKey = scopeA, title = "Spec", text = "hello") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    await who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: content(text),
    });
    return docId;
  };
  const trash = (issueIds: string[], who: Who = alice) =>
    who.mutation(api.issues.deleteIssues, { ...op(), issueIds });
  const trashDoc = (docId: string, who: Who = alice) =>
    who.mutation(api.docs.deleteDoc, { ...op(), docId });
  const restore = (issueIds: string[], who: Who = alice) =>
    who.mutation(api.issues.restoreIssues, { ...op(), issueIds });
  const restoreDocOf = (docId: string, who: Who = alice) =>
    who.mutation(api.docs.restoreDoc, { ...op(), docId });
  const deleteNow = (issueIds: string[], who: Who = olivia, operationId = newLogicalId()) =>
    who.mutation(api.issues.purgeIssues, { ...w, operationId, issueIds });
  const deleteDocNow = (docId: string, who: Who = olivia, operationId = newLogicalId()) =>
    who.mutation(api.docs.purgeDoc, { ...w, operationId, docId });

  const all = (table: string) =>
    t.run(async (ctx) => {
      const rows: Json[] = [];
      for await (const row of ctx.db.query(table as never)) rows.push(row);
      return rows;
    });
  /** Every row of every table that holds `needle` anywhere in it. */
  const referencing = async (needle: string) => {
    const found: { table: string; row: Json }[] = [];
    for (const table of Object.keys(schema.tables)) {
      for (const row of await all(table)) {
        if (JSON.stringify(row).includes(needle)) found.push({ table, row });
      }
    }
    return found;
  };
  const tablesOf = async (needle: string) =>
    [...new Set((await referencing(needle)).map((hit) => hit.table))].sort();
  const rowOf = async (table: "issues" | "docs", id: string) =>
    (await all(table)).find((row) => row.id === id);
  const exitsOf = async (rootId: string) =>
    (await all("operations")).filter((row) => row.rootId === rootId && row.kind === "exit");

  /** Past the retention of everything deleted so far. */
  const expire = () => vi.setSystemTime(Date.now() + 30 * DAY + 60_000);
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  /** The daily cron and everything it schedules. */
  const sweep = async () => {
    const first = await t.mutation(internal.trashRetention.purgeExpiredTrash, {});
    await drain();
    return first;
  };
  const dryRun = () => t.action(internal.trashRetention.countExpiredTrash, {});
  /** One batch of one item, by hand. */
  const batch = async (table: "issues" | "docs", id: string) => {
    const row = (await rowOf(table, id))!;
    return await t.mutation(internal.trashRetention.purgeRoot, {
      target: { table, id: row._id } as never,
    });
  };
  /** A crash between batches: whatever was scheduled never runs. */
  const crash = () =>
    t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
      }
    });

  return {
    t,
    s,
    w,
    olivia,
    alice,
    bob,
    carol,
    scopeA,
    privateScope,
    op,
    createIssue,
    createDoc,
    trash,
    trashDoc,
    restore,
    restoreDocOf,
    deleteNow,
    deleteDocNow,
    all,
    referencing,
    tablesOf,
    rowOf,
    exitsOf,
    expire,
    drain,
    sweep,
    dryRun,
    batch,
    crash,
  };
}

type X = Awaited<ReturnType<typeof setup>>;

/** An attachment of one root: a Convex file, or the same row turned into an R2 one. */
async function attach(x: X, rootKind: "issue" | "doc", rootId: string, store: "convex" | "r2") {
  const root = {
    ...x.w,
    rootKind,
    rootId,
    ...(rootKind === "issue" ? { teamId: x.s.teamA } : {}),
  };
  const storageId = await x.t.run((ctx) =>
    ctx.storage.store(
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])]),
    ),
  );
  const attachmentId = await reserve(x.t, x.alice, root, storageId);
  if (store === "convex") {
    await x.alice.action(api.attachments.finalize, { ...root, attachmentId, storageId });
  } else {
    await x.t.run(async (ctx) => {
      const row = (await ctx.db.query("attachments").collect()).find(
        (entry) => entry.id === attachmentId,
      )!;
      await ctx.db.patch(row._id, {
        store: "r2",
        key: `files/${attachmentId}`,
        state: "attached",
      });
      await ctx.storage.delete(storageId);
    });
  }
  return { attachmentId, storageId };
}

/** A draft of `alice` with one `update` of `targetId`, left open or discarded. */
async function draftOf(
  x: X,
  targetKind: "issue" | "doc",
  targetId: string,
  patch: Json,
  { discard = false } = {},
) {
  const changesetId = newLogicalId();
  await x.alice.mutation(api.changesets.createChangeset, {
    ...x.op(),
    changesetId,
    name: "A draft",
  });
  await x.alice.mutation(api.changesets.appendChangesetOp, {
    ...x.op(),
    changesetId,
    op: {
      opType: "update",
      targetKind,
      targetId,
      targetScopeKey: x.scopeA,
      baseRev: 1,
      patch,
    } as never,
  });
  if (discard) {
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
  }
  return changesetId;
}

/**
 * An issue that something in every table with an issue id points at, and a doc for a spec link.
 * Every text of the issue starts with `Zebra`.
 */
async function populatedIssue(x: X) {
  const linked = await x.createDoc(x.alice, x.scopeA, "Linked", "linked");
  const id = await x.createIssue({
    title: "Zebra-title",
    assigneeMemberId: x.s.bob.memberId,
    descriptionJson: JSON.stringify(content("Zebra-description")),
    docIds: [linked],
  });
  const number = (await x.rowOf("issues", id))!.number as number;
  const createOperation = (await x.all("operations")).find(
    (row) => row.rootId === id && row.kind === "create",
  )!;
  const child = await x.createIssue({ title: "Child", parentIssueId: id });
  await x.bob.mutation(api.comments.addComment, {
    ...x.op(),
    rootKind: "issue",
    rootId: id,
    body: "Zebra-comment",
  });
  const agent = await seedAgent(x.t, {
    workspaceId: x.s.workspaceId,
    memberId: x.s.alice.memberId,
  });
  await runAsAgent(x.t, agent.keyHash, async (ctx) =>
    claimLease(ctx, ctx.access, {
      issue: await loadIssue(ctx, ctx.access, id),
      operationId: newLogicalId(),
      tokenHash: "hash",
    }),
  );
  const file = await attach(x, "issue", id, "convex");
  const r2 = await attach(x, "issue", id, "r2");

  const openDraft = await draftOf(x, "issue", id, { title: "Zebra-open-draft" });
  const closedDraft = await draftOf(
    x,
    "issue",
    id,
    { title: "Zebra-closed-draft" },
    { discard: true },
  );

  const linkingDoc = await x.createDoc(x.alice, x.scopeA, "Linking", "see it");
  await x.t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("docLinks", {
      id: newLogicalId(),
      workspaceId: x.s.workspaceId,
      rootKind: "doc",
      rootId: linkingDoc,
      targetKind: "issue",
      targetId: id,
      targetKey: "RMK-1",
      label: "see it",
    });
    await ctx.db.insert("pullRequestLinks", {
      id: newLogicalId(),
      workspaceId: x.s.workspaceId,
      rootKind: "issue",
      rootId: id,
      provider: "github",
      externalId: "1",
      repoExternalId: "2",
      repoFullName: "acme/app",
      number: 7,
      url: "https://github.com/acme/app/pull/7",
      title: "Zebra-pull-request",
      state: "open",
      reviewState: "none",
      targetBranch: "main",
      isClosing: true,
      isFork: false,
      authorExternalId: "3",
      authorLogin: "octo",
      trusted: true,
      externalUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("ruleEvaluationState", {
      workspaceId: x.s.workspaceId,
      issueId: id,
      ruleId: "rule",
      evaluatedAt: now,
    });
    await ctx.db.insert("linearImportMap", {
      workspaceId: x.s.workspaceId,
      kind: "issue",
      linearId: "lin-1",
      rumikId: id,
      createdAt: now,
    });
  });

  return {
    id,
    number,
    createOperation,
    child,
    file,
    r2,
    openDraft,
    closedDraft,
    linkingDoc,
    agent,
  };
}

/**
 * `deleteDoc` already clears the spec links of a doc; this puts one back, as a write that raced the
 * delete would leave it.
 */
const linkSpec = (x: X, issueId: string, docId: string) =>
  x.t.run(async (ctx) => {
    const issue = (await ctx.db.query("issues").collect()).find((row) => row.id === issueId)!;
    await ctx.db.patch(issue._id, { specDocId: docId });
  });

/** Puts a `docIds` link and its reverse-index row back after a delete, as a raced write would. */
const linkDoc = (x: X, issueId: string, docId: string) =>
  x.t.run(async (ctx) => {
    const issue = (await ctx.db.query("issues").collect()).find((row) => row.id === issueId)!;
    await ctx.db.patch(issue._id, { docIds: [docId] });
    await ctx.db.insert("issueDocLinks", {
      workspaceId: x.s.workspaceId,
      issueId,
      docId,
    });
  });

/** A doc that something in every table with a doc id points at. Its texts start with `Yak`. */
async function populatedDoc(x: X) {
  const id = await x.createDoc(x.alice, x.scopeA, "Yak-title", "Yak-text #yaktag");
  await x.bob.mutation(api.comments.addComment, {
    ...x.op(),
    rootKind: "doc",
    rootId: id,
    body: "Yak-comment",
  });
  await x.alice.mutation(api.docGrants.grantToTeam, {
    ...x.op(),
    grantId: newLogicalId(),
    docId: id,
    granteeTeamId: x.s.teamB,
    role: "view",
  });
  const file = await attach(x, "doc", id, "convex");

  // A live session: the steps sit in the sync component, and Alice is in the presence room.
  const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId: id });
  await x.alice.mutation(api.docsCollab.submitSteps, {
    ...x.w,
    docId: id,
    otEpoch,
    version: 1,
    clientId: "a",
    steps: appendParagraph(content("Yak-text #yaktag"), "Yak-typed"),
  });
  await x.alice.mutation(api.docsPresence.heartbeat, {
    ...x.w,
    docId: id,
    sessionId: "session-1234",
  });

  const follower = await x.createIssue({ title: "Follows the spec", specDocId: id });
  const openDraft = await draftOf(x, "doc", id, { title: "Yak-open-draft" });
  const otherDoc = await x.createDoc(x.alice, x.scopeA, "Other", "links to it");

  await x.t.run(async (ctx) => {
    const now = Date.now();
    const link = {
      workspaceId: x.s.workspaceId,
      rootKind: "doc" as const,
      targetKind: "doc" as const,
    };
    await ctx.db.insert("docLinks", {
      ...link,
      id: newLogicalId(),
      rootId: id,
      targetId: otherDoc,
      targetKey: "Other",
    });
    await ctx.db.insert("docLinks", {
      ...link,
      id: newLogicalId(),
      rootId: otherDoc,
      targetId: id,
      targetKey: "DOC-1",
      label: "links to it",
    });
    // A safety copy, with its text, as `saveDocDraft` keeps one.
    const versionId = newLogicalId();
    await ctx.db.insert("docDraftVersions", {
      id: versionId,
      workspaceId: x.s.workspaceId,
      scopeKey: x.privateScope,
      changesetId: newLogicalId(),
      docId: id,
      kind: "checkpoint",
      savedAt: now,
      createdAt: now,
    });
    await ctx.db.insert("docDraftVersionBodies", {
      workspaceId: x.s.workspaceId,
      scopeKey: x.privateScope,
      versionId,
      contentJson: JSON.stringify(content("Yak-checkpoint")),
    });
    // What a publish or a live session leaves behind.
    const revisionId = newLogicalId();
    await ctx.db.insert("docRevisions", {
      id: revisionId,
      workspaceId: x.s.workspaceId,
      rootKind: "doc",
      rootId: id,
      epoch: 0,
      rev: 99,
      bodyRev: 99,
      contentHash: "hash",
      author: { kind: "system", id: "system" },
      source: "save",
      createdAt: now,
    });
    await ctx.db.insert("docRevisionBodies", {
      id: newLogicalId(),
      workspaceId: x.s.workspaceId,
      rootKind: "doc",
      rootId: id,
      revisionId,
      contentJson: JSON.stringify(content("Yak-revision")),
    });
  });

  return { id, otEpoch, file, follower, openDraft, otherDoc };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("what a purge leaves behind", () => {
  it("removes a fully populated issue from every table but the ones that keep it", async () => {
    const x = await setup();
    const deletedKeys = fakeR2();
    const issue = await populatedIssue(x);
    await x.trash([issue.id]);

    expect(await x.tablesOf(issue.id)).toEqual(
      expect.arrayContaining([
        "attachments",
        "bodies",
        "changesetOps",
        "comments",
        "docLinks",
        "issueDocLinks",
        "issueLeases",
        "issues",
        "linearImportMap",
        "notifications",
        "operations",
        "pullRequestLinks",
        "ruleEvaluationState",
      ]),
    );
    const leaseIds = (await x.all("issueLeases")).map((row) => row.id as string);
    const noticeIds = (await x.all("notifications")).map((row) => row.id as string);
    expect(leaseIds.length).toBeGreaterThan(0);
    expect(noticeIds.length).toBeGreaterThan(0);

    x.expire();
    await x.sweep();

    const bySystem = (await x.all("operations")).filter(
      (row) => (row.actor as { kind: string }).kind === "system",
    );
    expect(new Set(bySystem.map((row) => row.source))).toEqual(new Set(["system"]));

    const left = await x.referencing(issue.id);
    expect(await x.tablesOf(issue.id)).toEqual(["changesetOps", "linearImportMap", "operations"]);
    expect(
      left.filter((hit) => hit.table === "changesetOps").map((hit) => hit.row.changesetId),
    ).toEqual(expect.arrayContaining([issue.openDraft, issue.closedDraft]));
    expect(await x.rowOf("issues", issue.child)).not.toHaveProperty("parentIssueId");
    for (const siblingId of [...leaseIds, ...noticeIds]) {
      expect(await x.tablesOf(siblingId)).toEqual(["operations"]);
      expect(await x.exitsOf(siblingId)).toHaveLength(1);
    }
    for (const table of ["bodies", "comments", "attachments"] as const) {
      expect((await x.all(table)).filter((row) => row.rootId === issue.id)).toEqual([]);
    }
    const link = (await x.all("docLinks")).find((row) => row.rootId === issue.linkingDoc)!;
    expect(link).toMatchObject({ targetKey: "RMK-1", label: "see it" });
    expect(link).not.toHaveProperty("targetId");

    // No text of the issue is left, except in the draft that is still open.
    const texts = await x.referencing("Zebra");
    for (const hit of texts) {
      expect(JSON.stringify(hit.row)).toContain("Zebra-open-draft");
      expect(JSON.stringify(hit.row)).not.toMatch(/Zebra-(?!open-draft)/);
      expect([hit.table, hit.row.changesetId ?? hit.row.rootId]).toEqual(
        expect.arrayContaining([issue.openDraft]),
      );
    }
    expect((await x.all("changesetOps")).find((r) => r.changesetId === issue.closedDraft)).toEqual(
      expect.objectContaining({ patch: {} }),
    );

    // Bytes and objects are gone.
    expect(await x.t.run((ctx) => ctx.db.system.get(issue.file.storageId))).toBeNull();
    expect(deletedKeys).toEqual([`files/${issue.r2.attachmentId}`]);
  });

  it("removes a fully populated doc from every table but the ones that keep it", async () => {
    const x = await setup();
    const doc = await populatedDoc(x);
    const session = () =>
      x.t.run(async (ctx) => ({
        steps: await ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
          id: componentDocId(doc.id, doc.otEpoch),
        }),
        room: await presence.listRoom(ctx, presenceRoomId(x.s.workspaceId, doc.id), false),
      }));
    const live = await session();
    expect(live.steps).not.toBeNull();
    expect(live.room).toHaveLength(1);

    await x.trashDoc(doc.id);
    await linkSpec(x, doc.follower, doc.id);
    await linkDoc(x, doc.follower, doc.id);
    expect(await x.tablesOf(doc.id)).toEqual(
      expect.arrayContaining([
        "attachments",
        "bodies",
        "changesetOps",
        "comments",
        "docDraftVersions",
        "docGrants",
        "docLinks",
        "docRevisionBodies",
        "docRevisions",
        "docs",
        "issueDocLinks",
        "issues",
        "operations",
      ]),
    );
    const grantIds = (await x.all("docGrants")).map((row) => row.id as string);
    expect(grantIds).toHaveLength(1);

    x.expire();
    await x.sweep();

    expect(await x.tablesOf(doc.id)).toEqual(["auditEvents", "changesetOps", "operations"]);
    expect(await x.all("docDraftVersionBodies")).toEqual([]);
    expect(await x.rowOf("issues", doc.follower)).not.toHaveProperty("specDocId");
    expect(await x.rowOf("issues", doc.follower)).not.toHaveProperty("docIds");
    for (const grantId of grantIds) {
      expect(await x.tablesOf(grantId)).toEqual(["auditEvents", "operations"]);
      expect(await x.exitsOf(grantId)).toHaveLength(1);
    }
    const link = (await x.all("docLinks")).find((row) => row.rootId === doc.otherDoc)!;
    expect(link).toMatchObject({ label: "links to it" });
    expect(link).not.toHaveProperty("targetId");
    for (const hit of await x.referencing("Yak")) {
      expect(JSON.stringify(hit.row)).not.toMatch(/Yak-(?!open-draft)|yaktag/);
      expect([hit.table, hit.row.changesetId ?? hit.row.rootId]).toEqual(
        expect.arrayContaining([doc.openDraft]),
      );
    }
    expect(await x.t.run((ctx) => ctx.db.system.get(doc.file.storageId))).toBeNull();
    const gone = await session();
    expect(gone.steps).toBeNull();
    expect(gone.room).toHaveLength(0);
  });

  it("keeps an open draft's op, and publishing it says the item was deleted", async () => {
    const x = await setup();
    const issueId = await x.createIssue();
    const docId = await x.createDoc();
    const ofIssue = await draftOf(x, "issue", issueId, { title: "Later" });
    const ofDoc = await draftOf(x, "doc", docId, { title: "Later" });
    await x.trash([issueId]);
    await x.trashDoc(docId);
    x.expire();
    await x.sweep();

    for (const [changesetId, noun] of [
      [ofIssue, "issue"],
      [ofDoc, "document"],
    ] as const) {
      const error = await errorOf(() =>
        x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId }),
      );
      expect(error).toMatchObject({ code: "CONFLICT", reason: "purged" });
      expect(error!.message).toContain(`This ${noun} was deleted permanently`);
      await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    }
  });

  it("says the item was deleted while its purge is still running", async () => {
    const x = await setup();
    const issueId = await x.createIssue();
    const docId = await x.createDoc();
    const ofIssue = await draftOf(x, "issue", issueId, { title: "Later" });
    const ofDoc = await draftOf(x, "doc", docId, { title: "Later" });
    await x.trash([issueId]);
    await x.trashDoc(docId);
    await x.deleteNow([issueId]);
    await x.deleteDocNow(docId);
    expect(await x.rowOf("issues", issueId)).toBeDefined();

    for (const changesetId of [ofIssue, ofDoc]) {
      expect(
        await errorOf(() =>
          x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId }),
        ),
      ).toMatchObject({ code: "CONFLICT", reason: "purged" });
    }
  });

  it("keeps no copy of an open editor draft discarded after its doc was purged", async () => {
    const x = await setup();
    const save = async (docId: string) => {
      await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
      const changesetId = newLogicalId();
      await x.alice.mutation(api.changesets.saveDocDraft, {
        ...x.op(),
        changesetId,
        docId,
        baseRev: 1,
        contentJson: JSON.stringify(content("unpublished")),
        baseContentJson: JSON.stringify(content("hello")),
      });
      return changesetId;
    };
    const purging = await x.createDoc();
    const purged = await x.createDoc();
    const kept = await x.createDoc();
    const ofPurging = await save(purging);
    const ofPurged = await save(purged);
    const ofKept = await save(kept);
    await x.trashDoc(purged);
    await x.deleteDocNow(purged);
    await x.drain();
    await x.trashDoc(purging);
    await x.deleteDocNow(purging);

    for (const changesetId of [ofPurging, ofPurged, ofKept]) {
      await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    }

    const discarded = (await x.all("docDraftVersions")).filter((row) => row.kind === "discarded");
    expect(discarded.map((row) => row.docId)).toEqual([kept]);
  });

  it("leaves a link that names the same id as another kind", async () => {
    const x = await setup();
    const docId = await x.createDoc();
    const linking = await x.createDoc();
    await x.t.run(async (ctx) => {
      for (const targetKind of ["doc", "issue"] as const) {
        await ctx.db.insert("docLinks", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "doc",
          rootId: linking,
          targetKind,
          targetId: docId,
          targetKey: targetKind,
        });
      }
    });
    await x.trashDoc(docId);
    x.expire();
    await x.sweep();

    const targets = (await x.all("docLinks")).map((link) => [link.targetKey, link.targetId]);
    expect(targets.sort()).toEqual([
      ["doc", undefined],
      ["issue", docId],
    ]);
  });

  it("renames the closed editor draft that carried the doc's title", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Yak-title", "one");
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId,
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(content("Yak-unpublished")),
      baseContentJson: JSON.stringify(content("one")),
    });
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    const draft = async () => (await x.all("changesets")).find((row) => row.id === changesetId)!;
    expect((await draft()).name).toContain("Yak-title");

    await x.trashDoc(docId);
    x.expire();
    await x.sweep();

    expect(await draft()).toMatchObject({ name: "Draft" });
    expect(await x.referencing("Yak")).toEqual([]);
  });

  it("leaves another member's feed entry that names the same draft id", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Spec", "one");
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId,
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(content("two")),
      baseContentJson: JSON.stringify(content("one")),
    });
    await x.alice.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    const named = (await x.all("operations")).find(
      (row) => row.rootId === changesetId && typeof row.patch.name === "string",
    )!;
    const { _id, _creationTime, ...copy } = named;
    const theirs = await x.t.run((ctx) =>
      ctx.db.insert("operations", {
        ...copy,
        operationId: newLogicalId(),
        scopeKey: `user:${x.s.bob.memberId}`,
        patch: { ...copy.patch, name: "Theirs" },
      } as never),
    );
    const before = await x.t.run((ctx) => ctx.db.get(theirs));

    await x.trashDoc(docId);
    x.expire();
    await x.sweep();

    expect((await x.all("changesets")).find((row) => row.id === changesetId)!.name).toBe("Draft");
    expect(await x.t.run((ctx) => ctx.db.get(theirs))).toEqual(before);
  });

  it("empties the feed and keeps the issue number and the replay of its create", async () => {
    const x = await setup();
    const issue = await populatedIssue(x);
    await x.trash([issue.id]);
    x.expire();
    await x.sweep();

    const operations = (await x.all("operations")).filter(
      (row) => row.rootId === issue.id && row.rootKind === "issue",
    );
    const created = operations.find((row) => row.kind === "create")!;
    expect(created.patch).toMatchObject({ number: issue.number, title: "" });
    expect(created.operationId).toBe(issue.createOperation.operationId);
    expect(JSON.stringify(operations)).not.toContain("Zebra");

    // The same create again answers as it did, and creates nothing.
    const replay = await x.alice.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: issue.createOperation.operationId,
      issueId: issue.id,
      teamId: x.s.teamA,
      title: "Zebra-title",
    });
    expect(replay.number).toBe(issue.number);
    expect(await x.rowOf("issues", issue.id)).toBeUndefined();
  });

  it("empties the keys an enter operation nests under `move`", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Yak-title", "Yak #yaktag");
    await x.alice.mutation(api.docs.moveDoc, {
      ...x.op(),
      docId,
      toScopeKey: "ws",
    });
    await x.t.run(async (ctx) => {
      const enter = (await ctx.db.query("operations").collect()).find(
        (row) => row.rootId === docId && row.kind === "enter" && row.entityKind === "doc",
      )!;
      await ctx.db.patch(enter._id, {
        patch: { ...enter.patch, move: { title: "Yak-moved", tags: ["yaktag"], note: "kept" } },
      });
    });
    await x.trashDoc(docId);
    x.expire();
    await x.sweep();

    const enter = (await x.all("operations")).find(
      (row) => row.rootId === docId && row.kind === "enter" && row.entityKind === "doc",
    )!;
    expect(enter.patch).toMatchObject({
      title: "",
      slug: "",
      move: { title: "", tags: [], note: "kept" },
    });
    expect(JSON.stringify(await x.all("operations"))).not.toMatch(/Yak|yaktag/i);
  });

  it("empties docRemoval text when the document is purged, keeping the reason", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Yak-removed-spec", "text");
    const issueId = await x.createIssue({ title: "Keeps history", specDocId: docId });
    await x.trashDoc(docId);
    const docRemovalOp = async () =>
      (await x.all("operations")).find(
        (row) =>
          row.rootId === issueId &&
          (row.docRemoval as { reason?: string } | undefined)?.reason === "deleted",
      )!;
    expect((await docRemovalOp()).docRemoval).toMatchObject({
      docId,
      title: "Yak-removed-spec",
      reason: "deleted",
      teamName: "Team A",
    });

    x.expire();
    await x.sweep();

    const after = await docRemovalOp();
    expect(after.docRemoval).toEqual({ title: "", reason: "deleted" });
    expect(JSON.stringify(after)).not.toContain("Yak-removed-spec");
    const activity = await x.olivia.query(api.issues.listIssueActivity, {
      ...x.w,
      issueId,
    });
    const entry = activity.find((row) => row.docRemoval !== undefined)!;
    expect(entry.docRemoval).toEqual({ title: "", reason: "deleted" });
  });

  it("empties docRemoval text when the issue is purged, keeping the reason", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Removed-doc", "text");
    const issueId = await x.createIssue({ title: "Goes away", docIds: [docId] });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId });
    const docRemovalOp = async () =>
      (await x.all("operations")).find(
        (row) =>
          row.rootId === issueId &&
          (row.docRemoval as { reason?: string } | undefined)?.reason === "archived",
      )!;
    expect((await docRemovalOp()).docRemoval).toMatchObject({
      docId,
      title: "Removed-doc",
      reason: "archived",
      teamName: "Team A",
    });

    await x.trash([issueId]);
    x.expire();
    await x.sweep();

    expect(await x.rowOf("issues", issueId)).toBeUndefined();
    const after = await docRemovalOp();
    expect(after.docRemoval).toEqual({ title: "", reason: "archived" });
    expect(JSON.stringify(after)).not.toContain("Removed-doc");
    expect(JSON.stringify(after)).not.toContain("Team A");
    expect(await x.rowOf("docs", docId)).toMatchObject({ title: "Removed-doc" });
  });

  it("empties docRemoval records of a purged document across batches within the budget", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.scopeA, "Many-removed", "text");
    const count = 250;
    for (let start = 0; start < count; start += 50) {
      await x.t.run(async (ctx) => {
        for (let index = start; index < Math.min(count, start + 50); index += 1) {
          const rootId = newLogicalId();
          await ctx.db.insert("operations", {
            workspaceId: x.s.workspaceId,
            operationId: newLogicalId(),
            scopeKey: x.scopeA,
            seq: index + 1,
            kind: "update",
            rootKind: "issue",
            rootId,
            rootRev: 2,
            entityKind: "issue",
            entityId: rootId,
            patch: {},
            docRemoval: {
              docId,
              title: "Many-removed",
              reason: "deleted",
              teamName: "Team A",
            },
            actor: { kind: "member", id: x.s.alice.memberId },
            source: "app",
            createdAt: Date.now(),
          });
        }
      });
    }
    await x.trashDoc(docId);
    x.expire();
    const remaining = async () =>
      (await x.all("operations")).filter(
        (row) => (row.docRemoval as { docId?: string } | undefined)?.docId === docId,
      ).length;

    expect(await x.batch("docs", docId)).toBe("more");
    expect(await remaining()).toBeGreaterThan(0);
    expect(await remaining()).toBeLessThan(count);
    expect(await x.rowOf("docs", docId)).toBeDefined();

    await x.drain();
    expect(await remaining()).toBe(0);
    expect(await x.rowOf("docs", docId)).toBeUndefined();
    const scrubbed = (await x.all("operations")).filter(
      (row) => (row.docRemoval as { reason?: string } | undefined)?.reason === "deleted",
    );
    expect(scrubbed).toHaveLength(count);
    for (const row of scrubbed) expect(row.docRemoval).toEqual({ title: "", reason: "deleted" });
    expect(JSON.stringify(scrubbed)).not.toContain("Many-removed");
  });
});

describe("who is old enough", () => {
  it("keeps 29 days 23 hours and purges 30 days", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await x.trash([id]);
    await x.trashDoc(docId);
    const deletedAt = (await x.rowOf("issues", id))!.deletedAt as number;
    const docDeletedAt = (await x.rowOf("docs", docId))!.deletedAt as number;

    vi.setSystemTime(deletedAt + 30 * DAY - HOUR);
    expect(await x.dryRun()).toMatchObject({ issues: 0, docs: 0 });
    expect(await x.sweep()).toMatchObject({ scheduled: 0 });
    expect(await x.batch("issues", id)).toBe("skipped");
    expect(await x.rowOf("issues", id)).not.toHaveProperty("purgingAt");

    vi.setSystemTime(docDeletedAt + 30 * DAY + 1_000);
    await x.sweep();
    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.rowOf("docs", docId)).toBeUndefined();
  });

  it("never touches an item that is live or only archived", async () => {
    const x = await setup();
    const live = await x.createIssue();
    const archived = await x.createIssue();
    const liveDoc = await x.createDoc();
    const archivedDoc = await x.createDoc();
    await x.alice.mutation(api.issues.archiveIssue, { ...x.op(), issueId: archived });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: archivedDoc });
    expect(await x.rowOf("issues", archived)).not.toHaveProperty("deletedAt");

    vi.setSystemTime(Date.now() + 400 * DAY);
    const matched = await x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_deleted", (q) => q.gt("deletedAt", 0).lt("deletedAt", Date.now()))
        .collect(),
    );
    expect(matched).toEqual([]);
    const unbounded = await x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_deleted", (q) => q.lt("deletedAt", Date.now()))
        .collect(),
    );
    expect(unbounded).toHaveLength(2);

    expect(await x.dryRun()).toMatchObject({ issues: 0, docs: 0, unfinished: 0 });
    expect(await x.sweep()).toMatchObject({ scheduled: 0 });
    for (const [table, id] of [
      ["issues", live],
      ["issues", archived],
      ["docs", liveDoc],
      ["docs", archivedDoc],
    ] as const) {
      expect(await x.batch(table, id)).toBe("skipped");
      expect(await x.rowOf(table, id)).not.toHaveProperty("purgingAt");
    }
  });

  it("is run by a daily cron", () => {
    const job = Object.values(crons.crons).find(
      (entry) => entry.name === "trashRetention:purgeExpiredTrash",
    );
    expect(job?.schedule).toMatchObject({ type: "daily" });
  });
});

describe("restore against a purge", () => {
  it("leaves an item restored after the sweep scheduled it", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await x.trash([id]);
    await x.trashDoc(docId);
    x.expire();
    await x.t.mutation(internal.trashRetention.purgeExpiredTrash, {});
    await x.restore([id]);
    await x.restoreDocOf(docId);
    await x.drain();

    expect(await x.rowOf("issues", id)).not.toHaveProperty("purgingAt");
    expect(await x.rowOf("docs", docId)).not.toHaveProperty("purgingAt");
    expect((await x.all("bodies")).map((row) => row.rootId)).toContain(docId);

    await x.trash([id]);
    expect(await x.batch("issues", id)).toBe("skipped");
  });

  it("refuses a restore once the first batch ran", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await manyComments(x, "issue", id, 450, 10);
    await manyComments(x, "doc", docId, 450, 10);
    await x.trash([id]);
    await x.trashDoc(docId);
    x.expire();
    expect(await x.batch("issues", id)).toBe("more");
    expect(await x.batch("docs", docId)).toBe("more");

    expect(await errorOf(() => x.restore([id]))).toMatchObject({
      code: "CONFLICT",
      reason: "purging",
    });
    expect(await errorOf(() => x.restoreDocOf(docId))).toMatchObject({
      code: "CONFLICT",
      reason: "purging",
    });
    // It is already gone for every reader, and the chain finishes it.
    await x.drain();
    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.rowOf("docs", docId)).toBeUndefined();
  });
});

/** Long enough that the sweep takes an unfinished purge for abandoned. */
const pastStale = () => vi.setSystemTime(Date.now() + 10 * 60_000 + 1_000);

/** `count` comments of `size` characters on one root, straight into the table. */
async function manyComments(
  x: X,
  rootKind: "issue" | "doc",
  rootId: string,
  count: number,
  size: number,
) {
  for (let start = 0; start < count; start += 10) {
    await x.t.run(async (ctx) => {
      for (let i = start; i < Math.min(count, start + 10); i += 1) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind,
          rootId,
          body: "c".repeat(size),
          author: { kind: "system", id: "system" },
          createdAt: Date.now() + i,
        });
      }
    });
  }
}

describe("budget and resume", () => {
  it.each([
    ["rows", 500, 10],
    ["bytes", 30, 500_000],
  ])("spreads the %s of one item over several batches", async (_, count, size) => {
    const x = await setup();
    const id = await x.createIssue();
    await manyComments(x, "issue", id, count, size);
    await x.trash([id]);
    x.expire();
    const left = async () => (await x.all("comments")).length;

    expect(await x.batch("issues", id)).toBe("more");
    const afterOne = await left();
    expect(afterOne).toBeLessThan(count);
    // One batch stays near 200 rows and 4 MiB.
    expect(count - afterOne).toBeLessThanOrEqual(200);
    expect((count - afterOne) * size).toBeLessThanOrEqual(4 * 1024 * 1024 + size);
    // The root is deleted last.
    expect(await x.rowOf("issues", id)).toBeDefined();

    await x.crash();
    await x.drain();
    expect(await left()).toBe(afterOne);
    pastStale();
    expect(await x.sweep()).toMatchObject({ more: true });
    expect(await left()).toBe(0);
    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.exitsOf(id)).toHaveLength(1);
  });

  it("walks a long operation history and many drafts", async () => {
    const x = await setup();
    const id = await x.createIssue({ title: "Zebra-title" });
    for (let i = 0; i < 230; i += 1) {
      await x.alice.mutation(api.issues.updateIssue, {
        ...x.op(),
        issueId: id,
        patch: { title: `Zebra-${i}` },
      });
    }
    const draft = await draftOf(x, "issue", id, { title: "Zebra-draft" }, { discard: true });
    await x.trash([id]);
    x.expire();
    expect(await x.batch("issues", id)).toBe("more");
    await x.drain();

    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.referencing("Zebra")).toEqual([]);
    expect((await x.all("changesetOps")).find((row) => row.changesetId === draft)!.patch).toEqual(
      {},
    );
    expect(await x.exitsOf(id)).toHaveLength(1);
  });
});

describe("Delete now", () => {
  it("leaves every screen at once, then the same job deletes it with no second exit", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await x.trash([id]);
    await x.trashDoc(docId);

    expect(await x.deleteNow([id])).toEqual({ changed: [id], skipped: [] });
    await x.deleteDocNow(docId);
    for (const [table, rootKind, rootId] of [
      ["issues", "issue", id],
      ["docs", "doc", docId],
    ] as const) {
      const row = (await x.rowOf(table, rootId))!;
      expect(row.purgingAt).toEqual(expect.any(Number));
      expect(await x.exitsOf(rootId)).toEqual([
        expect.objectContaining({
          scopeKey: row.scopeKey,
          fromScopeKey: row.scopeKey,
          rootKind,
          rootRev: row.rev,
        }),
      ]);
      expect(await x.alice.query(api.sync.fetchRoot, { ...x.w, rootKind, rootId })).toEqual({
        kind: "gone",
      });
    }
    const bootstrapped = await bootstrap(x, x.alice, x.scopeA);
    expect(bootstrapped.filter((row) => row.id === id || row.id === docId)).toEqual([]);
    expect(await errorOf(() => x.restore([id]))).toMatchObject({ reason: "purging" });
    expect(await errorOf(() => x.restoreDocOf(docId))).toMatchObject({ reason: "purging" });
    expect(await x.dryRun()).toMatchObject({ unfinished: 2 });

    await x.drain();
    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.rowOf("docs", docId)).toBeUndefined();
    expect(await x.exitsOf(id)).toHaveLength(1);
    expect(await x.exitsOf(docId)).toHaveLength(1);
  });

  it("answers a retried call without a second exit, before and after the job", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await x.trash([id]);
    await x.trashDoc(docId);
    const issueOp = newLogicalId();
    const docOp = newLogicalId();
    await x.deleteNow([id], x.olivia, issueOp);
    await x.deleteDocNow(docId, x.olivia, docOp);
    // A second press with a new id changes nothing either.
    expect(await x.deleteNow([id])).toEqual({ changed: [], skipped: [id] });
    await x.deleteDocNow(docId);
    await x.deleteNow([id], x.olivia, issueOp);
    await x.deleteDocNow(docId, x.olivia, docOp);
    await x.drain();
    await x.deleteDocNow(docId, x.olivia, docOp);
    expect(await x.exitsOf(id)).toHaveLength(1);
    expect(await x.exitsOf(docId)).toHaveLength(1);
  });

  it("finishes a Delete now whose job was lost, without waiting 30 days", async () => {
    const x = await setup();
    const id = await x.createIssue();
    await x.trash([id]);
    await x.deleteNow([id]);
    await x.crash();
    await x.sweep();
    expect(await x.rowOf("issues", id)).toBeDefined();
    expect(await x.dryRun()).toMatchObject({ unfinished: 1 });
    pastStale();
    await x.sweep();
    expect(await x.rowOf("issues", id)).toBeUndefined();
    expect(await x.exitsOf(id)).toHaveLength(1);
  });

  it("refuses an agent, a member who is not an admin and an admin without write access", async () => {
    const x = await setup();
    const id = await x.createIssue();
    const docId = await x.createDoc();
    await x.trash([id]);
    await x.trashDoc(docId);
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.olivia.memberId,
    });
    for (const call of [
      () =>
        runAsAgent(x.t, agent.keyHash, (ctx) =>
          purgeIssues(ctx, ctx.access, { operationId: newLogicalId(), issueIds: [id] }),
        ),
      () =>
        runAsAgent(x.t, agent.keyHash, (ctx) =>
          purgeDoc(ctx, ctx.access, { operationId: newLogicalId(), docId }),
        ),
    ]) {
      expect(await errorOf(call)).toMatchObject({ code: "FORBIDDEN", reason: "agent" });
    }
    // Alice deleted them and may write them, but is not an admin; Bob is another such member.
    for (const who of [x.alice, x.bob]) {
      expect(await errorOf(() => x.deleteNow([id], who))).toMatchObject({ code: "FORBIDDEN" });
      expect(await errorOf(() => x.deleteDocNow(docId, who))).toMatchObject({ code: "FORBIDDEN" });
    }
    // Carol is an admin in no team.
    expect(await errorOf(() => x.deleteNow([id], x.carol))).toMatchObject({ code: "FORBIDDEN" });
    expect(await errorOf(() => x.deleteDocNow(docId, x.carol))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(await x.rowOf("issues", id)).not.toHaveProperty("purgingAt");
    expect(await x.rowOf("docs", docId)).not.toHaveProperty("purgingAt");
    expect(await x.exitsOf(id)).toEqual([]);
    expect(await x.exitsOf(docId)).toEqual([]);

    // Olivia is an admin who writes in the team.
    await x.deleteNow([id]);
    await x.deleteDocNow(docId);
  });

  it("lets only the owner delete a private doc for good", async () => {
    const x = await setup();
    const docId = await x.createDoc(x.alice, x.privateScope);
    await x.trashDoc(docId);
    for (const who of [x.bob, x.carol, x.olivia]) {
      expect(await errorOf(() => x.deleteDocNow(docId, who))).toMatchObject({
        code: "NOT_FOUND",
      });
    }
    await x.deleteDocNow(docId, x.alice);
    await x.drain();
    expect(await x.rowOf("docs", docId)).toBeUndefined();
  });

  it("refuses what is live or only archived, and a whole batch with one such item", async () => {
    const x = await setup();
    const trashed = await x.createIssue();
    const live = await x.createIssue();
    const archived = await x.createIssue();
    const liveDoc = await x.createDoc();
    const archivedDoc = await x.createDoc();
    await x.trash([trashed]);
    await x.alice.mutation(api.issues.archiveIssue, { ...x.op(), issueId: archived });
    await x.alice.mutation(api.docs.archiveDoc, { ...x.op(), docId: archivedDoc });

    for (const id of [live, archived]) {
      expect(await errorOf(() => x.deleteNow([trashed, id]))).toMatchObject({
        code: "CONFLICT",
        reason: "not_deleted",
      });
    }
    for (const id of [liveDoc, archivedDoc]) {
      expect(await errorOf(() => x.deleteDocNow(id))).toMatchObject({
        code: "CONFLICT",
        reason: "not_deleted",
      });
    }
    expect(await x.rowOf("issues", trashed)).not.toHaveProperty("purgingAt");
    expect(await errorOf(() => x.deleteNow([]))).toMatchObject({ code: "VALIDATION" });
    expect(await errorOf(() => x.deleteNow([trashed, trashed]))).toMatchObject({
      code: "VALIDATION",
    });
    expect(
      await errorOf(() => x.deleteNow(Array.from({ length: 51 }, () => newLogicalId()))),
    ).toMatchObject({ code: "VALIDATION" });
  });
});

/** The rows a fresh replica gets for one scope. */
async function bootstrap(x: X, who: X["alice"], scopeKey: string) {
  const rows: (Json & { table: string })[] = [];
  let page: { tableIndex: number; cursor: string | null } | undefined;
  do {
    const result = await who.query(api.sync.bootstrapScope, { ...x.w, scopeKey, page });
    rows.push(...result.rows.map((entry) => ({ ...entry.row, table: entry.table })));
    page = result.next ?? undefined;
  } while (page !== undefined);
  return rows;
}

/** The key `applyPage` reads a row by. */
const rowMapKey = (table: string, id: string) => `${table}\u0000${id}`;

/** A replica: the rows and cursors a client holds, kept up to date the way the engine does it. */
async function replicaOf(x: X, who: X["alice"]) {
  const rows = new Map<string, LocalRow>();
  const cursors: Record<string, number> = {};
  const { heads, accessVersion } = await who.query(api.sync.syncHeads, x.w);
  for (const scopeKey of Object.keys(heads)) {
    for (const { table, ...data } of await bootstrap(x, who, scopeKey)) {
      const row = { table, id: data.id, scopeKey: data.scopeKey, rev: data.rev ?? 0, data };
      rows.set(rowMapKey(table, row.id), row);
    }
    cursors[scopeKey] = heads[scopeKey]!;
  }
  const pull = async () => {
    for (;;) {
      const reply = await who.query(api.sync.syncPull, {
        ...x.w,
        clientAccessVersion: accessVersion,
        cursors,
      });
      if (reply.kind !== "ok") throw new Error(`pull answered ${reply.kind}`);
      const scopes = reply.scopes as { scopeKey: string; ops: FeedOp[]; hasMore: boolean }[];
      const wanted = new Map(
        pageRowKeys(scopes, new Set()).map((key) => [
          rowMapKey(key.table, key.id),
          rows.get(rowMapKey(key.table, key.id)) ?? null,
        ]),
      );
      const { batch } = applyPage(scopes, new Set(), wanted);
      for (const row of batch.upserts) rows.set(rowMapKey(row.table, row.id), row);
      for (const { table, id } of batch.deletes) rows.delete(rowMapKey(table, id));
      for (const { scopeKey, seq } of batch.cursors ?? []) cursors[scopeKey] = seq;
      if (!scopes.some((scope) => scope.hasMore)) return;
    }
  };
  const view = () =>
    Object.fromEntries(
      [...rows].map(([key, row]) => [key, { scopeKey: row.scopeKey, data: row.data }]),
    );
  return { rows, pull, view };
}

describe("replicas converge", () => {
  it.each(["cron", "delete now"] as const)(
    "leaves an old replica and a fresh one identical after a purge by %s",
    async (path) => {
      const x = await setup();
      const issue = await populatedIssue(x);
      const doc = await populatedDoc(x);
      // Bob holds the grant (team B), the lease (team A) and a notification (his own scope). The
      // replica is made before the delete, so it has seen neither the delete nor the purge.
      const replica = await replicaOf(x, x.bob);
      const held = [...replica.rows.values()];
      const gone = held.filter(
        (row) =>
          row.id === issue.id ||
          row.id === doc.id ||
          ["docGrants", "issueLeases", "notifications"].includes(row.table),
      );
      expect(gone.map((row) => row.table).sort()).toEqual(
        expect.arrayContaining(["docGrants", "docs", "issueLeases", "issues", "notifications"]),
      );

      await x.trash([issue.id]);
      await x.trashDoc(doc.id);
      await linkSpec(x, doc.follower, doc.id);
      if (path === "cron") {
        x.expire();
        await x.sweep();
      } else {
        await x.deleteNow([issue.id]);
        await x.deleteDocNow(doc.id);
        await x.drain();
      }
      await replica.pull();

      for (const row of gone) expect(replica.rows.has(rowMapKey(row.table, row.id))).toBe(false);
      expect(replica.view()).toEqual((await replicaOf(x, x.bob)).view());
    },
  );
});

describe("bytes and quota", () => {
  it("releases every file of the item and leaves the others counted", async () => {
    const x = await setup();
    const deletedKeys = fakeR2();
    const kept = await x.createIssue();
    await attach(x, "issue", kept, "convex");
    const usage = async () => {
      const [row] = await x.all("workspaceStorage");
      return { bytes: row!.bytes as number, files: row!.files as number };
    };
    const before = await usage();

    const id = await x.createIssue();
    const file = await attach(x, "issue", id, "convex");
    const r2 = await attach(x, "issue", id, "r2");
    expect((await usage()).files).toBe(before.files + 2);
    await x.trash([id]);
    x.expire();
    await x.sweep();

    expect(await usage()).toEqual(before);
    expect(await x.t.run((ctx) => ctx.db.system.get(file.storageId))).toBeNull();
    expect(deletedKeys).toEqual([`files/${r2.attachmentId}`]);
    expect((await x.all("attachments")).map((row) => row.rootId)).toEqual([kept]);
  });
});

describe("the dry run", () => {
  it("counts what a sweep would purge and writes nothing", async () => {
    const x = await setup();
    const old = [await x.createIssue(), await x.createIssue()];
    const oldDoc = await x.createDoc();
    await attach(x, "issue", old[0]!, "convex");
    await x.trash(old);
    await x.trashDoc(oldDoc);
    x.expire();

    const young = await x.createIssue();
    const unfinished = await x.createIssue();
    const archived = await x.createIssue();
    await x.trash([young, unfinished]);
    await x.alice.mutation(api.issues.archiveIssue, { ...x.op(), issueId: archived });
    await x.deleteNow([unfinished]);
    await x.crash();

    const snapshot = async () => {
      const out: Record<string, Json[]> = {};
      for (const table of Object.keys(schema.tables)) out[table] = await x.all(table);
      return out;
    };
    const before = await snapshot();
    const jobs = () => x.t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const jobsBefore = (await jobs()).length;

    expect(await x.dryRun()).toEqual({
      issues: 2,
      docs: 1,
      unfinished: 1,
      attachments: { rows: 1, bytes: 12 },
      cutoff: Date.now() - 30 * DAY,
    });
    expect(await snapshot()).toEqual(before);
    expect((await jobs()).length).toBe(jobsBefore);
  });

  it("counts past one page", async () => {
    const x = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 23; i += 1) ids.push(await x.createIssue());
    await x.trash(ids);
    x.expire();
    expect(await x.dryRun()).toMatchObject({ issues: 23, docs: 0 });
    await x.sweep();
    expect(await x.all("issues")).toEqual([]);
  });
});
