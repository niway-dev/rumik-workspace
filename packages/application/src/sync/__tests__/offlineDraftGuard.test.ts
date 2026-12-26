import { describe, expect, it } from "vitest";
import type { OfflineDocDraft, SyncPullResult } from "@rumik/domain/repositories";
import { emptyPull, op, setup, TransportError, warm, type FakeTransport } from "./helpers";

const draft = (docId: string, scopeKey: string): OfflineDocDraft => ({
  docId,
  scopeKey,
  baseBodyRev: 1,
  baseContent: { type: "doc", content: [] },
  draftContent: { type: "doc", content: [{ type: "paragraph" }] },
  updatedAt: 5,
});

/** A server that no longer lists `team:B`. */
function loseTeamB(transport: FakeTransport) {
  transport.onPull = ({ clientAccessVersion }): SyncPullResult =>
    clientAccessVersion === 2
      ? emptyPull(2, ["ws"])
      : { kind: "reconcile", accessVersion: 2, scopes: ["ws"] };
}

describe("export-before-purge guard for offline doc drafts", () => {
  it("keeps the draft of a lost scope when no exporter is configured", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:B": 4 });
    await store.putOfflineDraft(draft("d1", "team:B"));
    loseTeamB(transport);

    await engine.syncOnce();

    expect(await store.getAccessState()).toEqual({ accessVersion: 2, scopes: ["ws"] });
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
    expect((await engine.listOrphanedDrafts()).map((d) => d.docId)).toEqual(["d1"]);
  });

  it("exports the draft first and removes it only once the export resolved", async () => {
    const exported: string[] = [];
    const { store, transport, engine } = setup(1000, {
      exportDraft: async (d) => {
        exported.push(d.docId);
      },
    });
    await warm(store, 1, { ws: 5, "team:B": 4 });
    await store.putOfflineDraft(draft("d1", "team:B"));
    await store.putOfflineDraft(draft("d2", "ws"));
    await store.applyBatch({
      upserts: [{ table: "docs", id: "d2", scopeKey: "ws", rev: 1, data: { id: "d2" } }],
      deletes: [],
    });
    loseTeamB(transport);

    await engine.syncOnce();

    expect(exported).toEqual(["d1"]);
    expect(await store.getOfflineDraft("d1")).toBeNull();
    // The draft of a scope that is still held is never touched.
    expect(await store.getOfflineDraft("d2")).not.toBeNull();
    expect(await engine.listOrphanedDrafts()).toEqual([]);
  });

  it("keeps the draft when its export fails, and the purge still completes", async () => {
    const { store, transport, engine } = setup(1000, {
      exportDraft: async () => {
        throw new Error("disk full");
      },
    });
    await warm(store, 1, { ws: 5, "team:B": 4 });
    await store.putOfflineDraft(draft("d1", "team:B"));
    await store.applyBatch({
      upserts: [{ table: "issues", id: "b1", scopeKey: "team:B", rev: 1, data: { id: "b1" } }],
      deletes: [],
    });
    loseTeamB(transport);

    await engine.syncOnce();

    expect(await store.listRows("issues", { scopeKey: "team:B" })).toEqual([]);
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
    expect((await engine.listOrphanedDrafts()).map((d) => d.docId)).toEqual(["d1"]);
  });

  it("reports a held scope's draft once its doc is archived, deleted or gone", async () => {
    const { store, engine } = setup();
    await warm(store, 1, { ws: 5 });
    for (const id of ["live", "deleted", "gone"]) await store.putOfflineDraft(draft(id, "ws"));
    const doc = (id: string, data: Record<string, unknown>) => ({
      table: "docs",
      id,
      scopeKey: "ws",
      rev: 1,
      data: { id, ...data },
    });
    await store.applyBatch({
      upserts: [doc("live", {}), doc("deleted", { archivedAt: 9, deletedAt: 9 })],
      deletes: [],
    });

    expect((await engine.listOrphanedDrafts()).map((d) => d.docId).sort()).toEqual([
      "deleted",
      "gone",
    ]);
  });

  /** `d1` leaves `team:A` in this page; its `enter` into `team:B` is still on the server. */
  function moveSplitAcrossPages(): SyncPullResult {
    const exit = op({
      seq: 5,
      operationId: "op-exit",
      kind: "exit",
      scopeKey: "team:A",
      fromScopeKey: "team:A",
      rootKind: "doc",
      rootId: "d1",
      entityKind: "doc",
      entityId: "d1",
      rootRev: 2,
    });
    return {
      kind: "ok",
      accessVersion: 1,
      scopes: [
        { scopeKey: "team:A", ops: [exit], hasMore: false },
        { scopeKey: "team:B", ops: [], hasMore: true },
      ],
    };
  }

  async function draftOfMovingDoc() {
    const context = setup();
    await warm(context.store, 1, { "team:A": 4, "team:B": 4 });
    await context.store.putOfflineDraft(draft("d1", "team:A"));
    await context.store.applyBatch({
      upserts: [{ table: "docs", id: "d1", scopeKey: "team:A", rev: 1, data: { id: "d1" } }],
      deletes: [],
    });
    return context;
  }

  it("does not report the draft of a doc whose move is only half pulled", async () => {
    const { store, transport, engine } = await draftOfMovingDoc();
    let pulls = 0;
    transport.onPull = () => {
      pulls += 1;
      if (pulls === 1) return moveSplitAcrossPages();
      throw new TransportError("OFFLINE", "You are offline");
    };

    await engine.syncOnce();

    expect(await store.getRow("docs", "d1")).toBeNull();
    expect(await engine.listOrphanedDrafts()).toEqual([]);
    // Another tab, or this one after a reload, knows it too.
    expect(await setup(1000, { store }).engine.listOrphanedDrafts()).toEqual([]);
  });

  it("reports the draft once everything is pulled and the doc did not come back", async () => {
    const { transport, engine } = await draftOfMovingDoc();
    let pulls = 0;
    transport.onPull = () => {
      pulls += 1;
      return pulls === 1 ? moveSplitAcrossPages() : emptyPull(1, ["team:A", "team:B"]);
    };

    await engine.syncOnce();

    expect((await engine.listOrphanedDrafts()).map((d) => d.docId)).toEqual(["d1"]);
  });

  it("proves nothing about a doc before its scope has a cursor", async () => {
    const { store, engine } = setup();
    await warm(store, 1, { ws: 5 });
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "team:C"] });
    await store.putOfflineDraft(draft("d3", "team:C"));

    expect(await engine.listOrphanedDrafts()).toEqual([]);
  });

  it("lists no orphan before the first sync wrote the access state", async () => {
    const { store, engine } = setup();
    await store.putOfflineDraft(draft("d1", "team:B"));

    expect(await store.getAccessState()).toBeNull();
    expect(await engine.listOrphanedDrafts()).toEqual([]);
  });
});
