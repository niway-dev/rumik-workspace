import { applyOp } from "@rumik/application/sync";
import { CLOSED_DRAFT_RETENTION_MS } from "@rumik/domain/docs";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { convexTest } from "convex-test";
import { getDocumentSize } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import crons from "../convex/crons";
import schema from "../convex/schema";
import { seedAgent } from "./agentHelpers";
import { modules, seedWorkspace } from "./helpers";

// The closed draft cleanup (docs/specs/2026-12-24-changeset-retention-design.md, "The cleanup job").

const R = CLOSED_DRAFT_RETENTION_MS;
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

type Json = Record<string, any>;

/** Moves past the retention of everything closed so far (commits run a few ms ahead of the clock). */
const expire = () => vi.setSystemTime(Date.now() + R + 60_000);

const textDoc = (...paragraphs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  });

async function setup() {
  const t = convexTest({ schema, modules, transactionLimits: true });
  prosemirrorSyncTest.register(t as never);
  presenceTest.register(t as never);
  const s = await seedWorkspace(t as never);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const scopeKey = `user:${s.alice.memberId}`;
  const op = () => ({ ...w, operationId: newLogicalId() });

  const newChangeset = async () => {
    const changesetId = newLogicalId();
    await alice.mutation(api.changesets.createChangeset, { ...op(), changesetId, name: "A draft" });
    return changesetId;
  };
  const issueOp = (size = 0) => {
    const targetId = newLogicalId();
    return {
      opType: "create" as const,
      targetKind: "issue" as const,
      targetId,
      targetScopeKey: `team:${s.teamA}`,
      patch: {
        issueId: targetId,
        teamId: s.teamA,
        title: "Drafted",
        ...(size === 0 ? {} : { descriptionJson: textDoc("d".repeat(size)) }),
      },
    };
  };
  const append = (changesetId: string, value: unknown, operationId = newLogicalId()) =>
    alice.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId,
      changesetId,
      op: value as never,
    });
  const issueDraft = async (ops: number, size = 0) => {
    const changesetId = await newChangeset();
    for (let i = 0; i < ops; i += 1) await append(changesetId, issueOp(size));
    return changesetId;
  };
  const publish = (changesetId: string, operationId = newLogicalId()) =>
    alice.mutation(api.changesets.publishChangeset, { ...w, operationId, changesetId });
  const discard = (changesetId: string, operationId = newLogicalId()) =>
    alice.mutation(api.changesets.discardChangeset, { ...w, operationId, changesetId });
  const get = (changesetId: string) =>
    alice.query(api.changesets.getChangeset, { ...w, changesetId });

  /** A doc in publish mode and a draft of it saved `saves` times, 11 minutes apart. */
  const docDraft = async (saves: number) => {
    const docId = newLogicalId();
    await alice.mutation(api.docs.createDoc, {
      ...op(),
      docId,
      scopeKey: `team:${s.teamA}`,
      title: "Spec",
    });
    await alice.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: JSON.parse(textDoc("one")),
    });
    await alice.mutation(api.docs.setDocEditMode, { ...op(), docId, mode: "publish" });
    const changesetId = newLogicalId();
    const sent: Json[] = [];
    const answers: number[] = [];
    for (let i = 1; i <= saves; i += 1) {
      vi.setSystemTime(Date.now() + 11 * 60_000);
      const last = answers.at(-1);
      const args = {
        ...op(),
        changesetId,
        docId,
        baseRev: 1,
        contentJson: textDoc("one", `v${i}`),
        baseContentJson: textDoc("one"),
        ...(last === undefined ? {} : { expectedSavedAt: last }),
      };
      sent.push(args);
      answers.push((await alice.mutation(api.changesets.saveDocDraft, args as never)).savedAt);
    }
    return { docId, changesetId, sent, answers };
  };

  const prune = (resume?: { changesetId: any; rev: number }) =>
    t.mutation(internal.draftRetention.pruneClosedDrafts, resume === undefined ? {} : { resume });
  /** One pass and every pass it schedules. */
  const drain = async () => {
    const first = await prune();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return first;
  };
  const count = () => t.action(internal.draftRetention.countPrunableDrafts, {});

  const rows = <T extends Parameters<typeof tableRows>[1]>(table: T) => tableRows(t, table);
  const changeset = async (changesetId: string) =>
    (await rows("changesets")).find((row) => (row as Json).id === changesetId) as Json;
  const opsOf = async (changesetId: string) =>
    (await rows("changesetOps")).filter((row) => (row as Json).changesetId === changesetId);
  const feedOf = async (changesetId: string) =>
    ((await rows("operations")) as Json[])
      .filter((row) => row.rootId === changesetId)
      .sort((a, b) => a.seq - b.seq);
  const textsIn = async (changesetId: string) =>
    (await feedOf(changesetId)).filter(
      (row) => row.kind === "update" && Object.keys(row.patch.patch ?? {}).length > 0,
    ).length;
  const snapshot = async () => ({
    changesets: await rows("changesets"),
    changesetOps: await rows("changesetOps"),
    docDraftVersions: await rows("docDraftVersions"),
    docDraftVersionBodies: await rows("docDraftVersionBodies"),
    operations: await rows("operations"),
  });

  return {
    t,
    s,
    w,
    alice,
    scopeKey,
    op,
    newChangeset,
    issueOp,
    append,
    issueDraft,
    publish,
    discard,
    get,
    docDraft,
    prune,
    drain,
    count,
    rows,
    changeset,
    opsOf,
    feedOf,
    textsIn,
    snapshot,
  };
}

function tableRows(
  t: ReturnType<typeof convexTest<typeof schema.tables>>,
  table:
    | "changesets"
    | "changesetOps"
    | "docDraftVersions"
    | "docDraftVersionBodies"
    | "operations",
) {
  // One query per transaction keeps the big fixtures inside the read limit.
  return t.run(async (ctx) => {
    const out: unknown[] = [];
    for await (const row of ctx.db.query(table)) out.push(row);
    return out;
  });
}

const sizeOfAll = (list: unknown[]) =>
  list.reduce<number>((sum, row) => sum + getDocumentSize(row as never), 0);

describe("closed draft cleanup", () => {
  it("leaves open drafts alone, however old, even when a pass is told to resume at one", async () => {
    const x = await setup();
    const open = await x.docDraft(3);
    const openIssues = await x.issueDraft(2);
    const before = await x.snapshot();
    vi.setSystemTime(Date.now() + 90 * DAY);

    const result = await x.drain();
    expect(result).toMatchObject({ changesetOps: { rows: 0 }, more: false });
    const row = await x.changeset(open.changesetId);
    await x.prune({ changesetId: row._id, rev: 0 });
    expect(await x.snapshot()).toEqual(before);
    expect(await x.count()).toMatchObject({ changesets: { published: 0, discarded: 0 } });
    expect((await x.get(openIssues))!.ops).toHaveLength(2);
  });

  it("never cleans an open draft through another member's closed draft of the same id", async () => {
    const x = await setup();
    const victim = await x.docDraft(2);
    const mine = await x.changeset(victim.changesetId);
    const { _id, _creationTime, ...copy } = mine;
    await x.t.run(async (ctx) => {
      await ctx.db.insert("changesets", {
        ...copy,
        scopeKey: `user:${x.s.bob.memberId}`,
        ownerMemberId: x.s.bob.memberId,
        createdBy: { kind: "member", id: x.s.bob.memberId },
        status: "discarded",
      } as never);
    });
    const before = await x.snapshot();
    expire();
    await x.drain();
    const after = await x.snapshot();
    expect(after.changesetOps).toEqual(before.changesetOps);
    expect(after.docDraftVersions).toEqual(before.docDraftVersions);
    expect(after.docDraftVersionBodies).toEqual(before.docDraftVersionBodies);
    expect(after.operations).toEqual(before.operations);
    expect(after.changesets.filter((row) => (row as Json).detailPrunedAt !== undefined)).toEqual([
      expect.objectContaining({ ownerMemberId: x.s.bob.memberId }),
    ]);
  });

  it("keeps a closed draft for 7 days and cleans it then, published or discarded", async () => {
    const x = await setup();
    const published = await x.issueDraft(1);
    const discarded = await x.docDraft(2);
    await x.publish(published);
    vi.setSystemTime(Date.now() + DAY);
    await x.discard(discarded.changesetId);
    const publishedAt = (await x.changeset(published)).updatedAt as number;
    const discardedAt = (await x.changeset(discarded.changesetId)).updatedAt as number;
    const before = await x.snapshot();

    // A transaction reads the clock it was set to, so the first pass after each move is exact.
    vi.setSystemTime(publishedAt + R - 1);
    expect(await x.prune()).toMatchObject({ changesets: { published: 0, discarded: 0 } });
    expect(await x.snapshot()).toEqual(before);
    vi.setSystemTime(publishedAt + R);
    expect(await x.prune()).toMatchObject({ changesets: { published: 1, discarded: 0 } });
    vi.setSystemTime(discardedAt + R - 1);
    expect(await x.prune()).toMatchObject({ changesets: { published: 0, discarded: 0 } });
    expect(await x.opsOf(discarded.changesetId)).toHaveLength(1);
    vi.setSystemTime(discardedAt + R);
    expect(await x.prune()).toMatchObject({ changesets: { published: 0, discarded: 1 } });

    for (const [changesetId, closedAt] of [
      [published, publishedAt],
      [discarded.changesetId, discardedAt],
    ] as const) {
      const row = await x.changeset(changesetId);
      expect(row.detailPrunedAt).toBe(closedAt + R);
      expect(row.updatedAt).toBe(closedAt);
      expect(await x.opsOf(changesetId)).toEqual([]);
      expect(await x.textsIn(changesetId)).toBe(0);
    }
    const after = await x.snapshot();
    expect(after.docDraftVersions).toEqual([]);
    expect(after.docDraftVersionBodies).toEqual([]);
    expect(after.changesets).toHaveLength(before.changesets.length);
    // No feed row is added or removed, and none moves: every cursor still points where it did.
    const position = (row: unknown) => {
      const { _id, seq, rootRev, operationId, entityId, scopeKey } = row as Json;
      return { _id, seq, rootRev, operationId, entityId, scopeKey };
    };
    expect(after.operations.map(position)).toEqual(before.operations.map(position));
  });

  it("answers a retried publish the same before, during and after the cleanup", async () => {
    const x = await setup();
    // 40 ops of 60 KB are more than one pass may delete.
    const changesetId = await x.issueDraft(40, 60_000);
    const operationId = newLogicalId();
    const first = await x.publish(changesetId, operationId);
    expect(first.published).toHaveLength(40);
    expire();
    expect(await x.publish(changesetId, operationId)).toEqual(first);

    expect((await x.prune()).more).toBe(true);
    const left = (await x.opsOf(changesetId)).length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(40);
    expect((await x.changeset(changesetId)).publishedRefs).toHaveLength(40 - left);
    expect(await x.publish(changesetId, operationId)).toEqual(first);

    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await x.opsOf(changesetId)).toEqual([]);
    expect(await x.publish(changesetId, operationId)).toEqual(first);

    // The bookkeeping stays on the server.
    const bootstrapped = await x.alice.query(api.sync.bootstrapScope, {
      ...x.w,
      scopeKey: x.scopeKey,
    });
    const served = (bootstrapped.rows as Json[]).find((row) => row.table === "changesets")!.row;
    for (const view of [served, (await x.get(changesetId))!]) {
      expect(view).toMatchObject({ id: changesetId, status: "published" });
      expect(view).not.toHaveProperty("publishedRefs");
      expect(view).not.toHaveProperty("detailPrunedAt");
    }
  });

  it("answers the retries of a discarded draft's writes as it did the first time", async () => {
    const x = await setup();
    const draft = await x.docDraft(3);
    const issues = await x.newChangeset();
    const value = x.issueOp();
    const appendId = newLogicalId();
    const appended = await x.append(issues, value, appendId);
    const discardId = newLogicalId();
    const discarded = await x.discard(issues, discardId);
    await x.discard(draft.changesetId);
    expire();
    await x.drain();
    const feed = (await x.rows("operations")).length;

    expect(await x.append(issues, value, appendId)).toEqual(appended);
    expect(await x.discard(issues, discardId)).toEqual(discarded);
    for (const [i, args] of draft.sent.entries()) {
      const again = await x.alice.mutation(api.changesets.saveDocDraft, args as never);
      expect(again.savedAt).toBe(draft.answers[i]);
    }
    expect(await x.get(issues)).toMatchObject({ status: "discarded", ops: [] });
    const versions = await x.alice.query(api.changesets.listDocDraftVersions, {
      ...x.w,
      docId: draft.docId,
    });
    expect(versions.page).toEqual([]);
    expect((await x.rows("operations")).length).toBe(feed);
    expect(await x.rows("changesetOps")).toEqual([]);
  });

  it("does not reopen a cleaned draft when an agent repeats its proposal", async () => {
    const x = await setup();
    const agent = await seedAgent(x.t as never, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ["read", "drafts:write"],
      teamIds: [x.s.teamA],
    });
    const call = async (name: string, body: unknown) => {
      const response = await x.t.fetch(`/agent/v1/${name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.key}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: (await response.json()) as Json };
    };
    const changesetId = newLogicalId();
    const proposals = [
      [
        "issues.create",
        {
          operationId: newLogicalId(),
          issueId: newLogicalId(),
          teamKey: "TMA",
          title: "Proposed",
        },
      ],
      ["drafts.create", { operationId: newLogicalId(), changesetId, op: x.issueOp() }],
    ] as const;
    const answers = [];
    for (const [name, body] of proposals) answers.push(await call(name, body));
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    for (const row of (await x.rows("changesets")) as Json[]) await x.discard(row.id);
    expire();
    await x.drain();
    const before = await x.snapshot();
    expect(before.changesetOps).toEqual([]);

    for (const [i, [name, body]] of proposals.entries()) {
      // The proposed issue's draft was discarded, and a retried `issues.create` says so.
      const answer = answers[i]!;
      expect(await call(name, body)).toEqual(
        name === "issues.create"
          ? {
              ...answer,
              json: { data: { ...answer.json.data, replayed: true, deleted: true } },
            }
          : answer,
      );
    }
    // A new proposal into the cleaned draft is refused too, not only a repeated one.
    const late = { operationId: newLogicalId(), changesetId, op: x.issueOp() };
    expect((await call("drafts.create", late)).status).toBe(409);
    const own = await x.newChangeset();
    await x.append(own, x.issueOp());
    await x.discard(own);
    expire();
    await x.drain();
    await expect(x.append(own, x.issueOp())).rejects.toThrow(/CONFLICT/);
    expect(await x.rows("changesetOps")).toEqual([]);
  });

  it("lists a cleaned draft without its team and without the cleanup's own fields", async () => {
    const x = await setup();
    const changesetId = await x.issueDraft(1);
    await x.publish(changesetId);
    const list = () =>
      x.alice.query(api.changesets.listMyChangesets, { ...x.w, status: "published" });
    const [before] = await list();
    expect(before).toMatchObject({ changesetId, teamId: x.s.teamA });
    expire();
    await x.drain();
    expect((await x.changeset(changesetId)).detailPrunedAt).toBeTypeOf("number");
    expect(await list()).toEqual([{ ...before, teamId: null }]);
  });

  it("drains rows near 1 MiB in passes that stay inside the transaction limits", async () => {
    const x = await setup();
    const changesetId = await x.issueDraft(5, 60_000);
    await x.discard(changesetId);
    const [template] = (await x.feedOf(changesetId)).filter((row) => row.kind === "update");
    // Drafts saved before autosaves stopped keeping their text: more than one transaction can read.
    for (let i = 0; i < 20; i += 1) {
      await x.t.run(async (ctx) => {
        const { _id, _creationTime, ...entry } = template as Json;
        await ctx.db.insert("operations", {
          ...entry,
          operationId: newLogicalId(),
          seq: 10_000 + i,
          rootRev: 100 + i,
          patch: { patch: { contentJson: "x".repeat(900_000) }, savedAt: i },
        } as never);
      });
    }
    expire();

    expect((await x.drain()).more).toBe(true);
    expect(await x.opsOf(changesetId)).toEqual([]);
    expect(await x.textsIn(changesetId)).toBe(0);
    expect((await x.changeset(changesetId)).detailPrunedAt).toBeDefined();
  });

  it("finishes over later runs when the passes it scheduled never ran", async () => {
    const x = await setup();
    const changesetId = await x.issueDraft(40, 60_000);
    await x.discard(changesetId);
    expire();

    expect((await x.prune()).more).toBe(true);
    expect((await x.changeset(changesetId)).detailPrunedAt).toBeUndefined();
    let runs = 1;
    while ((await x.prune()).more) runs += 1;
    expect(runs).toBeGreaterThan(1);
    expect(await x.opsOf(changesetId)).toEqual([]);
    expect(await x.textsIn(changesetId)).toBe(0);
    expect((await x.changeset(changesetId)).detailPrunedAt).toBeDefined();
  });

  it("changes nothing on a second run", async () => {
    const x = await setup();
    const draft = await x.docDraft(3);
    await x.discard(draft.changesetId);
    const published = await x.issueDraft(2);
    await x.publish(published);
    expire();
    await x.drain();
    const before = await x.snapshot();

    vi.setSystemTime(Date.now() + DAY);
    expect(await x.drain()).toEqual({
      changesets: { published: 0, discarded: 0 },
      changesetOps: { rows: 0, bytes: 0 },
      docDraftVersions: { rows: 0, bytes: 0 },
      docDraftVersionBodies: { rows: 0, bytes: 0 },
      feedEntriesEmptied: { rows: 0, bytes: 0 },
      more: false,
    });
    expect(await x.snapshot()).toEqual(before);
  });

  it("lets a device at any old cursor converge on the closed draft", async () => {
    const x = await setup();
    const draft = await x.docDraft(4);
    const [stored] = (await x.opsOf(draft.changesetId)) as Json[];
    await x.discard(draft.changesetId);
    const feed = await x.feedOf(draft.changesetId);
    const { _id, _creationTime, ...opRow } = stored!;
    expire();
    await x.drain();
    const { accessVersion } = await x.alice.query(api.sync.syncHeads, x.w);

    // -1: a device that never saw the draft; then one that stopped after each entry.
    for (let seen = -1; seen < feed.length; seen += 1) {
      const local = new Map<string, LocalRow>();
      const apply = (entry: FeedOp) => {
        const key = `${entry.entityKind}/${entry.entityId}`;
        const next = applyOp(entry, local.get(key) ?? null).batch.upserts[0];
        if (next !== undefined) local.set(key, next);
      };
      for (const entry of feed.slice(0, seen + 1)) {
        if (entry.entityKind === "changeset") apply(entry as never);
      }
      // What it pulled then, while the entry it stopped at still held its text.
      const saved = Math.min(seen, draft.answers.length) - 1;
      if (saved >= 0) {
        local.set(`changesetOp/${opRow.id}`, {
          table: "changesetOps",
          id: opRow.id as string,
          scopeKey: x.scopeKey,
          rev: 0,
          data: {
            ...opRow,
            savedAt: draft.answers[saved],
            patch: { contentJson: textDoc("one", `v${saved + 1}`) },
          },
        });
      }
      const pulled = (await x.alice.query(api.sync.syncPull, {
        ...x.w,
        clientAccessVersion: accessVersion,
        cursors: { [x.scopeKey]: seen < 0 ? feed[0]!.seq - 1 : feed[seen]!.seq },
      })) as Json;
      const scope = pulled.scopes.find((s: Json) => s.scopeKey === x.scopeKey);
      for (const entry of scope.ops as FeedOp[]) {
        if (entry.rootId === draft.changesetId) apply(entry);
      }

      const row = local.get(`changeset/${draft.changesetId}`)!.data as Json;
      expect(row.status).toBe("discarded");
      expect(row).not.toHaveProperty("detailPrunedAt");
      const op = local.get(`changesetOp/${opRow.id}`)?.data as Json | undefined;
      if (seen < feed.length - 1) expect(op!.savedAt).toBe(draft.answers.at(-1));
      if (saved < 0 && op !== undefined) expect(op.patch).toEqual({});
      // One that held a text keeps a text: an emptied replacement must not blank it.
      if (saved >= 0) expect(op!.patch.contentJson).toBeDefined();
    }
  });

  it("counts exactly what the job then removes, over more rows than one page, writing nothing", async () => {
    const x = await setup();
    const published = await x.issueDraft(100);
    await x.publish(published);
    const big = await x.issueDraft(40, 60_000);
    await x.discard(big);
    const draft = await x.docDraft(4);
    await x.discard(draft.changesetId);
    const open = await x.docDraft(2);
    expire();
    const fresh = await x.issueDraft(1);
    await x.discard(fresh);
    const before = await x.snapshot();

    const { closedBefore, ...counted } = await x.count();
    expect(closedBefore).toBe(new Date(Date.now() - R).toISOString());
    expect(await x.snapshot()).toEqual(before);
    expect(counted.changesets).toEqual({ published: 1, discarded: 2 });

    let run = await x.prune();
    const removed = structuredClone(run) as Json;
    while (run.more) {
      run = await x.prune();
      for (const [key, amount] of Object.entries(run)) {
        if (typeof amount !== "object") continue;
        for (const [field, value] of Object.entries(amount)) removed[key][field] += value;
      }
    }
    const { more: _more, ...totals } = removed;
    const after = await x.snapshot();
    for (const table of ["changesetOps", "docDraftVersions", "docDraftVersionBodies"] as const) {
      expect(counted[table]).toEqual({
        rows: before[table].length - after[table].length,
        bytes: sizeOfAll(before[table]) - sizeOfAll(after[table]),
      });
    }
    const emptied = before.operations.filter(
      (row, i) => JSON.stringify(row) !== JSON.stringify(after.operations[i]),
    );
    expect(counted.feedEntriesEmptied).toEqual({
      rows: emptied.length,
      bytes: sizeOfAll(before.operations) - sizeOfAll(after.operations),
    });
    expect(totals).toEqual(counted);
    expect(await x.opsOf(open.changesetId)).toHaveLength(1);
    expect(await x.opsOf(fresh)).toHaveLength(1);
  });
});

describe("the cleanup's schedule", () => {
  it("runs once a day from the crons, and nothing else calls it", () => {
    const sources = import.meta.glob("../convex/**/*.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const referring = Object.entries(sources)
      .filter(([path]) => !path.includes("/_generated/"))
      .filter(([, source]) => /(internal|api)\.draftRetention|draftRetention:/.test(source))
      .map(([path]) => path)
      .sort();
    expect(referring).toEqual(["../convex/crons.ts", "../convex/draftRetention.ts"]);

    const jobs = Object.values(crons.crons).filter((job) => job.name.startsWith("draftRetention:"));
    expect(jobs).toEqual([
      {
        name: "draftRetention:pruneClosedDrafts",
        args: [{}],
        schedule: { type: "daily", hourUTC: 4, minuteUTC: 25 },
      },
    ]);
  });
});
