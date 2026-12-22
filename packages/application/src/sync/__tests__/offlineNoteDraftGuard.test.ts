import { describe, expect, it } from "vitest";
import type { OfflineNoteDraft, SyncPullResult } from "@rumik/domain/repositories";
import { emptyPull, localRow, setup, warm, type FakeTransport } from "./helpers";

const draft = (noteId: string, scopeKey: string): OfflineNoteDraft => ({
  noteId,
  scopeKey,
  baseBodyRev: 0,
  baseContent: { type: "doc", content: [] },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "spoken idea" }] }],
  },
  updatedAt: 5,
});

/** A server that no longer lists `user:me`. */
function loseUserScope(transport: FakeTransport) {
  transport.onPull = ({ clientAccessVersion }): SyncPullResult =>
    clientAccessVersion === 2
      ? emptyPull(2, ["ws"])
      : { kind: "reconcile", accessVersion: 2, scopes: ["ws"] };
}

describe("export-before-purge guard for offline note drafts", () => {
  it("keeps the note draft of a lost scope when no exporter is configured", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "user:me": 4 });
    await store.putOfflineNoteDraft(draft("n1", "user:me"));
    loseUserScope(transport);

    await engine.syncOnce();

    expect(await store.getAccessState()).toEqual({ accessVersion: 2, scopes: ["ws"] });
    expect(await store.getOfflineNoteDraft("n1")).not.toBeNull();
    expect((await engine.listOrphanedNoteDrafts()).map((d) => d.noteId)).toEqual(["n1"]);
  });

  it("exports the note draft first and removes it only once the export resolved", async () => {
    const exported: string[] = [];
    const { store, transport, engine } = setup(1000, {
      exportNoteDraft: async (d) => {
        exported.push(d.noteId);
      },
    });
    await warm(store, 1, { ws: 5, "user:me": 4 });
    await store.putOfflineNoteDraft(draft("n1", "user:me"));
    await store.applyBatch({ upserts: [localRow("notes", "n2", "ws", 1)], deletes: [] });
    await store.putOfflineNoteDraft(draft("n2", "ws"));
    loseUserScope(transport);

    await engine.syncOnce();

    expect(exported).toEqual(["n1"]);
    expect(await store.getOfflineNoteDraft("n1")).toBeNull();
    // The draft of a scope that is still held is never touched.
    expect(await store.getOfflineNoteDraft("n2")).not.toBeNull();
    expect(await engine.listOrphanedNoteDrafts()).toEqual([]);
  });

  it("keeps the note draft when its export fails, and the purge still completes", async () => {
    const { store, transport, engine } = setup(1000, {
      exportNoteDraft: async () => {
        throw new Error("disk full");
      },
    });
    await warm(store, 1, { ws: 5, "user:me": 4 });
    await store.putOfflineNoteDraft(draft("n1", "user:me"));
    await store.applyBatch({
      upserts: [{ table: "notes", id: "n1", scopeKey: "user:me", rev: 1, data: { id: "n1" } }],
      deletes: [],
    });
    loseUserScope(transport);

    await engine.syncOnce();

    expect(await store.listRows("notes", { scopeKey: "user:me" })).toEqual([]);
    expect(await store.getOfflineNoteDraft("n1")).not.toBeNull();
    expect((await engine.listOrphanedNoteDrafts()).map((d) => d.noteId)).toEqual(["n1"]);
  });

  it("lists no orphan note draft before the first sync wrote the access state", async () => {
    const { store, engine } = setup();
    await store.putOfflineNoteDraft(draft("n1", "user:me"));

    expect(await engine.listOrphanedNoteDrafts()).toEqual([]);
  });

  it("queues the note mutations in the outbox with their operation ids", async () => {
    const { store, engine, transport } = setup();
    transport.online = false;
    await warm(store, 1, { ws: 5, "user:me": 4 });
    await engine.write({
      fn: "notes:createNote",
      args: { noteId: "n1", title: "", mode: "quick" },
      scopeKey: "user:me",
      operationId: "op-create",
      optimistic: {
        table: "notes",
        id: "n1",
        scopeKey: "user:me",
        rev: 0,
        data: { id: "n1", title: "", mode: "quick", tags: [], updatedAt: 1 },
      },
    });
    await engine.write({
      fn: "notes:updateNote",
      args: { noteId: "n1", patch: { title: "Renamed" } },
      scopeKey: "user:me",
      operationId: "op-save",
    });

    const queued = await store.listOutbox();
    expect(queued.map((item) => [item.fn, item.operationId])).toEqual([
      ["notes:createNote", "op-create"],
      ["notes:updateNote", "op-save"],
    ]);
    expect(await store.getRow("notes", "n1")).not.toBeNull();
  });
});
