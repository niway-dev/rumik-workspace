import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { convexTest } from "convex-test";
import { getDocumentSize, type Value } from "convex/values";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { appendOperationWith } from "../convex/lib/guard";
import { appendAgentDraftOp } from "../convex/model/agentIssues";
import {
  MAX_CHANGESET_BODY_DOCS,
  MAX_CHANGESET_OP_BYTES,
  MAX_CHANGESET_TOTAL_BYTES,
} from "../convex/model/changesets";
import { MAX_DOC_REVISIONS } from "../convex/model/docBodies";
import {
  CHANGESET_OPS_BOOTSTRAP_PAGE_SIZE,
  MAX_PULL_BYTES,
  nextBootstrapPage,
} from "../convex/sync";
import schema from "../convex/schema";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { modules, seedWorkspace, type TestConvex } from "./helpers";
import { countReads } from "./reads";

/** A seeded workspace; `limits` enforces Convex's real per-transaction and document limits. */
async function setup({ limits = false } = {}) {
  const t = convexTest({ schema, modules, transactionLimits: limits }) as unknown as TestConvex;
  prosemirrorSyncTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const userScope = scopeKey.user(s.alice.memberId);
  const teamScope = scopeKey.team(s.teamA);

  const newChangeset = async () => {
    const changesetId = newLogicalId();
    await alice.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "A draft",
    });
    return changesetId;
  };
  const append = (changesetId: string, op: unknown, operationId = newLogicalId()) =>
    alice.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId,
      changesetId,
      op: op as never,
    });
  const heads = () => alice.query(api.sync.syncHeads, w);
  const pull = (clientAccessVersion: number, cursors: Record<string, number>) =>
    alice.query(api.sync.syncPull, { ...w, clientAccessVersion, cursors });
  const bootstrap = (scope: string, page?: { tableIndex: number; cursor: string | null }) =>
    alice.query(api.sync.bootstrapScope, { ...w, scopeKey: scope, page });

  /** `count` feed operations of about `bytes` each in `scope`, through the real writer. */
  const seedOps = (scope: string, count: number, bytes: number) =>
    t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await appendOperationWith(
          ctx.db,
          s.workspaceId,
          { kind: "member", id: s.alice.memberId },
          {
            kind: "update",
            scopeKey: scope as `team:${string}`,
            rootKind: "issue",
            rootId: newLogicalId(),
            rootRev: 2,
            entityKind: "issue",
            entityId: newLogicalId(),
            patch: { title: "x".repeat(bytes) },
          },
        );
      }
    });

  /** `changesetOps` rows written around the caps, as a changeset from before them could hold. */
  const seedChangesetOps = (changesetId: string, count: number, bytes: number, from = 1) =>
    t.run(async (ctx) => {
      for (let seq = from; seq < from + count; seq++) {
        const targetId = newLogicalId();
        await ctx.db.insert("changesetOps", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: userScope,
          changesetId,
          seq,
          opType: "create",
          targetKind: "doc",
          targetId,
          targetScopeKey: teamScope,
          patch: { docId: targetId, title: "Big", contentJson: docJson(bytes) },
          createdAt: Date.now(),
          createdBy: { kind: "member", id: s.alice.memberId },
        });
      }
    });

  const rows = () => t.run((ctx) => ctx.db.query("changesetOps").collect());

  const publish = (changesetId: string, operationId = newLogicalId()) =>
    alice.mutation(api.changesets.publishChangeset, { ...w, operationId, changesetId });
  const getChangeset = (changesetId: string) =>
    alice.query(api.changesets.getChangeset, { ...w, changesetId });
  const discard = (changesetId: string) =>
    alice.mutation(api.changesets.discardChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
    });
  const body = (docId: string) =>
    alice.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });

  /** A team doc whose stored body is about `bytes` long, at body rev 1. */
  const createDoc = async (bytes: number) => {
    const docId = newLogicalId();
    await alice.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey: teamScope,
      title: "Spec",
    });
    await alice.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: JSON.parse(docJson(bytes)),
    });
    return docId;
  };

  /** A full revision history whose oldest entry, the next one pruned, holds `bytes`. */
  const seedHistory = (docId: string, bytes: number) =>
    t.run(async (ctx) => {
      for (let rev = 1; rev < MAX_DOC_REVISIONS; rev++) {
        const revisionId = newLogicalId();
        await ctx.db.insert("docRevisions", {
          id: revisionId,
          workspaceId: s.workspaceId,
          rootKind: "doc",
          rootId: docId,
          epoch: 0,
          rev: rev - MAX_DOC_REVISIONS,
          bodyRev: rev - MAX_DOC_REVISIONS,
          contentHash: "seeded",
          author: { kind: "member", id: s.alice.memberId },
          source: "save",
          createdAt: rev,
        });
        if (rev === 1) {
          await ctx.db.insert("docRevisionBodies", {
            id: newLogicalId(),
            workspaceId: s.workspaceId,
            rootKind: "doc",
            rootId: docId,
            revisionId,
            contentJson: docJson(bytes),
          });
        }
      }
    });

  return {
    t,
    s,
    w,
    userScope,
    teamScope,
    newChangeset,
    append,
    heads,
    pull,
    bootstrap,
    seedOps,
    seedChangesetOps,
    rows,
    publish,
    getChangeset,
    discard,
    body,
    createDoc,
    seedHistory,
  };
}

/** A valid ProseMirror document as JSON text, about `bytes` long. */
function docJson(bytes: number): string {
  return JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "x".repeat(bytes) }] }],
  });
}

/** A doc update that only carries a new body, over body rev `baseRev`. */
const rewrite = (
  targetId: string,
  targetScopeKey: string,
  contentJson = docJson(10),
  baseRev = 1,
) => ({
  opType: "update",
  targetKind: "doc",
  targetId,
  targetScopeKey,
  baseRev,
  patch: { contentJson },
});

/** A doc update carrying a body and the body it was edited from, `bytes` each. */
const docUpdate = (targetScopeKey: string, bytes: number, targetId = newLogicalId()) => ({
  opType: "update",
  targetKind: "doc",
  targetId,
  targetScopeKey,
  baseRev: 1,
  patch: { contentJson: docJson(bytes), baseContentJson: docJson(bytes) },
});

/** How many ~500 KB documents one publish can rewrite. */
const GIANT_DOCS = 3;
const tooLarge = { data: { code: "VALIDATION", field: "changesetId" } };

const sizeOf = (value: unknown) => getDocumentSize(value as Record<string, Value>);
const invalidOp = { data: { code: "VALIDATION", field: "op" } };
const evidence = (label: string, value: unknown) =>
  console.log(`[evidence] ${label}: ${JSON.stringify(value)}`);

describe("changeset payload bounds", () => {
  it("rejects one op over the envelope cap and writes nothing", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();

    await expect(h.append(changesetId, docUpdate(h.teamScope, 500_000))).rejects.toMatchObject(
      invalidOp,
    );
    expect(await h.rows()).toEqual([]);

    // Content plus base of 940 KB: the largest update a 1 MiB document still carries.
    await h.append(changesetId, docUpdate(h.teamScope, 470_000));
    const operations = await h.t.run((ctx) => ctx.db.query("operations").collect());
    const stored = operations.find((op) => op.entityKind === "changesetOp")!;
    expect(sizeOf(stored.patch)).toBeLessThanOrEqual(MAX_CHANGESET_OP_BYTES);
    expect(sizeOf(stored)).toBeLessThan(1 << 20);
  });

  it("publish refuses a stored op over the envelope cap", async () => {
    const h = await setup({ limits: true });
    const docId = await h.createDoc(10);
    const changesetId = await h.newChangeset();
    await h.t.run(async (ctx) => {
      await ctx.db.insert("changesetOps", {
        ...docUpdate(h.teamScope, 480_000, docId),
        opType: "update",
        targetKind: "doc",
        id: newLogicalId(),
        workspaceId: h.s.workspaceId,
        scopeKey: h.userScope,
        changesetId,
        seq: 1,
        createdAt: Date.now(),
        createdBy: { kind: "member", id: h.s.alice.memberId },
      });
    });

    await expect(h.publish(changesetId)).rejects.toMatchObject(tooLarge);
  });

  it("publishes every changeset an append accepted at the exact total cap", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const create = (length: number) => {
      const targetId = newLogicalId();
      return {
        opType: "create",
        targetKind: "doc",
        targetId,
        targetScopeKey: h.teamScope,
        patch: { docId: targetId, title: "New", contentJson: docJson(length) },
      };
    };
    for (let i = 0; i < 6; i++) await h.append(changesetId, create(499_000));

    // An append sizes its row before insert: the estimate already counts `_id` and `_creationTime`.
    const stored = await h.rows();
    const { _id, _creationTime, ...unsaved } = stored[0]!;
    expect(sizeOf(unsaved)).toBe(sizeOf({ ...unsaved, _id: "0".repeat(32), _creationTime }));

    const room = MAX_CHANGESET_TOTAL_BYTES - stored.reduce((sum, row) => sum + sizeOf(row), 0);
    const length = 499_000 + room - sizeOf(unsaved);
    await expect(h.append(changesetId, create(length + 1))).rejects.toMatchObject(invalidOp);
    await h.append(changesetId, create(length));

    await h.publish(changesetId);
  });

  it("caps the sum of a changeset's ops and still replays an appended one", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const docId = newLogicalId();
    const edit = (bytes: number) => docUpdate(h.teamScope, bytes, docId);
    for (let i = 0; i < 3; i++) await h.append(changesetId, edit(350_000));
    const operationId = newLogicalId();
    const fourth = edit(350_000);
    expect(await h.append(changesetId, fourth, operationId)).toEqual({ seq: 4 });

    await expect(h.append(changesetId, edit(350_000))).rejects.toMatchObject(invalidOp);
    expect(await h.append(changesetId, fourth, operationId)).toEqual({ seq: 4 });
    // The cap counts bytes, not ops: a small one still fits.
    expect(await h.append(changesetId, edit(10))).toEqual({ seq: 5 });
    const total = (await h.rows()).reduce((sum, row) => sum + sizeOf(row), 0);
    evidence("changeset total bytes", total);
    expect(total).toBeLessThanOrEqual(MAX_CHANGESET_TOTAL_BYTES);
  });

  it("refuses an already oversized changeset without reading all of it", async () => {
    const h = await setup();
    const changesetId = await h.newChangeset();
    await h.seedChangesetOps(changesetId, 30, 700_000);

    let rejected: unknown;
    const { reads } = await countReads(() =>
      h.append(changesetId, docUpdate(h.teamScope, 10)).catch((error: unknown) => {
        rejected = error;
      }),
    );
    evidence("append on a 30 x 700 KB changeset, reads", reads);
    expect(rejected).toMatchObject(invalidOp);
    expect(reads.bytes).toBeLessThan(MAX_CHANGESET_TOTAL_BYTES + (1 << 20));
  });

  it("an agent's append reads only the changeset's create operation to check ownership", async () => {
    const h = await setup();
    const agent = await seedAgent(h.t, {
      workspaceId: h.s.workspaceId,
      memberId: h.s.alice.memberId,
      teamIds: [h.s.teamA],
    });
    const changesetId = newLogicalId();
    const draft = () => ({
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "doc",
        targetId: newLogicalId(),
        targetScopeKey: h.teamScope,
        patch: {} as Record<string, unknown>,
      },
    });
    const appendBig = () => {
      const input = draft();
      input.op.patch = { docId: input.op.targetId, title: "Big", contentJson: docJson(500_000) };
      return runAsAgent(h.t, agent.keyHash, (ctx) => appendAgentDraftOp(ctx, ctx.access, input));
    };
    for (let i = 0; i < 4; i++) await appendBig();

    const input = draft();
    input.op.patch = { docId: input.op.targetId, title: "Small" };
    const { result, reads } = await countReads(() =>
      runAsAgent(h.t, agent.keyHash, (ctx) => appendAgentDraftOp(ctx, ctx.access, input)),
    );
    evidence("agent append after 4 x 500 KB ops, reads", reads);
    expect(result).toEqual({ changesetId, opCount: 5 });
    // The changeset's 2 MB of rows are read once (the append's own checks), not a second time
    // through their feed operations.
    expect(reads.bytes).toBeLessThan(2_500_000);
  });
});

describe("publish reads of the bodies a changeset rewrites", () => {
  it("caps the rewritten documents, so tiny edits of large ones still publish", async () => {
    const h = await setup({ limits: true });
    const docs: string[] = [];
    for (let i = 0; i < 34; i++) docs.push(await h.createDoc(500_000));
    const changesetId = await h.newChangeset();

    const rejected: unknown[] = [];
    for (const docId of docs) {
      await h.append(changesetId, rewrite(docId, h.teamScope)).catch((error: unknown) => {
        rejected.push(error);
      });
    }
    const { reads } = await countReads(() => h.publish(changesetId));

    evidence("publish after 34 tiny edits of 500 KB docs", {
      accepted: docs.length - rejected.length,
      reads,
    });
    expect(docs.length - rejected.length).toBe(GIANT_DOCS);
    expect(rejected[0]).toMatchObject(invalidOp);
  });

  it("publishes rewrites of ten small documents", async () => {
    const h = await setup({ limits: true });
    const docs: string[] = [];
    for (let i = 0; i < 10; i++) docs.push(await h.createDoc(2_000));
    const changesetId = await h.newChangeset();
    for (const docId of docs) {
      await h.append(changesetId, rewrite(docId, h.teamScope, docJson(2_100)));
    }

    await h.publish(changesetId);

    for (const docId of docs) {
      expect(await h.body(docId)).toMatchObject({ rev: 2, content: JSON.parse(docJson(2_100)) });
    }
  });

  it("stops at the document ceiling, which publishes with full histories", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const append = async () => {
      const docId = await h.createDoc(10);
      await h.seedHistory(docId, 10);
      await h.append(changesetId, rewrite(docId, h.teamScope, docJson(30)));
    };
    for (let i = 0; i < MAX_CHANGESET_BODY_DOCS; i++) await append();

    await expect(append()).rejects.toMatchObject(invalidOp);
    await h.publish(changesetId);
  }, 30_000);

  it("charges the large revision a small document's save would prune", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const rejected: unknown[] = [];
    for (let i = 0; i <= GIANT_DOCS; i++) {
      const docId = await h.createDoc(10);
      await h.seedHistory(docId, 500_000);
      await h.append(changesetId, rewrite(docId, h.teamScope)).catch((error: unknown) => {
        rejected.push(error);
      });
    }

    expect(rejected).toMatchObject([invalidOp]);
    await h.publish(changesetId);
  });

  it("measures again at publish, for documents that grew after their op", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const docs: string[] = [];
    for (let i = 0; i <= GIANT_DOCS; i++) {
      docs.push(await h.createDoc(10));
      await h.append(changesetId, rewrite(docs[i]!, h.teamScope));
    }
    for (const docId of docs) {
      await h.t.withIdentity(h.s.alice.identity).mutation(api.bodies.saveBody, {
        ...h.w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 1,
        content: JSON.parse(docJson(500_000)),
      });
    }

    await expect(h.publish(changesetId)).rejects.toMatchObject(tooLarge);
  });

  it("refuses a live document's earlier rewrite from another base than the last one", async () => {
    const h = await setup({ limits: true });
    const docId = await h.createDoc(10);
    await h.t.withIdentity(h.s.alice.identity).mutation(api.docsCollab.enterOt, { ...h.w, docId });
    const changesetId = await h.newChangeset();
    await h.append(changesetId, {
      ...rewrite(docId, h.teamScope, docJson(20), 7),
      patch: { contentJson: docJson(20), title: "Renamed" },
    });
    await h.append(changesetId, rewrite(docId, h.teamScope, docJson(30)));

    await expect(h.publish(changesetId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "stale", opSeq: 1 },
    });
    const doc = await h.t.run((ctx) => ctx.db.query("docs").first());
    expect(doc?.title).toBe("Spec");
  });

  it("counts a document once however often it is edited, and writes its last body", async () => {
    const h = await setup({ limits: true });
    const docId = await h.createDoc(500_000);
    const changesetId = await h.newChangeset();
    for (let i = 0; i < 20; i++) {
      await h.append(changesetId, rewrite(docId, h.teamScope, docJson(10 + i)));
    }

    const { reads } = await countReads(() => h.publish(changesetId));

    evidence("publish of 20 edits of one 500 KB doc", reads);
    expect(await h.body(docId)).toMatchObject({ rev: 2, content: JSON.parse(docJson(29)) });
  });

  it("still refuses a stale base on an edit a later one replaces", async () => {
    const h = await setup();
    const docId = await h.createDoc(10);
    const changesetId = await h.newChangeset();
    await h.append(changesetId, rewrite(docId, h.teamScope, docJson(20), 7));
    await h.append(changesetId, rewrite(docId, h.teamScope, docJson(30)));

    await expect(h.publish(changesetId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "stale", opSeq: 1 },
    });
  });

  it.each([
    ["saved", false, false],
    ["live", true, false],
    ["live, merged from an older base,", true, true],
  ])("publishes the heaviest changeset the caps allow over %s docs", async (_, live, older) => {
    const h = await setup({ limits: true });
    const docs: string[] = [];
    for (let i = 0; i < GIANT_DOCS; i++) {
      const docId = await h.createDoc(500_000);
      if (older)
        await h.t.withIdentity(h.s.alice.identity).mutation(api.bodies.saveBody, {
          ...h.w,
          operationId: newLogicalId(),
          rootKind: "doc",
          rootId: docId,
          baseRev: 1,
          content: {
            type: "doc",
            content: [
              ...JSON.parse(docJson(500_000)).content,
              { type: "paragraph", content: [{ type: "text", text: "added since" }] },
            ],
          },
        });
      if (live)
        await h.t.withIdentity(h.s.alice.identity).mutation(api.docsCollab.enterOt, {
          ...h.w,
          docId,
        });
      await h.seedHistory(docId, 500_000);
      docs.push(docId);
    }
    const changesetId = await h.newChangeset();
    for (const docId of docs) {
      await h.append(changesetId, rewrite(docId, h.teamScope, docJson(520_000)));
    }
    // A new document rewrites nothing: it fills the rest of the read budget.
    const targetId = newLogicalId();
    await h.append(changesetId, {
      opType: "create",
      targetKind: "doc",
      targetId,
      targetScopeKey: h.teamScope,
      patch: { docId: targetId, title: "New", contentJson: docJson(400_000) },
    });

    const { reads } = await countReads(() => h.publish(changesetId));

    evidence(`publish of the heaviest changeset over ${live ? "live" : "saved"} docs`, reads);
    for (const docId of docs) expect(await h.body(docId)).toBeTruthy();
  });
});

describe("a changeset from before the caps", () => {
  async function oversized() {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    for (let i = 0; i < 6; i++) await h.seedChangesetOps(changesetId, 5, 700_000, i * 5 + 1);
    return { h, changesetId };
  }

  it("is refused by publish and getChangeset before the read limit, and can be discarded", async () => {
    const { h, changesetId } = await oversized();

    await expect(h.publish(changesetId)).rejects.toMatchObject(tooLarge);
    await expect(h.getChangeset(changesetId)).rejects.toMatchObject(tooLarge);

    await h.discard(changesetId);
    await expect(h.publish(changesetId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "discarded" },
    });
  });

  it("still replays the publish that published it", async () => {
    const h = await setup({ limits: true });
    const docId = await h.createDoc(10);
    const changesetId = await h.newChangeset();
    await h.append(changesetId, rewrite(docId, h.teamScope));
    const operationId = newLogicalId();
    const first = await h.publish(changesetId, operationId);
    await h.seedChangesetOps(changesetId, 5, 700_000, 2);

    expect((await h.publish(changesetId, operationId)).published.slice(0, 1)).toEqual(
      first.published,
    );
    await expect(h.publish(changesetId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "published" },
    });
  });

  it("stays readable above the append cap", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    await h.seedChangesetOps(changesetId, 6, 700_000);
    expect((await h.getChangeset(changesetId))?.ops).toHaveLength(6);
  });

  it("is refused by publish when it rewrites more body bytes than one publish reads", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    const docs: string[] = [];
    for (let i = 0; i <= GIANT_DOCS; i++) docs.push(await h.createDoc(500_000));
    await h.t.run(async (ctx) => {
      for (const [i, docId] of docs.entries()) {
        await ctx.db.insert("changesetOps", {
          id: newLogicalId(),
          workspaceId: h.s.workspaceId,
          scopeKey: h.userScope,
          changesetId,
          seq: i + 1,
          ...rewrite(docId, h.teamScope),
          opType: "update",
          targetKind: "doc",
          createdAt: Date.now(),
          createdBy: { kind: "member", id: h.s.alice.memberId },
        });
      }
    });

    await expect(h.publish(changesetId)).rejects.toMatchObject(tooLarge);
  });
});

describe("bootstrapScope on changesetOps", () => {
  it("pages changeset ops by 8 and drains to next: null", async () => {
    const h = await setup();
    const changesetId = await h.newChangeset();
    await h.seedChangesetOps(changesetId, 20, 600_000);

    const sizes: number[] = [];
    const ids = new Set<string>();
    let page: { tableIndex: number; cursor: string | null } | null = {
      tableIndex: 1,
      cursor: null,
    };
    let firstPage: unknown;
    while (page !== null && page.tableIndex === 1) {
      const current: { tableIndex: number; cursor: string | null } = page;
      const { result, reads } = await countReads(() => h.bootstrap(h.userScope, current));
      firstPage ??= {
        rows: result.rows.length,
        readDocs: reads.docs,
        readBytes: reads.bytes,
      };
      sizes.push(result.rows.length);
      for (const { row } of result.rows) ids.add(row.id as string);
      page = result.next;
    }
    evidence("first changesetOps bootstrap page", firstPage);
    expect(sizes).toEqual([CHANGESET_OPS_BOOTSTRAP_PAGE_SIZE, 8, 4]);
    expect(ids.size).toBe(20);
    while (page !== null) page = (await h.bootstrap(h.userScope, page)).next;
  });

  it("drains under the real transaction limits", async () => {
    const h = await setup({ limits: true });
    const changesetId = await h.newChangeset();
    for (let i = 0; i < 6; i++) await h.seedChangesetOps(changesetId, 5, 600_000);
    let page: { tableIndex: number; cursor: string | null } | undefined;
    let count = 0;
    do {
      const result = await h.bootstrap(h.userScope, page);
      count += result.rows.filter((row) => row.table === "changesetOps").length;
      page = result.next ?? undefined;
    } while (page !== undefined);
    expect(count).toBe(30);
  });

  it("continues after the rows a SplitRequired page returned, staying on its table", () => {
    const at = { tableIndex: 1, cursor: "a" };
    const done = { isDone: true, continueCursor: "c", pageStatus: null };
    expect(nextBootstrapPage(done, at, 3)).toEqual({ tableIndex: 2, cursor: null });
    expect(nextBootstrapPage(done, { tableIndex: 2, cursor: "a" }, 3)).toBeNull();
    expect(nextBootstrapPage({ ...done, isDone: false }, at, 3)).toEqual({
      tableIndex: 1,
      cursor: "c",
    });
    expect(nextBootstrapPage({ ...done, pageStatus: "SplitRequired" }, at, 3)).toEqual({
      tableIndex: 1,
      cursor: "c",
    });
    // `splitCursor` is the midpoint of the returned rows: restarting there would send half twice.
    const split = { isDone: false, pageStatus: "SplitRequired" as const, splitCursor: "b" };
    expect(nextBootstrapPage({ ...done, ...split }, at, 3)).toEqual({
      tableIndex: 1,
      cursor: "c",
    });
  });
});

describe("syncPull byte budget", () => {
  /** Pulls until no scope reports more; returns the seqs received per scope and each result. */
  async function drain(h: Awaited<ReturnType<typeof setup>>, cursors: Record<string, number>) {
    const { accessVersion } = await h.heads();
    const seen: Record<string, number[]> = {};
    const results = [];
    for (let call = 0; call < 100; call++) {
      const { result, reads } = await countReads(() => h.pull(accessVersion, cursors));
      if (result.kind !== "ok") throw new Error("unreachable");
      results.push({ result, reads });
      for (const scope of result.scopes) {
        for (const op of scope.ops) {
          (seen[scope.scopeKey] ??= []).push(op.seq);
          cursors[scope.scopeKey] = op.seq;
        }
      }
      if (!result.scopes.some((scope) => scope.hasMore)) return { seen, results, cursors };
    }
    throw new Error("the pull never drained");
  }

  it("splits large ops across pulls, flags the scopes it did not read and drains", async () => {
    const h = await setup();
    const start = await h.heads();
    await h.seedOps("ws", 30, 600_000);
    await h.seedOps(h.teamScope, 3, 100);

    const { seen, results, cursors } = await drain(h, { ...start.heads });
    const first = results[0]!;
    const returned = first.result.scopes.flatMap((scope) => scope.ops);
    evidence("first pull over 30 x 600 KB ops", {
      ops: returned.length,
      returnedBytes: returned.reduce((sum, op) => sum + sizeOf(op), 0),
      readDocs: first.reads.docs,
      readBytes: first.reads.bytes,
      pulls: results.length,
    });

    const scope = (key: string) => first.result.scopes.find((entry) => entry.scopeKey === key)!;
    expect(first.result.scopes.map((entry) => entry.scopeKey)).toEqual([
      "ws",
      h.userScope,
      h.teamScope,
    ]);
    expect(scope("ws").ops.length).toBeGreaterThan(0);
    expect(scope("ws").hasMore).toBe(true);
    // Not read once the budget is spent: the flag comes from the scope's sequence.
    expect(scope(h.userScope)).toMatchObject({ ops: [], hasMore: false });
    expect(scope(h.teamScope)).toMatchObject({ ops: [], hasMore: true });

    for (const { reads } of results) expect(reads.bytes).toBeLessThan(MAX_PULL_BYTES + (1 << 20));
    const final = await h.heads();
    expect(cursors).toEqual(final.heads);
    const range = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => from + i + 1);
    expect(seen.ws).toEqual(range(start.heads.ws!, final.heads.ws!));
    expect(seen[h.teamScope]).toEqual(range(start.heads[h.teamScope]!, final.heads[h.teamScope]!));
  });

  it("answers under the real read limit where 40 large ops exceed it", async () => {
    const h = await setup({ limits: true });
    const start = await h.heads();
    for (let i = 0; i < 8; i++) await h.seedOps(h.userScope, 5, 600_000);
    const { seen } = await drain(h, { ...start.heads });
    expect(seen[h.userScope]).toHaveLength(40);
  });

  it("keeps the 200 op page for small ops", async () => {
    const h = await setup();
    const start = await h.heads();
    await h.seedOps("ws", 200, 10);
    await h.seedOps(h.teamScope, 201, 10);
    const result = await h.pull(start.accessVersion, { ...start.heads });
    if (result.kind !== "ok") throw new Error("unreachable");
    expect(result.scopes.map((scope) => [scope.ops.length, scope.hasMore])).toEqual([
      [200, false],
      [0, false],
      [200, true],
    ]);
  });
});
