import { newLogicalId } from "@rumik/domain/scope";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { buildGuardedCtx } from "../convex/lib/guard";
import schema from "../convex/schema";
import { drain } from "./deletionWorld";
import { modules, seedWorkspace } from "./helpers";

// docs/features/docs-bank.md, "Undo publish".

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** With this text, 35 revisions pass the 16 MiB one transaction may read. */
const LARGE = 500_000;

const body = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const draftText = (rev: number) => `secret-${rev}-`;

async function setup({ revisions, size = 0 }: { revisions: number; size?: number }) {
  const t = convexTest({ schema, modules, transactionLimits: true });
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  type Who = typeof alice;
  const w = { workspaceId: s.workspaceId };
  const op = () => ({ ...w, operationId: newLogicalId() });
  const docId = newLogicalId();
  await alice.mutation(api.docs.createDoc, {
    ...op(),
    docId,
    scopeKey: `user:${s.alice.memberId}`,
    title: "Big",
  });
  const save = (baseRev: number, text: string) =>
    alice.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content: body(text),
    });
  for (let rev = 0; rev < revisions; rev += 1) {
    await save(rev, draftText(rev + 1) + "x".repeat(size));
  }

  const publish = () =>
    alice.mutation(api.docs.publishDoc, { ...op(), docId, toScopeKey: `team:${s.teamA}` });
  const undo = () => alice.mutation(api.docs.undoPublish, { ...op(), docId });
  const listed = async (who: Who) =>
    (await who.query(api.docs.listDocRevisions, { ...w, docId })).page;
  const history = async (who: Who) => {
    const rows = [];
    let cursor: string | null = null;
    for (;;) {
      const result: {
        page: { id: string; bodyRev: number }[];
        isDone: boolean;
        continueCursor: string;
      } = await who.query(api.docs.listDocRevisions, { ...w, docId, cursor });
      rows.push(...result.page);
      if (result.isDone) return rows;
      cursor = result.continueCursor;
    }
  };
  const textOf = async (who: Who, revisionId: string) => {
    const { content } = await who.query(api.docs.getDocRevision, { ...w, docId, revisionId });
    return (content as ReturnType<typeof body>).content[0]!.content[0]!.text;
  };
  /** One row per transaction: the payloads together are over what one may read. */
  const payloadCount = async () => {
    let count = 0;
    let cursor: string | null = null;
    for (;;) {
      const result: { isDone: boolean; continueCursor: string; page: unknown[] } = await t.run(
        (ctx) => ctx.db.query("docRevisionBodies").paginate({ numItems: 1, cursor }),
      );
      count += result.page.length;
      if (result.isDone) return count;
      cursor = result.continueCursor;
    }
  };
  const exportedPayloads = async () => {
    let text = "";
    let cursor: string | null = null;
    for (;;) {
      const result: { lines: string[]; cursor: string; isDone: boolean } = await t.query(
        internal.workspaceExport.exportPage,
        { workspaceId: s.workspaceId, table: "docRevisionBodies", cursor },
      );
      text += result.lines.join("\n");
      if (result.isDone) return text;
      cursor = result.cursor;
    }
  };
  /** What `ctx.db` of one of `who`'s calls shows of the payload rows under the doc. */
  const visiblePayloads = (identity: typeof s.bob.identity) =>
    t.run(async (ctx) => {
      const { db } = await buildGuardedCtx(ctx, identity, s.workspaceId);
      const rows = await db
        .query("docRevisionBodies")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect();
      return rows.map((row) => row.contentJson);
    });
  const drop = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const publishChangesetOver = async (text: string) => {
    const changesetId = newLogicalId();
    await alice.mutation(api.changesets.createChangeset, {
      ...op(),
      changesetId,
      name: "Docs",
    });
    const current = await alice.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId });
    await alice.mutation(api.changesets.appendChangesetOp, {
      ...op(),
      changesetId,
      op: {
        opType: "update",
        targetKind: "doc",
        targetId: docId,
        targetScopeKey: `team:${s.teamA}`,
        baseRev: current!.rev,
        patch: { contentJson: JSON.stringify(body(text)) },
      },
    });
    await alice.mutation(api.changesets.publishChangeset, { ...op(), changesetId });
  };
  const seedOldRevisions = (count: number) =>
    t.run(async (ctx) => {
      const { _id, _creationTime, ...revision } = (await ctx.db
        .query("docRevisions")
        .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", docId))
        .first())!;
      for (let n = 0; n < count; n += 1) {
        const id = newLogicalId();
        await ctx.db.insert("docRevisions", { ...revision, id, rev: 0, bodyRev: 0 });
        await ctx.db.insert("docRevisionBodies", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          rootKind: "doc",
          rootId: docId,
          revisionId: id,
          contentJson: JSON.stringify(body("old")),
        });
      }
    });
  const deleteForever = async () => {
    await alice.mutation(api.docs.deleteDoc, { ...op(), docId });
    const olivia = t.withIdentity(s.olivia.identity);
    await olivia.mutation(api.docs.purgeDoc, { ...op(), docId });
    await drain(t);
  };
  const purgeTheWorkspace = async () => {
    const args = { slug: "rumik", confirmSlug: "rumik" };
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
      }
    });
    await t.action(internal.workspaceDeletion.requestWorkspaceDeletion, args);
    vi.setSystemTime(Date.now() + 15 * DAY);
    await t.action(internal.workspaceDeletion.purgeWorkspace, args);
    await drain(t);
  };
  const revisionCount = () =>
    t.run(async (ctx) => (await ctx.db.query("docRevisions").collect()).length);

  return {
    t,
    s,
    w,
    alice,
    bob,
    docId,
    save,
    publish,
    undo,
    listed,
    history,
    textOf,
    payloadCount,
    exportedPayloads,
    visiblePayloads,
    drop,
    publishChangesetOver,
    seedOldRevisions,
    deleteForever,
    purgeTheWorkspace,
    revisionCount,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("publishing a draft with a large history", { timeout: 120_000 }, () => {
  it("publishes, and the team sees only the publish revision", async () => {
    const x = await setup({ revisions: 35, size: LARGE });
    const parked = await x.listed(x.alice);

    await x.publish();

    const seen = await x.listed(x.bob);
    expect(seen.map((row) => row.source)).toEqual(["publish"]);
    await expect(x.textOf(x.bob, parked[1]!.id)).rejects.toMatchObject({
      data: { code: "NOT_FOUND" },
    });
    expect(
      await x.bob.query(api.docs.getDocBodyAt, { ...x.w, docId: x.docId, bodyRev: 7 }),
    ).toBeNull();
    expect(await x.payloadCount()).toBe(36);
  });

  it("is undone with every draft revision and its text", async () => {
    const x = await setup({ revisions: 35, size: LARGE });
    await x.publish();

    await x.undo();

    const rows = await x.history(x.alice);
    expect(rows).toHaveLength(36);
    for (const row of rows.slice(1)) {
      expect((await x.textOf(x.alice, row.id)).startsWith(draftText(row.bodyRev))).toBe(true);
    }
  });

  it("can still be saved after an undo returned more than the history keeps", async () => {
    const x = await setup({ revisions: 35, size: LARGE });
    await x.publish();
    vi.advanceTimersByTime(60_000);
    for (let rev = 1; rev <= 50; rev += 1) await x.save(rev, "after");
    await x.undo();
    const kept = (await x.history(x.alice)).length;
    expect(kept).toBe(85);

    vi.advanceTimersByTime(60_000);
    await x.save(35 + 51, "again");

    expect(await x.history(x.alice)).toHaveLength(kept - 1);
  });

  it("prunes one revision in a changeset publish and two in another save", async () => {
    const x = await setup({ revisions: 3 });
    await x.publish();
    await x.seedOldRevisions(59);
    const kept = (await x.history(x.alice)).length;
    expect(kept).toBe(60);

    await x.publishChangesetOver("from a changeset");
    expect(await x.history(x.alice)).toHaveLength(kept);

    vi.advanceTimersByTime(60_000);
    await x.save(2, "again");
    expect(await x.history(x.alice)).toHaveLength(kept - 1);
  });

  it.each([
    ["the doc is deleted for good", "deleteForever"],
    ["the workspace is purged", "purgeTheWorkspace"],
  ] as const)("leaves no revision or payload row when %s", async (_name, remove) => {
    const x = await setup({ revisions: 35, size: LARGE });
    await x.publish();

    await x[remove]();

    expect(await x.revisionCount()).toBe(0);
    expect(await x.payloadCount()).toBe(0);
  });

  it("drops the parked history, payloads included, when the window ends", async () => {
    const x = await setup({ revisions: 35, size: LARGE });
    await x.publish();

    vi.advanceTimersByTime(24 * HOUR);
    await x.drop();

    expect(await x.payloadCount()).toBe(1);
    expect(await x.t.run((ctx) => ctx.db.query("docRevisions").collect())).toHaveLength(1);
  });
});

describe("the parked revision payloads", () => {
  it("stay hidden from the team's database reads and the workspace export", async () => {
    const x = await setup({ revisions: 3 });
    expect(await x.visiblePayloads(x.s.bob.identity)).toEqual([]);

    await x.publish();

    const published = [expect.stringContaining(draftText(3))];
    expect(await x.visiblePayloads(x.s.bob.identity)).toEqual(published);
    expect(await x.visiblePayloads(x.s.alice.identity)).toEqual(published);
    const exported = await x.exportedPayloads();
    expect(exported).toContain(draftText(3));
    expect(exported).not.toContain(draftText(1));
    expect(exported).not.toContain(draftText(2));
  });

  it("come back from a publish that had moved them under the undo's id", async () => {
    const x = await setup({ revisions: 3 });
    await parkAsBefore(x);

    await x.undo();

    const rows = await x.history(x.alice);
    expect(await x.textOf(x.alice, rows.at(-1)!.id)).toBe(draftText(1));
    const payloads = await x.t.run((ctx) => ctx.db.query("docRevisionBodies").collect());
    expect([...new Set(payloads.map((row) => row.rootId))]).toEqual([x.docId]);
  });

  it("are dropped after a publish that had moved them under the undo's id", async () => {
    const x = await setup({ revisions: 3 });
    await parkAsBefore(x);

    vi.advanceTimersByTime(24 * HOUR);
    await x.drop();

    expect(await x.payloadCount()).toBe(1);
  });
});

/** Rows as an earlier deployment left them: the parked payloads carried the undo's id. */
async function parkAsBefore(x: Awaited<ReturnType<typeof setup>>) {
  await x.publish();
  await x.t.run(async (ctx) => {
    const undo = (await ctx.db.query("docPublishUndos").first())!;
    for (const revision of await ctx.db.query("docRevisions").collect()) {
      if (revision.rootId !== undo.id) continue;
      const payload = (await ctx.db
        .query("docRevisionBodies")
        .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
        .first())!;
      await ctx.db.patch(payload._id, { rootId: undo.id });
    }
  });
}
