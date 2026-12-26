import { describe, expect, it } from "vitest";
import type { OfflineDocDraft, SyncPullResult } from "@rumik/domain/repositories";
import { emptyPull, setup, warm, type FakeTransport } from "./helpers";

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
