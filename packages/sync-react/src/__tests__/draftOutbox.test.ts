import { describe, expect, it } from "vitest";
import { createSyncEngine } from "@rumik/application/sync";
import { TransportError, type ISyncTransport } from "@rumik/domain/repositories";
import { MemoryLocalStore, buildChangesetOpRow, buildChangesetRow } from "@rumik/infra-sync";
import { openChangesetOf } from "../draft-overlay";
import { appendToOpenChangeset } from "../replica-draft";

/** A transport whose mutations the test scripts; pulls and bootstraps answer "nothing new". */
function transport(onCall: (fn: string, args: Record<string, unknown>) => void): ISyncTransport {
  return {
    pull: async ({ clientAccessVersion }) => ({
      kind: "ok",
      accessVersion: clientAccessVersion,
      scopes: [],
    }),
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async (fn, args) => onCall(fn, args),
    isOnline: () => true,
    watchHeads: () => () => {},
  };
}

const SCOPE = "user:m1";
const OP = {
  opType: "create" as const,
  targetKind: "issue" as const,
  targetId: "i-new",
  targetScopeKey: "team:t1",
  patch: { issueId: "i-new", teamId: "t1", title: "Offline idea", priority: 1 },
};

/** Queues what the desktop queues for the first draft op: a createChangeset, then its append. */
async function queueFirstDraftOp(
  store: MemoryLocalStore,
  engine: ReturnType<typeof createSyncEngine>,
) {
  await store.setAccessState({ accessVersion: 1, scopes: [SCOPE] });
  await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: SCOPE, seq: 0 } });
  await engine.write({
    fn: "changesets:createChangeset",
    args: { workspaceId: "w1", changesetId: "c1", name: "Draft" },
    scopeKey: SCOPE,
    operationId: "op-create",
    optimistic: buildChangesetRow({
      changesetId: "c1",
      operationId: "op-create",
      name: "Draft",
      ownerMemberId: "m1",
      now: 1,
    }),
  });
  await engine.write({
    fn: "changesets:appendChangesetOp",
    args: { workspaceId: "w1", changesetId: "c1", op: OP },
    scopeKey: SCOPE,
    operationId: "op-append",
    optimistic: buildChangesetOpRow({
      operationId: "op-append",
      changesetId: "c1",
      scopeKey: SCOPE,
      seq: 1,
      op: OP,
      now: 2,
    }),
  });
}

const draftOf = async (store: MemoryLocalStore) => {
  const rejected = await store.listRejected();
  return openChangesetOf(
    await store.listRows("changesets", { scopeKey: SCOPE }),
    await store.listRows("changesetOps", { scopeKey: SCOPE }),
    new Set(rejected.map((item) => item.operationId)),
  );
};

describe("private draft writes through the outbox", () => {
  it("pushes the createChangeset before its append, and shows the draft meanwhile", async () => {
    const calls: string[] = [];
    const store = new MemoryLocalStore();
    const engine = createSyncEngine({
      store,
      transport: transport((fn) => void calls.push(fn)),
      now: () => 10,
    });
    await queueFirstDraftOp(store, engine);
    // Queued, not pushed: the draft already shows its op.
    expect((await store.listOutbox()).map((item) => item.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
    ]);
    expect((await draftOf(store))!.ops).toHaveLength(1);

    await engine.syncOnce();
    expect(calls).toEqual(["changesets:createChangeset", "changesets:appendChangesetOp"]);
    expect(await store.listOutbox()).toEqual([]);
  });

  it("rejects the append too when its createChangeset is rejected, keeping the typed text", async () => {
    const calls: string[] = [];
    const store = new MemoryLocalStore();
    const engine = createSyncEngine({
      store,
      transport: transport((fn, args) => {
        calls.push(fn);
        if (fn === "changesets:createChangeset") {
          throw new TransportError("VALIDATION", "name must be 1 to 80 characters");
        }
        // The server cannot find a changeset it never created.
        if (args.changesetId === "c1") throw new TransportError("NOT_FOUND", "No such changeset");
      }),
      now: () => 10,
    });
    await queueFirstDraftOp(store, engine);

    await engine.syncOnce();

    // Both were tried once and neither is retried: the outbox is empty, not stuck on the append.
    expect(calls).toEqual(["changesets:createChangeset", "changesets:appendChangesetOp"]);
    expect(await store.listOutbox()).toEqual([]);
    const rejected = await store.listRejected();
    expect(rejected.map((item) => [item.fn, item.code])).toEqual([
      ["changesets:createChangeset", "VALIDATION"],
      ["changesets:appendChangesetOp", "NOT_FOUND"],
    ]);
    // What was typed survives in the rejected item's args, for the drawer.
    expect(rejected[1]!.args).toMatchObject({ op: { patch: { title: "Offline idea" } } });
    // And the draft is gone: no phantom changeset, no phantom create.
    expect(await draftOf(store)).toBeNull();
  });
});

describe("appendToOpenChangeset (the desktop mirror's way in)", () => {
  const DOC_OP = {
    opType: "update" as const,
    targetKind: "doc" as const,
    targetId: "d1",
    targetScopeKey: "team:t1",
    baseRev: 4,
    patch: { contentJson: "{}" },
  };

  async function setup() {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const store = new MemoryLocalStore();
    const engine = createSyncEngine({
      store,
      transport: transport((fn, args) => void calls.push({ fn, args })),
      now: () => 10,
    });
    await store.setAccessState({ accessVersion: 1, scopes: [SCOPE] });
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: SCOPE, seq: 0 } });
    return { calls, store, engine, target: { engine, store, workspaceId: "w1", userScope: SCOPE } };
  }

  it("opens a `file` changeset when the member has none, and queues the doc op after it", async () => {
    const { calls, store, engine, target } = await setup();
    await appendToOpenChangeset(target, "op-1", DOC_OP, { source: "file", name: "File edits" });
    const changesets = await store.listRows("changesets", { scopeKey: SCOPE });
    expect(changesets[0]!.data).toMatchObject({ source: "file", name: "File edits" });
    await engine.syncOnce();
    expect(calls.map((call) => call.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
    ]);
    expect(calls[0]!.args).toMatchObject({ source: "file", name: "File edits" });
    expect(calls[1]!.args).toMatchObject({ op: { targetKind: "doc", baseRev: 4 } });
  });

  it("appends to the open changeset instead of opening a second one", async () => {
    const { store, target } = await setup();
    await appendToOpenChangeset(target, "op-1", DOC_OP, { source: "file" });
    await appendToOpenChangeset(target, "op-2", { ...DOC_OP, targetId: "d2" }, { source: "file" });
    expect(await store.listRows("changesets", { scopeKey: SCOPE })).toHaveLength(1);
    const ops = await store.listRows("changesetOps", { scopeKey: SCOPE });
    expect(ops.map((row) => row.data.seq).sort()).toEqual([1, 2]);
  });

  it("keeps a file edit out of the member's open issue draft", async () => {
    const { store, target } = await setup();
    await appendToOpenChangeset(target, "op-issue", OP);
    await appendToOpenChangeset(target, "op-doc", DOC_OP, { source: "file" });
    const rows = await store.listRows("changesets", { scopeKey: SCOPE });
    expect(rows.map((row) => row.data.source).sort()).toEqual(["app", "file"]);
    const ops = await store.listRows("changesetOps", { scopeKey: SCOPE });
    const draft = openChangesetOf(rows, ops, new Set(), "app")!;
    expect(draft.ops.map((op) => op.targetKind)).toEqual(["issue"]);
    const file = openChangesetOf(rows, ops, new Set(), "file")!;
    expect(file.ops.map((op) => op.targetKind)).toEqual(["doc"]);
    expect(file.changesetId).not.toBe(draft.changesetId);
  });

  it("starts its own issue draft when only a file changeset is open", async () => {
    const { store, target } = await setup();
    await appendToOpenChangeset(target, "op-doc", DOC_OP, { source: "file" });
    expect(
      openChangesetOf(
        await store.listRows("changesets", { scopeKey: SCOPE }),
        await store.listRows("changesetOps", { scopeKey: SCOPE }),
        new Set(),
        "app",
      ),
    ).toBeNull();
    await appendToOpenChangeset(target, "op-issue", OP);
    const rows = await store.listRows("changesets", { scopeKey: SCOPE });
    expect(rows).toHaveLength(2);
    const issueOps = (await store.listRows("changesetOps", { scopeKey: SCOPE })).filter(
      (row) => row.data.targetKind === "issue",
    );
    const fileChangeset = rows.find((row) => row.data.source === "file")!;
    expect(issueOps[0]!.data.changesetId).not.toBe(fileChangeset.id);
  });
});
