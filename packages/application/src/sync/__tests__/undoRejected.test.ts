import type { ILocalStore } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { describe, expect, it } from "vitest";
import {
  TransportError,
  emptyPull,
  localRow,
  op,
  pending,
  setup,
  warmCurrent,
  type FakeTransport,
} from "./helpers";

const sqlite3 = await sqlite3InitModule();

const stores: [string, () => ILocalStore][] = [
  ["memory store", () => new MemoryLocalStore()],
  ["SQLite store", () => SqliteReplicaCore.open(new sqlite3.oo1.DB(":memory:", "c"))],
];

/** What `fetchRoot` answers for a live root: the full server row. */
const serveRow = (id: string, scopeKey: string, rev: number, data: Record<string, unknown> = {}) =>
  ({ kind: "ok", asOfSeq: 9, row: { id, scopeKey, rev, ...data } }) as const;

/** A refused push: every call fails with `code`. */
function refuse(transport: { onCall: (fn: string, args: Record<string, unknown>) => unknown }) {
  transport.onCall = () => {
    throw new TransportError("FORBIDDEN", "You cannot do this");
  };
}

describe.each(stores)("undo rejected writes (%s)", (_name, open) => {
  async function ready(scopes: Record<string, number> = { "team:A": 1 }) {
    const harness = setup(1000, { store: open() });
    await warmCurrent(harness.store, 1, scopes);
    harness.transport.onPull = () => emptyPull(1, Object.keys(scopes));
    return harness;
  }

  it("a refused update restores the server row at the same rev, and it stays after dismiss and sync", async () => {
    const { store, transport, engine } = await ready();
    const issue = localRow("issues", "i1", "team:A", 3, { title: "Old" });
    await store.applyBatch({ upserts: [issue], deletes: [] });
    await engine.write({
      fn: "issues:updateIssue",
      args: { workspaceId: "w1", issueId: "i1", patch: { title: "Bad" } },
      scopeKey: "team:A",
      operationId: "o1",
      optimistic: { ...issue, data: { ...issue.data, title: "Bad" } },
    });
    refuse(transport);
    transport.onFetchRoot = () => serveRow("i1", "team:A", 3, { title: "Old" });

    await engine.syncOnce();

    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Old");
    expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    expect(await store.listOutbox()).toEqual([]);

    await engine.dismissRejected("o1");
    await engine.syncOnce();
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Old");
  });

  it("a refused create deletes the ghost row the server never had", async () => {
    const { store, transport, engine } = await ready();
    await engine.write({
      fn: "issues:createIssue",
      args: { workspaceId: "w1", issueId: "i9", teamId: "A", title: "Ghost" },
      scopeKey: "team:A",
      operationId: "o1",
      optimistic: localRow("issues", "i9", "team:A", 0, { title: "Ghost" }),
    });
    refuse(transport);
    transport.onFetchRoot = () => ({ kind: "gone" });

    await engine.syncOnce();

    expect(await store.getRow("issues", "i9")).toBeNull();
    expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
  });

  it("a refused delete of several issues shows every row at once, then restores them all", async () => {
    const { store, transport, engine } = await ready();
    const issues = ["i1", "i2", "i3"].map((id) =>
      localRow("issues", id, "team:A", 3, { title: id }),
    );
    await store.applyBatch({ upserts: issues, deletes: [] });
    refuse(transport);
    transport.online = false;
    await engine.write({
      fn: "issues:deleteIssues",
      args: { workspaceId: "w1", issueIds: ["i1", "i2", "i3"] },
      scopeKey: "team:A",
      operationId: "o1",
      optimisticRows: issues.map((row) => ({
        ...row,
        data: { ...row.data, archivedAt: 50, deletedAt: 50 },
      })),
    });
    for (const id of ["i1", "i2", "i3"]) {
      expect((await store.getRow("issues", id))?.data.deletedAt).toBe(50);
    }

    transport.online = true;
    transport.onFetchRoot = ({ rootId }) => serveRow(rootId, "team:A", 3, { title: rootId });
    await engine.syncOnce();

    for (const id of ["i1", "i2", "i3"]) {
      const row = await store.getRow("issues", id);
      expect(row?.data.deletedAt).toBeUndefined();
      expect(row?.data.archivedAt).toBeUndefined();
    }
    expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    expect(await store.listOutbox()).toEqual([]);
  });

  it("never shows refused rows again when a round drains the item as soon as it is queued", async () => {
    const { store, transport, engine } = await ready();
    const issues = ["i1", "i2"].map((id) => localRow("issues", id, "team:A", 3, { title: id }));
    await store.applyBatch({ upserts: issues, deletes: [] });
    refuse(transport);
    transport.onFetchRoot = ({ rootId }) => serveRow(rootId, "team:A", 3, { title: rootId });
    // A round that was already running pushes and undoes the item before `write` resumes.
    const enqueue = store.enqueue.bind(store);
    store.enqueue = async (item, optimistic) => {
      await enqueue(item, optimistic);
      await engine.syncOnce();
    };

    await engine.write({
      fn: "issues:deleteIssues",
      args: { workspaceId: "w1", issueIds: ["i1", "i2"] },
      scopeKey: "team:A",
      operationId: "o1",
      optimisticRows: issues.map((row) => ({
        ...row,
        data: { ...row.data, archivedAt: 50, deletedAt: 50 },
      })),
    });

    expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    for (const id of ["i1", "i2"]) {
      expect((await store.getRow("issues", id))?.data.deletedAt).toBeUndefined();
    }
  });

  describe("what is read back and what is kept", () => {
    it("never rolls back a row that is already newer than the server's answer", async () => {
      const { store, transport, engine } = await ready();
      const newer = localRow("issues", "i1", "team:A", 5, { title: "Newer" });
      await engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { title: "Bad" } },
        scopeKey: "team:A",
        operationId: "o1",
        optimistic: newer,
      });
      refuse(transport);
      transport.onFetchRoot = () => serveRow("i1", "team:A", 4, { title: "Older" });
      await engine.syncOnce();
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Newer");
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("deletes the row, its body and its heads when the server says gone", async () => {
      const { store, transport, engine } = await ready();
      await store.applyBatch({
        upserts: [
          localRow("bodies", "i1", "team:A", 2, { content: "text" }),
          localRow("issues", "i1", "team:A", 2),
        ],
        deletes: [],
        childHeads: [{ rootId: "i1", child: "body", headRev: 2, scopeKey: "team:A" }],
      });
      await engine.write({
        fn: "issues:archiveIssue",
        args: { workspaceId: "w1", issueId: "i1" },
        scopeKey: "team:A",
        operationId: "o1",
      });
      refuse(transport);
      transport.onFetchRoot = () => ({ kind: "gone" });
      await engine.syncOnce();
      expect(await store.getRow("issues", "i1")).toBeNull();
      expect(await store.getRow("bodies", "i1")).toBeNull();
      expect(await store.getChildHead("i1", "body")).toBeNull();
    });

    it("deletes the row when the server answers from a scope this client does not hold", async () => {
      const { store, transport, engine } = await ready();
      await store.applyBatch({
        upserts: [
          localRow("bodies", "i1", "team:A", 2, { content: "text" }),
          localRow("issues", "i1", "team:A", 2),
        ],
        deletes: [],
        childHeads: [{ rootId: "i1", child: "body", headRev: 2, scopeKey: "team:A" }],
      });
      await engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { title: "Bad" } },
        scopeKey: "team:A",
        operationId: "o1",
      });
      refuse(transport);
      transport.onFetchRoot = () => serveRow("i1", "team:Z", 2, { title: "Elsewhere" });
      await engine.syncOnce();
      expect(await store.getRow("issues", "i1")).toBeNull();
      expect(await store.getRow("bodies", "i1")).toBeNull();
      expect(await store.getChildHead("i1", "body")).toBeNull();
    });

    it("deletes a refused create of a view, a note and a changeset", async () => {
      const { store, transport, engine } = await ready({ "team:A": 1, "user:u1": 1 });
      await engine.write({
        fn: "views:createView",
        args: { workspaceId: "w1", viewId: "v1", scopeKey: "user:u1", name: "V" },
        scopeKey: "user:u1",
        operationId: "o1",
        optimistic: localRow("views", "v1", "user:u1", 0),
      });
      await engine.write({
        fn: "notes:createNote",
        args: { workspaceId: "w1", noteId: "n1", title: "", mode: "quick", tags: [] },
        scopeKey: "user:u1",
        operationId: "o2",
        optimistic: localRow("notes", "n1", "user:u1", 0),
      });
      await engine.write({
        fn: "changesets:createChangeset",
        args: { workspaceId: "w1", changesetId: "c1", name: "Draft" },
        scopeKey: "user:u1",
        operationId: "o3",
        optimistic: localRow("changesets", "c1", "user:u1", 0),
      });
      refuse(transport);
      transport.onFetchRoot = () => ({ kind: "gone" });
      await engine.syncOnce();
      expect(await store.getRow("views", "v1")).toBeNull();
      expect(await store.getRow("notes", "n1")).toBeNull();
      expect(await store.getRow("changesets", "c1")).toBeNull();
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual([
        "o1",
        "o2",
        "o3",
      ]);
    });

    it("deletes a refused changeset op locally without asking the server", async () => {
      const { store, transport, engine } = await ready({ "user:u1": 1 });
      await engine.write({
        fn: "changesets:appendChangesetOp",
        args: { workspaceId: "w1", changesetId: "c1", op: { kind: "update" } },
        scopeKey: "user:u1",
        operationId: "o1",
        optimistic: localRow("changesetOps", "o1", "user:u1", 0, {
          changesetId: "c1",
          pendingOperationId: "o1",
        }),
      });
      refuse(transport);
      await engine.syncOnce();
      expect(await store.getRow("changesetOps", "o1")).toBeNull();
      expect(transport.log.filter((entry) => entry.startsWith("fetchRoot"))).toEqual([]);
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("keeps a changeset op the server confirmed although its answer was lost", async () => {
      const { store, transport, engine } = await ready({ "user:u1": 1 });
      await engine.write({
        fn: "changesets:appendChangesetOp",
        args: { workspaceId: "w1", changesetId: "c1", op: { kind: "update" } },
        scopeKey: "user:u1",
        operationId: "o1",
        optimistic: localRow("changesetOps", "o1", "user:u1", 0, {
          changesetId: "c1",
          pendingOperationId: "o1",
        }),
      });
      // The pulled row replaced the optimistic one: it carries no `pendingOperationId`.
      await store.applyBatch({
        upserts: [localRow("changesetOps", "o1", "user:u1", 0, { changesetId: "c1" })],
        deletes: [],
      });
      refuse(transport);
      await engine.syncOnce();
      expect(await store.getRow("changesetOps", "o1")).not.toBeNull();
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("lists the text typed in a refused note as orphaned, so it can still be exported", async () => {
      const { store, transport, engine } = await ready({ "user:u1": 1 });
      await engine.write({
        fn: "notes:createNote",
        args: { workspaceId: "w1", noteId: "n1", title: "", mode: "quick", tags: [] },
        scopeKey: "user:u1",
        operationId: "o1",
        optimistic: localRow("notes", "n1", "user:u1", 0),
      });
      await store.putOfflineNoteDraft({
        noteId: "n1",
        scopeKey: "user:u1",
        baseBodyRev: 0,
        baseContent: "",
        draftContent: { type: "doc", content: [] },
        updatedAt: 1,
      });
      expect(await engine.listOrphanedNoteDrafts()).toEqual([]);
      refuse(transport);
      transport.onFetchRoot = () => ({ kind: "gone" });
      await engine.syncOnce();
      expect(await store.getRow("notes", "n1")).toBeNull();
      expect((await engine.listOrphanedNoteDrafts()).map((d) => d.noteId)).toEqual(["n1"]);
    });

    it("restores the member's preferences, read from the member id of the user scope", async () => {
      const { store, transport, engine } = await ready({ "user:u1": 1 });
      const prefs = localRow("memberPrefs", "u1", "user:u1", 2, { pins: ["a"] });
      await store.applyBatch({ upserts: [prefs], deletes: [] });
      await engine.write({
        fn: "memberPrefs:updateMemberPrefs",
        args: { workspaceId: "w1", pins: ["a", "b"] },
        scopeKey: "user:u1",
        operationId: "o1",
        optimistic: { ...prefs, data: { ...prefs.data, pins: ["a", "b"] } },
      });
      refuse(transport);
      transport.onFetchRoot = (args) => serveRow(args.rootId, "user:u1", 2, { pins: ["a"] });
      await engine.syncOnce();
      expect(transport.log).toContain("fetchRoot:u1");
      expect((await store.getRow("memberPrefs", "u1"))?.data.pins).toEqual(["a"]);
    });

    it("restores every notification of a refused markAllRead, one read each", async () => {
      const { store, transport, engine } = await ready({ "user:u1": 1 });
      const rows = ["x1", "x2", "x3"].map((id) =>
        localRow("notifications", id, "user:u1", 1, { readAt: 50 }),
      );
      await store.applyBatch({ upserts: rows, deletes: [] });
      await engine.write({
        fn: "notifications:markAllRead",
        args: { workspaceId: "w1", notificationIds: ["x1", "x2", "x3"] },
        scopeKey: "user:u1",
        operationId: "o1",
      });
      refuse(transport);
      transport.onFetchRoot = (args) => serveRow(args.rootId, "user:u1", 1, {});
      await engine.syncOnce();
      expect(transport.log.filter((entry) => entry.startsWith("fetchRoot"))).toEqual([
        "fetchRoot:x1",
        "fetchRoot:x2",
        "fetchRoot:x3",
      ]);
      for (const id of ["x1", "x2", "x3"]) {
        expect((await store.getRow("notifications", id))?.data.readAt).toBeUndefined();
      }
    });

    it("rejects an item an older build queued, with no read of the server", async () => {
      const { store, transport, engine } = await ready();
      await store.enqueue(pending("o1", "team:A", 1, { issueId: "i1" }));
      refuse(transport);
      await engine.syncOnce();
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
      expect(transport.log.filter((entry) => entry.startsWith("fetchRoot"))).toEqual([]);
    });
  });

  describe("two queued edits on one row", () => {
    it("scrubs the refused edit at once and sends the next one without it", async () => {
      const { store, transport, engine } = await ready();
      const issue = localRow("issues", "i1", "team:A", 3, { title: "Old", priority: 0 });
      await store.applyBatch({ upserts: [issue], deletes: [] });
      const first = { ...issue, data: { ...issue.data, title: "bad" } };
      await engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { title: "bad" } },
        scopeKey: "team:A",
        operationId: "o1",
        optimistic: first,
      });
      await engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { priority: 4 } },
        scopeKey: "team:A",
        operationId: "o2",
        optimistic: { ...first, data: { ...first.data, priority: 4 } },
      });
      transport.onCall = (_fn, args) => {
        if (args.operationId === "o1") throw new TransportError("VALIDATION", "Title is not valid");
        return null;
      };
      transport.onFetchRoot = () => serveRow("i1", "team:A", 3, { title: "Old", priority: 0 });
      // Once the second edit is accepted, the server answers with its partial patch at rev 4: it is
      // merged over the local row, so a refused title still there would stay for good.
      transport.onPull = ({ cursors }) => ({
        kind: "ok",
        accessVersion: 1,
        scopes: [
          {
            scopeKey: "team:A",
            hasMore: false,
            ops:
              (cursors["team:A"] ?? 0) < 2 &&
              transport.calls.some((call) => call.args.operationId === "o2")
                ? [op({ seq: 2, rootId: "i1", entityId: "i1", rootRev: 4, patch: { priority: 4 } })]
                : [],
          },
        ],
      });

      await engine.syncOnce();

      const sent = transport.calls.filter((call) => call.args.operationId === "o2");
      expect(sent).toHaveLength(1);
      expect(sent[0]?.args.patch).toEqual({ priority: 4 });
      const row = await store.getRow("issues", "i1");
      expect(row).toMatchObject({ rev: 4, data: { title: "Old", priority: 4 } });
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
      expect(await store.listOutbox()).toEqual([]);
    });
  });

  describe("when the server cannot be read", () => {
    async function refusedUpdate() {
      const harness = await ready();
      const issue = localRow("issues", "i1", "team:A", 3, { title: "Old" });
      await harness.store.applyBatch({ upserts: [issue], deletes: [] });
      await harness.engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { title: "Bad" } },
        scopeKey: "team:A",
        operationId: "o1",
        optimistic: { ...issue, data: { ...issue.data, title: "Bad" } },
      });
      refuse(harness.transport);
      return harness;
    }
    const failRead = (transport: FakeTransport, code: string) => {
      transport.onFetchRoot = () => {
        throw new TransportError(code, `${code} happened`);
      };
    };

    it.each(["OFFLINE", "UNAUTHENTICATED", "MEMBER_REVOKED", "RATE_LIMITED"])(
      "%s leaves the item queued, its row as it was, and ends the round",
      async (code) => {
        const { store, transport, engine } = await refusedUpdate();
        failRead(transport, code);
        await engine.syncOnce();
        expect((await store.listOutbox()).map((item) => item.operationId)).toEqual(["o1"]);
        expect(await store.listRejected()).toEqual([]);
        expect((await store.getRow("issues", "i1"))?.data.title).toBe("Bad");
        expect(engine.getStatus().state).not.toBe("idle");
      },
    );

    it("repairs and rejects on the next round once the server answers", async () => {
      const { store, transport, engine } = await refusedUpdate();
      failRead(transport, "OFFLINE");
      await engine.syncOnce();
      transport.onFetchRoot = () => serveRow("i1", "team:A", 3, { title: "Old" });
      await engine.syncOnce();
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Old");
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("an offline read keeps the pulled operations, a revoked member does not apply them", async () => {
      for (const [code, applied] of [
        ["OFFLINE", true],
        ["MEMBER_REVOKED", false],
      ] as const) {
        const { store, transport, engine } = await refusedUpdate();
        await store.applyBatch({ upserts: [localRow("issues", "i2", "team:A", 1)], deletes: [] });
        transport.onPull = () => ({
          kind: "ok",
          accessVersion: 1,
          scopes: [
            {
              scopeKey: "team:A",
              hasMore: false,
              ops: [
                op({ seq: 2, rootId: "i2", entityId: "i2", rootRev: 2, patch: { title: "T" } }),
              ],
            },
          ],
        });
        failRead(transport, code);
        await engine.syncOnce();
        const title = (await store.getRow("issues", "i2"))?.data.title;
        expect(title === "T", code).toBe(applied);
      }
    });

    it("INTERNAL counts an attempt only when spaced by the backoff, and rejects at the cap without a repair", async () => {
      const { store, transport, engine, clock } = await refusedUpdate();
      failRead(transport, "INTERNAL");
      await engine.syncOnce();
      expect((await store.listOutbox())[0]?.attempts).toBe(1);
      // Rounds a burst of writes starts do not count again.
      await engine.syncOnce();
      expect((await store.listOutbox())[0]?.attempts).toBe(1);
      for (let attempt = 2; attempt <= 5; attempt += 1) {
        clock.value += 30_000;
        await engine.syncOnce();
        expect((await store.listOutbox())[0]?.attempts).toBe(attempt);
        expect(await store.listRejected()).toEqual([]);
      }
      clock.value += 30_000;
      await engine.syncOnce();
      expect(await store.listOutbox()).toEqual([]);
      const [rejected] = await store.listRejected();
      expect(rejected).toMatchObject({ operationId: "o1", code: "FORBIDDEN" });
      // Not repaired: the root could never be read.
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Bad");
    });

    it("any other read error rejects the item without holding the queue", async () => {
      const { store, transport, engine } = await refusedUpdate();
      failRead(transport, "VALIDATION");
      await engine.syncOnce();
      expect(await store.listOutbox()).toEqual([]);
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("at the INTERNAL cap the roots already read are still repaired", async () => {
      const { store, transport, engine, clock } = await ready({ "user:u1": 1 });
      await store.applyBatch({
        upserts: ["x1", "x2"].map((id) =>
          localRow("notifications", id, "user:u1", 1, { readAt: 5 }),
        ),
        deletes: [],
      });
      await engine.write({
        fn: "notifications:markAllRead",
        args: { workspaceId: "w1", notificationIds: ["x1", "x2"] },
        scopeKey: "user:u1",
        operationId: "o1",
      });
      refuse(transport);
      transport.onFetchRoot = (args) => {
        if (args.rootId === "x2") throw new TransportError("INTERNAL", "unreadable");
        return serveRow("x1", "user:u1", 1);
      };
      for (let round = 0; round < 6; round += 1) {
        await engine.syncOnce();
        clock.value += 30_000;
      }
      expect(await store.listOutbox()).toEqual([]);
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
      expect((await store.getRow("notifications", "x1"))?.data.readAt).toBeUndefined();
      // The root that could not be read keeps what it had.
      expect((await store.getRow("notifications", "x2"))?.data.readAt).toBe(5);
    });

    it("a read that loses access once is repeated after the reconcile, and repairs the row", async () => {
      const { store, transport, engine } = await refusedUpdate();
      let reads = 0;
      transport.onFetchRoot = () => {
        reads += 1;
        if (reads === 1) throw new TransportError("ACCESS_LOST", "stale");
        return serveRow("i1", "team:A", 3, { title: "Old" });
      };
      await engine.syncOnce();
      expect(reads).toBe(2);
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Old");
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("a read that keeps losing access counts attempts, so the refused item does not stay for good", async () => {
      const { store, transport, engine } = await refusedUpdate();
      failRead(transport, "ACCESS_LOST");
      await engine.syncOnce();
      expect(await store.listOutbox()).toEqual([]);
      expect((await store.listRejected())[0]).toMatchObject({ code: "FORBIDDEN" });
    });

    it("an item at its ACCESS_LOST cap is rejected even when the read fails the same way", async () => {
      const { store, transport, engine } = await refusedUpdate();
      transport.onCall = () => {
        throw new TransportError("ACCESS_LOST", "gone");
      };
      failRead(transport, "ACCESS_LOST");
      for (let round = 0; round < 6; round += 1) await engine.syncOnce();
      expect(await store.listOutbox()).toEqual([]);
      expect((await store.listRejected())[0]).toMatchObject({ code: "ACCESS_LOST" });
    });
  });

  describe("a busy writer", () => {
    /** A store that, on the first reads of an issue, lets another write change a row in between. */
    function interfering(times: number) {
      const inner = open();
      let left = times;
      let n = 0;
      const store = new Proxy(inner, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            const result = (await value.apply(target, args)) as unknown;
            const keys = args[0] as { table: string }[] | undefined;
            if (key === "getRows" && keys?.some(({ table }) => table === "issues") && left > 0) {
              left -= 1;
              n += 1;
              await target.applyBatch({
                upserts: [localRow("labels", `l${n}`, "team:A", 1)],
                deletes: [],
              });
            }
            return result;
          };
        },
      });
      return store;
    }

    async function refusedWith(store: ILocalStore) {
      const harness = setup(1000, { store });
      await warmCurrent(store, 1, { "team:A": 1 });
      harness.transport.onPull = () => emptyPull(1, ["team:A"]);
      const issue = localRow("issues", "i1", "team:A", 3, { title: "Old" });
      await store.applyBatch({ upserts: [issue], deletes: [] });
      await harness.engine.write({
        fn: "issues:updateIssue",
        args: { workspaceId: "w1", issueId: "i1", patch: { title: "Bad" } },
        scopeKey: "team:A",
        operationId: "o1",
        optimistic: { ...issue, data: { ...issue.data, title: "Bad" } },
      });
      refuse(harness.transport);
      harness.transport.onFetchRoot = () => serveRow("i1", "team:A", 3, { title: "Old" });
      return harness;
    }

    it("reads again and repairs when a write lands between the read and the write", async () => {
      const store = interfering(2);
      const { engine } = await refusedWith(store);
      await engine.syncOnce();
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Old");
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("keeps the item queued and ends the round when the writer never lets go", async () => {
      const store = interfering(100);
      const { engine } = await refusedWith(store);
      await engine.syncOnce();
      expect((await store.listOutbox()).map((item) => item.operationId)).toEqual(["o1"]);
      expect(await store.listRejected()).toEqual([]);
      expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    });
  });

  describe("views:moveView into a scope the member loses", () => {
    it("queues a hydration of the view in a scope that remains, and restores it", async () => {
      const { store, transport, engine } = await ready({ "team:A": 1, "team:B": 1 });
      const view = localRow("views", "v1", "team:A", 2, { name: "Mine" });
      await store.applyBatch({ upserts: [view], deletes: [] });
      await engine.write({
        fn: "views:moveView",
        args: { workspaceId: "w1", viewId: "v1", toScopeKey: "team:B" },
        scopeKey: "team:B",
        operationId: "o1",
        optimistic: { ...view, scopeKey: "team:B", data: { ...view.data, scopeKey: "team:B" } },
      });
      transport.onPull = ({ clientAccessVersion }) =>
        clientAccessVersion === 2
          ? emptyPull(2, ["team:A"])
          : { kind: "reconcile", accessVersion: 2, scopes: ["team:A"] };
      transport.onFetchRoot = () => serveRow("v1", "team:A", 2, { name: "Mine" });

      await engine.syncOnce();

      expect(transport.log).toContain("fetchRoot:v1");
      expect(await store.listPendingHydration()).toEqual([]);
      expect(await store.getRow("views", "v1")).toMatchObject({ scopeKey: "team:A", rev: 2 });
      expect((await store.listRejected()).map((item) => item.operationId)).toEqual(["o1"]);
    });

    it("keeps the hydration owed when the purge is interrupted", async () => {
      const inner = open();
      let failPurge = false;
      const store = new Proxy(inner, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return async (...args: unknown[]) => {
            if (key === "purgeScope" && failPurge) throw new Error("interrupted");
            return (await value.apply(target, args)) as unknown;
          };
        },
      });
      const { transport, engine } = setup(1000, { store });
      await warmCurrent(store, 1, { "team:A": 1, "team:B": 1 });
      await store.applyBatch({
        upserts: [localRow("views", "v1", "team:A", 2)],
        deletes: [],
      });
      await engine.write({
        fn: "views:moveView",
        args: { workspaceId: "w1", viewId: "v1", toScopeKey: "team:B" },
        scopeKey: "team:B",
        operationId: "o1",
        optimistic: localRow("views", "v1", "team:B", 2),
      });
      transport.onPull = () => ({ kind: "reconcile", accessVersion: 2, scopes: ["team:A"] });
      failPurge = true;
      await engine.syncOnce();
      // The purge never ran, so the item is still queued; once the move item is gone from the
      // queue nothing could name the view again, so the hydration is already owed.
      expect(await store.listPendingHydration()).toEqual([{ rootKind: "view", rootId: "v1" }]);
    });

    it("leaves the view out when its own scope is lost too", async () => {
      const { store, transport, engine } = await ready({ "team:A": 1, "team:B": 1, ws: 1 });
      await engine.write({
        fn: "views:moveView",
        args: { workspaceId: "w1", viewId: "v1", toScopeKey: "team:B" },
        scopeKey: "team:B",
        operationId: "o1",
        optimistic: localRow("views", "v1", "team:B", 2),
      });
      transport.onPull = ({ clientAccessVersion }) =>
        clientAccessVersion === 2
          ? emptyPull(2, ["ws"])
          : { kind: "reconcile", accessVersion: 2, scopes: ["ws"] };
      transport.onFetchRoot = () => serveRow("v1", "team:A", 2);
      await engine.syncOnce();
      expect(await store.getRow("views", "v1")).toBeNull();
      expect(await store.listPendingHydration()).toEqual([]);
    });
  });
});

describe("OutboxFn is closed", () => {
  it("rejects a function no caller queues at compile time", async () => {
    const { engine, store } = setup();
    // @ts-expect-error `issues:update` is not an OutboxFn: a new queued mutation must be added to it.
    await engine.write({ fn: "issues:update", args: {}, scopeKey: "ws" });
    // The runtime part is only that the call does not throw: the check is the line above.
    expect(await store.listOutbox()).toHaveLength(1);
  });
});
