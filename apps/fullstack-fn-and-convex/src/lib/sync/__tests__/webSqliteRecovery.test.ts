// @vitest-environment node
import type { LocalBatch, LocalRow } from "@rumik/domain/repositories";
import {
  CorruptReplicaError,
  WorkerClosedError,
  lockNameOf,
  profileKeysOf,
} from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE, ServerTransport, World, settle, warmSqlite, type Tab } from "./webSqliteWorld";

const issueRow = (id: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title: `Issue ${id}`, scopeKey: "team:A", updatedAt: 1 },
});

const write = (tab: Tab, id: string) =>
  tab.engine.write({
    fn: "issues:createIssue",
    args: { id },
    scopeKey: "team:A",
    optimistic: issueRow(id),
    operationId: `op-${id}`,
  });

const outboxIds = async (tab: Tab) =>
  (await tab.coordinator.store.listOutbox()).map((item) => item.operationId);

const docDraft = (docId: string, text: string, updatedAt = 100) => ({
  docId,
  scopeKey: "team:A",
  baseBodyRev: 1,
  baseContent: { type: "doc", content: [] },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  },
  updatedAt,
});

const noteDraft = (noteId: string, text: string, updatedAt = 100) => ({
  noteId,
  scopeKey: "user:m1",
  baseBodyRev: 0,
  baseContent: { type: "doc", content: [] },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  },
  updatedAt,
});

describe("a replica that fails for good while open (AC14, spec 5.2)", () => {
  let world: World;
  beforeEach(async () => {
    await warmSqlite();
    vi.useFakeTimers();
    world = new World();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const failNextEnqueueWith = (error: Error) => {
    let armed = true;
    world.hook("A", {
      before: async (method) => {
        if (method === "enqueue" && armed) {
          armed = false;
          throw error;
        }
      },
    });
  };

  it("SQLITE_FULL that dropping the bodies did not relieve: the tab carries its queue into memory and replays the failed write", async () => {
    const a = await world.tab("A");
    await write(a, "1");
    failNextEnqueueWith(Object.assign(new Error("database or disk is full"), { resultCode: 13 }));

    await write(a, "2");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(a.degraded.map((entry) => entry.reason)).toEqual(["storage-full"]);
    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2"]);
    // The lock is free: another tab, with a fresh quota or a reload, can take over.
    const { userHash, wsHash } = await profileKeysOf(PROFILE);
    expect(world.locks.holderOf(lockNameOf(userHash, wsHash))).toBeNull();
    // The queued item stays in the file for the next leader as well.
    expect((await world.disk().listOutbox()).map((item) => item.operationId)).toEqual(["op-1"]);
  });

  it("a corrupt file mid-session degrades the tab the same way and keeps the writes", async () => {
    const a = await world.tab("A");
    await write(a, "1");
    failNextEnqueueWith(new CorruptReplicaError(new Error("database disk image is malformed")));

    await write(a, "2");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(a.degraded.map((entry) => entry.reason)).toEqual(["corrupt"]);
    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2"]);
  });

  it("mid-session giveUp keeps valid sibling drafts and the other draft type when one draft is malformed JSON", async () => {
    const a = await world.tab("A");
    await a.coordinator.store.putOfflineDraft(docDraft("doc-good", "good doc"));
    await a.coordinator.store.putOfflineDraft(docDraft("doc-bad", "corrupt doc"));
    await a.coordinator.store.putOfflineNoteDraft(noteDraft("note-good", "good note"));
    await settle();

    const disk = world.disk() as unknown as { db: { exec(sql: string): void } };
    disk.db.exec("PRAGMA ignore_check_constraints = ON");
    disk.db.exec(
      "UPDATE offline_doc_drafts SET draft_content_json = '{not json' WHERE doc_id = 'doc-bad'",
    );
    disk.db.exec("PRAGMA ignore_check_constraints = OFF");
    await expect(a.coordinator.store.listOfflineDrafts()).rejects.toThrow();

    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));
    await write(a, "1");
    await settle(60);

    expect(a.coordinator.role).toBe("degraded");
    expect(a.degraded.map((entry) => entry.reason)).toEqual(["storage-full"]);
    expect(await a.coordinator.store.getOfflineDraft("doc-good")).toEqual(
      docDraft("doc-good", "good doc"),
    );
    expect(await a.coordinator.store.getOfflineDraft("doc-bad")).toBeNull();
    expect(await a.coordinator.store.getOfflineNoteDraft("note-good")).toEqual(
      noteDraft("note-good", "good note"),
    );
  });

  it("the followers degrade with the leader: no tab reopens the failed file (no split-brain)", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    const c = await world.tab("C");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await write(a, "1");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(b.coordinator.role).toBe("degraded");
    expect(c.coordinator.role).toBe("degraded");
    expect(b.degraded.map((entry) => entry.reason)).toEqual(["storage-full"]);
    // Nobody keeps the lock or queues for it, and the rescued item exists in one tab only. (A
    // follower's worker may be granted the lock for a moment before the broadcast reaches its page,
    // which terminates it.)
    const { userHash, wsHash } = await profileKeysOf(PROFILE);
    expect(world.locks.holderOf(lockNameOf(userHash, wsHash))).toBeNull();
    expect(world.locks.queuedOwners(lockNameOf(userHash, wsHash))).toEqual([]);
    expect(await outboxIds(a)).toEqual(["op-1"]);
    expect(await outboxIds(b)).toEqual([]);
    expect(await outboxIds(c)).toEqual([]);
  });

  it("a corrupt file degrades the followers the same way", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    failNextEnqueueWith(new CorruptReplicaError(new Error("database disk image is malformed")));

    await write(a, "1");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(b.coordinator.role).toBe("degraded");
    expect(b.degraded.map((entry) => entry.reason)).toEqual(["corrupt"]);
    const { userHash, wsHash } = await profileKeysOf(PROFILE);
    expect(world.locks.holderOf(lockNameOf(userHash, wsHash))).toBeNull();
  });

  it("calls queued behind the failing one are answered, never run on the closing database", async () => {
    const a = await world.tab("A");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await Promise.all([write(a, "1"), write(a, "2"), write(a, "3")]);
    await settle();

    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2", "op-3"]);
    expect(a.coordinator.role).toBe("degraded");
  });

  it.each([
    ["SQLITE_FULL", () => Object.assign(new Error("full"), { resultCode: 13 }), "storage-full"],
    [
      "CorruptReplicaError",
      () => new CorruptReplicaError(new Error("database disk image is malformed")),
      "corrupt",
    ],
  ] as const)(
    "%s while open with an empty queue still moves offline drafts into memory",
    async (_name, makeError, reason) => {
      const a = await world.tab("A");
      await a.coordinator.store.putOfflineDraft(docDraft("d1", "doc words"));
      await a.coordinator.store.putOfflineNoteDraft(noteDraft("n1", "note words"));
      await settle();
      expect(await a.coordinator.store.listOutbox()).toEqual([]);
      expect(await a.coordinator.store.listRejected()).toEqual([]);
      expect(await world.disk().listOfflineDrafts()).toHaveLength(1);

      let armed = true;
      world.hook("A", {
        before: async (method) => {
          if (method === "getRow" && armed) {
            armed = false;
            throw makeError();
          }
        },
      });
      await expect(a.coordinator.store.getRow("issues", "missing")).rejects.toBeInstanceOf(
        WorkerClosedError,
      );
      await settle(60);

      expect(a.coordinator.role).toBe("degraded");
      expect(a.degraded.map((entry) => entry.reason)).toEqual([reason]);
      expect(await a.coordinator.store.getOfflineDraft("d1")).toEqual(docDraft("d1", "doc words"));
      expect(await a.coordinator.store.getOfflineNoteDraft("n1")).toEqual(
        noteDraft("n1", "note words"),
      );
    },
  );

  it("a follower's write made while the leader fails lands in the follower's own memory store", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await write(a, "1");
    await write(b, "2");
    await settle();

    expect(b.coordinator.role).toBe("degraded");
    expect(await outboxIds(a)).toContain("op-1");
    expect(await outboxIds(b)).toEqual(["op-2"]);
  });

  describe("the engine starts over on the memory store", () => {
    const issues = () =>
      ["i1", "i2", "i3"].map((id) => ({ id, scopeKey: "team:A", rev: 1, title: `Issue ${id}` }));

    const syncedServer = () => {
      const server = new ServerTransport();
      server.rows = issues();
      return server;
    };

    const titles = async (tab: Tab) =>
      (await tab.coordinator.store.listRows("issues", { scopeKey: "team:A" }))
        .map((row) => `${row.id}:${String(row.data.title)}`)
        .sort();

    /** Fails the next batch that moves a cursor once `armed` is set (a delta pull applies as `applyBatchChecked`). */
    const failCursorBatch = (error: Error) => {
      const state = { armed: false };
      world.hook("A", {
        before: async (method, args) => {
          if (method !== "applyBatchChecked" || !state.armed) return;
          if ((args[0] as LocalBatch).cursors?.length === undefined) return;
          state.armed = false;
          throw error;
        },
      });
      return state;
    };

    it.each([
      ["SQLITE_FULL", () => Object.assign(new Error("full"), { resultCode: 13 }), "storage-full"],
      [
        "CorruptReplicaError",
        () => new CorruptReplicaError(new Error("database disk image is malformed")),
        "corrupt",
      ],
    ] as const)(
      "%s while a delta pull applies: the memory store bootstraps the whole scope again",
      async (_name, makeError, reason) => {
        const server = syncedServer();
        const hook = failCursorBatch(makeError());
        const a = await world.tab("A", { transport: server });
        await settle(60);
        expect(await titles(a)).toHaveLength(3);
        expect(server.bootstraps).toHaveLength(1);

        hook.armed = true;
        server.update("i1", "Changed");
        server.fireHeads();
        await settle(80);

        expect(a.degraded.map((entry) => entry.reason)).toEqual([reason]);
        expect(a.coordinator.role).toBe("degraded");
        // The pull's cursor never reached the empty store: it holds the snapshot, every row.
        expect(server.bootstraps).toHaveLength(2);
        expect(await titles(a)).toEqual(["i1:Changed", "i2:Issue i2", "i3:Issue i3"]);
        expect(await a.coordinator.store.getCursors()).toEqual({ "team:A": 11 });
        expect(await a.coordinator.store.getAccessState()).toMatchObject({ scopes: ["team:A"] });
      },
    );

    it("a corrupt read: the engine syncs the memory store and pushes the rescued outbox", async () => {
      const server = syncedServer();
      const a = await world.tab("A", { transport: server });
      await settle(60);
      server.online = false;
      await write(a, "9");
      await settle(40);
      expect(server.pushed).toEqual([]);
      server.online = true;

      let armed = true;
      world.hook("A", {
        before: async (method) => {
          if (method === "listRows" && armed) {
            armed = false;
            throw new CorruptReplicaError(new Error("database disk image is malformed"));
          }
        },
      });
      // A reader's read is not replayed on the empty store: it fails and reads again after the reset.
      await expect(a.coordinator.store.listRows("issues")).rejects.toBeInstanceOf(
        WorkerClosedError,
      );
      await settle(80);

      expect(a.coordinator.role).toBe("degraded");
      expect(a.degraded.map((entry) => entry.reason)).toEqual(["corrupt"]);
      expect(await a.coordinator.store.getAccessState()).toMatchObject({ scopes: ["team:A"] });
      expect(await titles(a)).toHaveLength(3);
      expect(server.bootstraps).toHaveLength(2);
      expect(server.pushed).toEqual(["op-9"]);
      expect(await outboxIds(a)).toEqual([]);
    });

    it("worker.onerror while the leader is idle: the engine syncs the memory store again", async () => {
      const server = syncedServer();
      const a = await world.tab("A", { transport: server });
      await settle(60);

      world.failWorker("A");
      await settle(80);

      expect(a.coordinator.role).toBe("degraded");
      expect(a.degraded.map((entry) => entry.reason)).toEqual(["worker-error"]);
      expect(await a.coordinator.store.getAccessState()).toMatchObject({ scopes: ["team:A"] });
      expect(await titles(a)).toHaveLength(3);
      expect(server.bootstraps).toHaveLength(2);
      // The engine runs once on the memory store: the old subscription is gone.
      expect(server.active).toBe(1);
    });
  });

  it("close() called twice is one close", async () => {
    const a = await world.tab("A");
    const first = a.coordinator.close();
    const second = a.coordinator.close();
    expect(second).toBe(first);
    await settle();
    await first;
    expect(a.coordinator.role).toBe("retired");
  });
});
