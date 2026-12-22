import { describe, expect, it } from "vitest";
import type { FeedOp, LocalBatch, LocalRow, SyncPullResult } from "@rumik/domain/repositories";
import { applyOp } from "../apply";
import {
  TransportError,
  emptyPull,
  localRow,
  op,
  pending,
  setup,
  warm,
  warmCurrent,
  type FakeTransport,
} from "./helpers";

/** A server that knows `scopes` at `version`: stale access versions get a reconcile. */
function serveAccess(transport: FakeTransport, version: number, scopes: string[]) {
  transport.onPull = ({ clientAccessVersion }): SyncPullResult =>
    clientAccessVersion === version
      ? emptyPull(version, scopes)
      : { kind: "reconcile", accessVersion: version, scopes };
}

describe("syncEngine apply rules", () => {
  type Case = {
    name: string;
    existing: LocalRow | null;
    op: FeedOp;
    expected: {
      upsert?: Partial<LocalRow>;
      data?: Record<string, unknown>;
      absentKeys?: string[];
      noUpsert?: true;
      deleted?: boolean;
      hydrate?: boolean;
      unknown?: boolean;
      cursor: { scopeKey: string; seq: number };
    };
  };
  const cursorA = (seq: number) => ({ scopeKey: "team:A", seq });
  const issue = (rev: number, data: Record<string, unknown> = {}) =>
    localRow("issues", "i1", "team:A", rev, data);

  const cases: Case[] = [
    {
      name: "pointer is handled before the ENTITY_TABLES lookup: no row, not unknown",
      existing: null,
      op: op({
        seq: 4,
        kind: "pointer",
        entityKind: "body",
        entityId: "i1",
        patch: { child: "body", headRev: 4 },
      }),
      expected: { noUpsert: true, cursor: cursorA(4) },
    },
    {
      name: "a body entity kind is not in ENTITY_TABLES: cursor only, counted as unknown",
      existing: null,
      op: op({ seq: 5, kind: "create", entityKind: "body", entityId: "b1" }),
      expected: { noUpsert: true, unknown: true, cursor: cursorA(5) },
    },
    {
      name: "an unknown entity kind is skipped and counted",
      existing: null,
      op: op({ seq: 6, kind: "create", entityKind: "mystery", entityId: "x1" }),
      expected: { noUpsert: true, unknown: true, cursor: cursorA(6) },
    },
    {
      name: "update with rootRev equal to the local rev is skipped",
      existing: issue(5, { title: "A" }),
      op: op({ seq: 7, kind: "update", rootRev: 5, patch: { title: "B" } }),
      expected: { noUpsert: true, cursor: cursorA(7) },
    },
    {
      name: "update with a lower rootRev is skipped",
      existing: issue(5, { title: "A" }),
      op: op({ seq: 8, kind: "update", rootRev: 4, patch: { title: "B" } }),
      expected: { noUpsert: true, cursor: cursorA(8) },
    },
    {
      name: "create with a local rev at or above rootRev is skipped",
      existing: issue(2),
      op: op({ seq: 9, kind: "create", rootRev: 2, patch: { title: "B" } }),
      expected: { noUpsert: true, cursor: cursorA(9) },
    },
    {
      name: "create with no local row upserts the patch at rootRev in the op scope",
      existing: null,
      op: op({
        seq: 10,
        kind: "create",
        rootRev: 1,
        scopeKey: "team:A",
        patch: { id: "i1", title: "New" },
      }),
      expected: {
        upsert: { table: "issues", id: "i1", scopeKey: "team:A", rev: 1 },
        data: { id: "i1", title: "New" },
        cursor: cursorA(10),
      },
    },
    {
      name: "enter over an older local rev upserts at the new rev",
      existing: issue(3, { title: "Old" }),
      op: op({
        seq: 11,
        kind: "enter",
        scopeKey: "team:A",
        fromScopeKey: "team:X",
        rootRev: 4,
        patch: { id: "i1", title: "Entered" },
      }),
      expected: {
        upsert: { rev: 4, scopeKey: "team:A" },
        data: { id: "i1", title: "Entered" },
        cursor: cursorA(11),
      },
    },
    {
      name: "a non-root create over an existing row upserts and keeps its rev",
      existing: localRow("changesetOps", "c-op1", "user:u1", 0),
      op: op({
        seq: 12,
        kind: "create",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "c-op1",
        rootRev: 2,
        patch: { id: "c-op1", n: 1 },
      }),
      expected: {
        upsert: { table: "changesetOps", rev: 0 },
        data: { id: "c-op1", n: 1 },
        cursor: { scopeKey: "user:u1", seq: 12 },
      },
    },
    {
      name: "a non-root create with no row upserts with rev 0, whatever the rootRev",
      existing: null,
      op: op({
        seq: 13,
        kind: "create",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "c-op2",
        rootRev: 7,
        patch: { id: "c-op2" },
      }),
      expected: {
        upsert: { table: "changesetOps", id: "c-op2", rev: 0 },
        cursor: { scopeKey: "user:u1", seq: 13 },
      },
    },
    {
      name: "update over an older rev merges the patch and takes rootRev",
      existing: issue(2, { title: "A", status: "todo" }),
      op: op({ seq: 14, kind: "update", rootRev: 3, patch: { title: "B" } }),
      expected: {
        upsert: { rev: 3 },
        data: { id: "i1", scopeKey: "team:A", rev: 3, title: "B", status: "todo" },
        cursor: cursorA(14),
      },
    },
    {
      name: "archive merges archivedAt and takes rootRev",
      existing: issue(2, { title: "A" }),
      op: op({ seq: 15, kind: "archive", rootRev: 3, patch: { archivedAt: 99 } }),
      expected: {
        upsert: { rev: 3 },
        data: { id: "i1", scopeKey: "team:A", rev: 3, title: "A", archivedAt: 99 },
        cursor: cursorA(15),
      },
    },
    {
      name: "update for a row this client does not hold asks for hydration",
      existing: null,
      op: op({ seq: 16, kind: "update", rootRev: 3, patch: { title: "B" } }),
      expected: { noUpsert: true, hydrate: true, cursor: cursorA(16) },
    },
    {
      name: "exit deletes a row that is still in the old scope",
      existing: issue(3),
      op: op({ seq: 17, kind: "exit", scopeKey: "team:A", fromScopeKey: "team:A", rootRev: 4 }),
      expected: { noUpsert: true, deleted: true, cursor: cursorA(17) },
    },
    {
      name: "exit keeps a row that already moved to another scope",
      existing: localRow("issues", "i1", "team:B", 4),
      op: op({ seq: 18, kind: "exit", scopeKey: "team:A", fromScopeKey: "team:A", rootRev: 4 }),
      expected: { noUpsert: true, deleted: false, cursor: cursorA(18) },
    },
    {
      name: "exit with no local row deletes nothing",
      existing: null,
      op: op({ seq: 19, kind: "exit", scopeKey: "team:A", fromScopeKey: "team:A", rootRev: 4 }),
      expected: { noUpsert: true, deleted: false, cursor: cursorA(19) },
    },
    {
      name: "a non-root update merges and keeps the child's rev",
      existing: localRow("changesetOps", "c-op1", "user:u1", 0, { n: 1 }),
      op: op({
        seq: 22,
        kind: "update",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "c-op1",
        rootRev: 3,
        patch: { n: 2 },
      }),
      expected: {
        upsert: { table: "changesetOps", rev: 0 },
        data: { n: 2 },
        cursor: { scopeKey: "user:u1", seq: 22 },
      },
    },
    {
      name: "exit judges the row by fromScopeKey, not by the feed's scopeKey",
      existing: issue(3),
      op: op({ seq: 23, kind: "exit", scopeKey: "team:X", fromScopeKey: "team:A", rootRev: 4 }),
      expected: { noUpsert: true, deleted: true, cursor: { scopeKey: "team:X", seq: 23 } },
    },
    {
      name: "exit with no fromScopeKey falls back to the feed's scopeKey",
      existing: issue(3),
      op: (({ fromScopeKey: _drop, ...rest }) => rest)(
        op({ seq: 24, kind: "exit", scopeKey: "team:A", rootRev: 4 }),
      ),
      expected: { noUpsert: true, deleted: true, cursor: cursorA(24) },
    },
    {
      name: "a null patch value clears the field",
      existing: issue(2, { title: "A", dueDate: 123 }),
      op: op({ seq: 20, kind: "update", rootRev: 3, patch: { dueDate: null } }),
      expected: {
        upsert: { rev: 3 },
        absentKeys: ["dueDate"],
        data: { title: "A" },
        cursor: cursorA(20),
      },
    },
    {
      name: "a changeset update merges the new opCount",
      existing: localRow("changesets", "c1", "user:u1", 1, { opCount: 2 }),
      op: op({
        seq: 21,
        kind: "update",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changeset",
        entityId: "c1",
        rootRev: 2,
        patch: { opCount: 3 },
      }),
      expected: {
        upsert: { table: "changesets", rev: 2 },
        data: { opCount: 3 },
        cursor: { scopeKey: "user:u1", seq: 21 },
      },
    },
    {
      name: "a root update stamps the op's createdAt on a row that has updatedAt",
      existing: issue(2, { title: "A", updatedAt: 10 }),
      op: op({ seq: 25, kind: "update", rootRev: 3, createdAt: 777, patch: { title: "B" } }),
      expected: {
        upsert: { rev: 3 },
        data: { title: "B", updatedAt: 777, rev: 3 },
        cursor: cursorA(25),
      },
    },
    {
      name: "a root update leaves updatedAt out of a row that never had one",
      existing: issue(2, { title: "A" }),
      op: op({ seq: 26, kind: "update", rootRev: 3, createdAt: 777, patch: { title: "B" } }),
      expected: { upsert: { rev: 3 }, absentKeys: ["updatedAt"], cursor: cursorA(26) },
    },
    {
      name: "create and enter drop null patch values",
      existing: null,
      op: op({
        seq: 27,
        kind: "enter",
        scopeKey: "team:A",
        fromScopeKey: "team:X",
        rootRev: 4,
        patch: { id: "i1", title: "T", dueDate: null },
      }),
      expected: {
        upsert: { rev: 4 },
        data: { id: "i1", title: "T" },
        absentKeys: ["dueDate"],
        cursor: cursorA(27),
      },
    },
    {
      name: "exit keeps a row whose rev is above the exit's",
      existing: issue(9),
      op: op({ seq: 28, kind: "exit", scopeKey: "team:A", fromScopeKey: "team:A", rootRev: 4 }),
      expected: { noUpsert: true, deleted: false, cursor: cursorA(28) },
    },
    {
      name: "an update that appends a child row keeps the row without the root's opCount and hydrates the root",
      existing: null,
      op: op({
        seq: 29,
        kind: "update",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "c-op3",
        rootRev: 5,
        patch: { id: "c-op3", n: 3, opCount: 3 },
      }),
      expected: {
        upsert: { table: "changesetOps", id: "c-op3", rev: 0, scopeKey: "user:u1" },
        data: { id: "c-op3", n: 3 },
        absentKeys: ["opCount"],
        hydrate: true,
        cursor: { scopeKey: "user:u1", seq: 29 },
      },
    },
    {
      name: "an update of an unknown child without an id in the patch only hydrates the root",
      existing: null,
      op: op({
        seq: 30,
        kind: "update",
        scopeKey: "user:u1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "c-op4",
        rootRev: 5,
        patch: { n: 4 },
      }),
      expected: { noUpsert: true, hydrate: true, cursor: { scopeKey: "user:u1", seq: 30 } },
    },
  ];

  it.each(cases)("$name", ({ existing, op: feedOp, expected }) => {
    const { batch, unknown } = applyOp(feedOp, existing);
    expect(batch.cursor).toEqual(expected.cursor);
    expect(unknown).toBe(expected.unknown ?? false);
    if (expected.noUpsert) expect(batch.upserts).toEqual([]);
    if (expected.upsert) {
      expect(batch.upserts).toHaveLength(1);
      expect(batch.upserts[0]).toMatchObject(expected.upsert);
    }
    if (expected.data) expect(batch.upserts[0]?.data).toMatchObject(expected.data);
    for (const key of expected.absentKeys ?? []) {
      expect(Object.keys(batch.upserts[0]?.data ?? {})).not.toContain(key);
    }
    const rowDeletes = batch.deletes.filter((d) => d.table !== "bodies");
    expect(rowDeletes.length).toBe(expected.deleted ? 1 : 0);
    if (expected.deleted) expect(rowDeletes[0]).toEqual({ table: "issues", id: "i1" });
    // The move rule: every enter and exit of an issue drops its local body and heads, even when
    // the row itself is kept (the stale head may belong to the other scope).
    const moved = feedOp.kind === "enter" || feedOp.kind === "exit";
    expect(batch.deletes.filter((d) => d.table === "bodies")).toEqual(
      moved ? [{ table: "bodies", id: "i1" }] : [],
    );
    expect(batch.childHeadDeletes ?? []).toEqual(moved ? ["i1"] : []);
    expect(batch.hydrate?.length ?? 0).toBe(expected.hydrate ? 1 : 0);
    if (expected.hydrate) {
      expect(batch.hydrate?.[0]).toEqual({
        rootKind: feedOp.rootKind,
        rootId: feedOp.rootId,
        scopeKey: feedOp.scopeKey,
      });
    }
  });

  it("does not mutate the existing row it merges into", () => {
    const existing = localRow("issues", "i1", "team:A", 2, { title: "A" });
    const snapshot = structuredClone(existing);
    applyOp(op({ kind: "update", rootRev: 3, patch: { title: "B" } }), existing);
    expect(existing).toEqual(snapshot);
  });
});

describe("syncEngine", () => {
  it("counts the changes already queued before the first pull answers", async () => {
    const { store, transport, engine } = setup();
    await store.enqueue(pending("w1", "team:A", 1));
    await store.enqueue(pending("w2", "team:A", 2));
    const pendingAtEachPull: number[] = [];
    transport.onPull = () => {
      pendingAtEachPull.push(engine.getStatus().pending);
      return emptyPull(0, []);
    };

    await engine.syncOnce();

    // The first pull answers before any push: the footer already counts what was restored.
    expect(pendingAtEachPull[0]).toBe(2);
  });

  it("syncEngine purges a lost scope before pushing", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 3, "team:B": 4 });
    await store.applyBatch({
      upserts: [localRow("issues", "b1", "team:B", 1), localRow("issues", "a1", "team:A", 1)],
      deletes: [],
    });
    await store.enqueue(pending("w1", "team:B", 1));
    await store.enqueue(pending("w2", "team:B", 2));
    await store.enqueue(pending("w3", "team:A", 3));
    serveAccess(transport, 2, ["ws", "team:A"]);

    await engine.syncOnce();

    expect(transport.calls.map((c) => c.args.operationId)).toEqual(["w3"]);
    expect(await store.listRows("issues", { scopeKey: "team:B" })).toEqual([]);
    expect(await store.listRows("issues", { scopeKey: "team:A" })).toHaveLength(1);
    expect(Object.keys(await store.getCursors()).sort()).toEqual(["team:A", "ws"]);
    expect(await store.getAccessState()).toEqual({ accessVersion: 2, scopes: ["ws", "team:A"] });
    const rejected = await store.listRejected();
    expect(rejected.map((r) => r.operationId)).toEqual(["w1", "w2"]);
    expect(rejected.every((r) => r.code === "ACCESS_LOST")).toBe(true);
    expect(rejected[0]?.args.title).toBe("typed text w1");
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0, rejected: 2 });
    // The purge happens before the first push.
    expect(transport.log.indexOf("call:w3")).toBeGreaterThan(transport.log.indexOf("pull"));
  });

  it("syncEngine reconcile purges rows and outbox scopes that have no cursor", async () => {
    const { store, transport, engine } = setup();
    // An interrupted bootstrap of team:B left rows, no cursor and no stored access.
    await store.applyBatch({ upserts: [localRow("issues", "b1", "team:B", 1)], deletes: [] });
    await store.enqueue(pending("w1", "team:C", 1));
    serveAccess(transport, 1, ["ws"]);

    await engine.syncOnce();

    expect(await store.listRows("issues")).toEqual([]);
    expect((await store.listRejected()).map((r) => r.operationId)).toEqual(["w1"]);
    expect(transport.calls).toEqual([]);
  });

  it("syncEngine a second reconcile in one round ends in error", async () => {
    const { store, transport, engine } = setup();
    await store.enqueue(pending("w1", "ws"));
    transport.onPull = () => ({ kind: "reconcile", accessVersion: 2, scopes: ["ws"] });
    await engine.syncOnce();
    expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    expect(transport.pulls).toHaveLength(2);
    expect(transport.bootstraps).toEqual([]);
    expect(transport.calls).toEqual([]);
  });

  it("syncEngine pull ok does not touch the access state", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 7, { ws: 1 });
    transport.onPull = () => emptyPull(9, ["ws"]);
    await engine.syncOnce();
    expect(await store.getAccessState()).toEqual({ accessVersion: 7, scopes: ["ws"] });
  });

  it("syncEngine applies pulled ops in seq order and stores the cursor", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "team:A",
          hasMore: false,
          ops: [
            op({ seq: 2, kind: "create", rootRev: 1, patch: { id: "i1", title: "One" } }),
            op({ seq: 3, kind: "update", rootRev: 2, patch: { title: "Two" } }),
            op({ seq: 4, kind: "create", entityKind: "mystery", entityId: "q" }),
          ],
        },
      ],
    });
    await engine.syncOnce();
    const row = await store.getRow("issues", "i1");
    expect(row).toMatchObject({ rev: 2, scopeKey: "team:A" });
    expect(row?.data.title).toBe("Two");
    expect((await store.getCursors())["team:A"]).toBe(4);
    expect(engine.getStatus().skippedOps).toBe(1);
  });

  it("syncEngine tells subscribers when a round ends with more to pull", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    // The server says "more" for ever but has one operation: the catch-up ends once no cursor moves.
    transport.onPull = ({ cursors }) => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "team:A",
          hasMore: true,
          ops:
            cursors["team:A"] === 1 ? [op({ seq: 2, kind: "update", rootRev: 2, patch: {} })] : [],
        },
      ],
    });
    await store.applyBatch({ upserts: [localRow("issues", "i1", "team:A", 1)], deletes: [] });
    await engine.syncOnce();
    expect(engine.getStatus().state).toBe("syncing");
    let events = 0;
    engine.subscribe(() => {
      events += 1;
    });
    // The status stays `syncing`: only the notification at the end of the round can reach readers.
    await engine.syncOnce();
    expect(engine.getStatus().state).toBe("syncing");
    expect(events).toBeGreaterThan(0);
  });

  it("syncEngine applies a scope's ops in seq order whatever order they arrive in", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "team:A",
          hasMore: false,
          ops: [
            op({ seq: 3, kind: "update", rootRev: 2, patch: { title: "Two" } }),
            op({ seq: 2, kind: "create", rootRev: 1, patch: { id: "i1", title: "One" } }),
          ],
        },
      ],
    });
    await engine.syncOnce();
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Two");
  });

  it("syncEngine keeps the optimistic row when a pulled update is older", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    await store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 5, { title: "Optimistic" })],
      deletes: [],
    });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "team:A",
          hasMore: false,
          ops: [op({ seq: 2, rootRev: 4, patch: { title: "Stale" } })],
        },
      ],
    });
    await engine.syncOnce();
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Optimistic");
    expect((await store.getCursors())["team:A"]).toBe(2);
  });

  describe("bootstrap", () => {
    it("syncEngine bootstrap pages a new scope and stores the first startSeq", async () => {
      const { store, transport, engine } = setup();
      serveAccess(transport, 1, ["ws"]);
      transport.onBootstrap = ({ page }) =>
        page === undefined
          ? {
              startSeq: 5,
              rows: [{ table: "teams", row: { id: "t1", scopeKey: "ws", rev: 2, name: "Core" } }],
              next: { tableIndex: 0, cursor: "c1" },
            }
          : {
              startSeq: 99,
              rows: [{ table: "changesetOps", row: { id: "o1", scopeKey: "ws" } }],
              next: null,
            };
      await engine.syncOnce();
      expect(await store.getRow("teams", "t1")).toMatchObject({ scopeKey: "ws", rev: 2 });
      expect(await store.getRow("changesetOps", "o1")).toMatchObject({ rev: 0 });
      expect(await store.getCursors()).toEqual({ ws: 5 });
      expect(transport.bootstraps.map((b) => b.page)).toEqual([
        undefined,
        { tableIndex: 0, cursor: "c1" },
      ]);
    });

    it("syncEngine bootstrap restarts from page one after an interruption", async () => {
      const { store, transport, engine } = setup();
      serveAccess(transport, 1, ["ws"]);
      let attempt = 0;
      transport.onBootstrap = ({ page }) => {
        if (page === undefined) {
          return {
            startSeq: attempt === 0 ? 5 : 8,
            rows: [{ table: "teams", row: { id: "t1", scopeKey: "ws", rev: 1 } }],
            next: { tableIndex: 0, cursor: "c1" },
          };
        }
        attempt += 1;
        if (attempt === 1) throw new TransportError("OFFLINE", "lost connection");
        return { startSeq: 8, rows: [], next: null };
      };
      await engine.syncOnce();
      expect(engine.getStatus().state).toBe("offline");
      expect(await store.getCursors()).toEqual({});
      expect(await store.getRow("teams", "t1")).not.toBeNull();

      await engine.syncOnce();
      expect(engine.getStatus().state).toBe("idle");
      expect(await store.getCursors()).toEqual({ ws: 8 });
      expect(transport.bootstraps.filter((b) => b.page === undefined)).toHaveLength(2);
    });

    it("syncEngine bootstraps a scope the access state lists and then continues from startSeq", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      await store.setAccessState({ accessVersion: 1, scopes: ["ws", "team:A"] });
      let pulled = 0;
      transport.onPull = () => {
        pulled += 1;
        return {
          kind: "ok",
          accessVersion: 1,
          scopes: [
            { scopeKey: "ws", ops: [], hasMore: false },
            pulled === 1
              ? { scopeKey: "team:A", ops: [], hasMore: false, needsBootstrap: true }
              : { scopeKey: "team:A", ops: [], hasMore: false },
          ],
        };
      };
      transport.onBootstrap = () => ({
        startSeq: 10,
        rows: [{ table: "issues", row: { id: "i1", scopeKey: "team:A", rev: 3, title: "Boot" } }],
        next: null,
      });
      await engine.syncOnce();
      expect((await store.getCursors())["team:A"]).toBe(10);
      expect((await store.getRow("issues", "i1"))?.rev).toBe(3);
      // The bootstrap's cursor made the next pull of the same call continue from startSeq.
      expect(transport.pulls.at(-1)?.cursors["team:A"]).toBe(10);
    });

    it("syncEngine drops pulled ops of a scope it bootstrapped this round", async () => {
      const { store, transport, engine } = setup();
      await store.setAccessState({ accessVersion: 1, scopes: ["team:A"] });
      let pulled = 0;
      transport.onPull = () => {
        pulled += 1;
        return {
          kind: "ok",
          accessVersion: 1,
          scopes: [
            pulled === 1
              ? {
                  scopeKey: "team:A",
                  hasMore: false,
                  needsBootstrap: true,
                  // A server never sends ops with needsBootstrap; the engine must still ignore them.
                  ops: [
                    op({ seq: 3, kind: "create", rootRev: 9, patch: { id: "i1", title: "Stale" } }),
                  ],
                }
              : { scopeKey: "team:A", ops: [], hasMore: false },
          ],
        };
      };
      transport.onBootstrap = () => ({ startSeq: 10, rows: [], next: null });
      await engine.syncOnce();
      expect(await store.getRow("issues", "i1")).toBeNull();
    });
  });

  it("syncEngine hydrate gone deletes", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    await store.applyBatch({ upserts: [localRow("issues", "i1", "team:A", 1)], deletes: [] });
    await store.applyBatch({
      upserts: [],
      deletes: [],
      hydrate: [{ rootKind: "issue", rootId: "i1", scopeKey: "team:A" }],
    });
    transport.onFetchRoot = () => ({ kind: "gone" });
    transport.onPull = () => emptyPull(1, ["team:A"]);
    await engine.syncOnce();
    expect(await store.getRow("issues", "i1")).toBeNull();
    expect(await store.listPendingHydration()).toEqual([]);
  });

  it("syncEngine hydrate ok upserts the fetched row", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [
        {
          scopeKey: "team:A",
          hasMore: false,
          ops: [op({ seq: 2, rootRev: 4, patch: { title: "B" } })],
        },
      ],
    });
    transport.onFetchRoot = () => ({
      kind: "ok",
      asOfSeq: 2,
      row: { id: "i1", scopeKey: "team:A", rev: 4, title: "Fetched" },
    });
    await engine.syncOnce();
    expect(await store.getRow("issues", "i1")).toMatchObject({ rev: 4, scopeKey: "team:A" });
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Fetched");
    expect(await store.listPendingHydration()).toEqual([]);
  });

  it("syncEngine hydrate does not store a root from a scope the client does not hold", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    await store.applyBatch({
      upserts: [],
      deletes: [],
      hydrate: [{ rootKind: "issue", rootId: "i1", scopeKey: "team:A" }],
    });
    transport.onPull = () => emptyPull(1, ["team:A"]);
    // An admin's fetchRoot reads every team, including one this client is not in.
    transport.onFetchRoot = () => ({
      kind: "ok",
      asOfSeq: 2,
      row: { id: "i1", scopeKey: "team:B", rev: 4, title: "Elsewhere" },
    });
    await engine.syncOnce();
    expect(await store.getRow("issues", "i1")).toBeNull();
    expect(await store.listPendingHydration()).toEqual([]);
  });

  it("syncEngine hydrate keeps a newer local row", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 1 });
    await store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 6, { title: "Local" })],
      deletes: [],
      hydrate: [{ rootKind: "issue", rootId: "i1", scopeKey: "team:A" }],
    });
    transport.onPull = () => emptyPull(1, ["team:A"]);
    transport.onFetchRoot = () => ({
      kind: "ok",
      asOfSeq: 2,
      row: { id: "i1", scopeKey: "team:A", rev: 4, title: "Older" },
    });
    await engine.syncOnce();
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("Local");
    expect(await store.listPendingHydration()).toEqual([]);
  });

  describe("offline", () => {
    it("syncEngine offline keeps the outbox when the transport is offline", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      await store.enqueue(pending("w1", "ws"));
      transport.online = false;
      await engine.syncOnce();
      expect(engine.getStatus()).toMatchObject({ state: "offline", pending: 1 });
      expect(transport.log).toEqual([]);
      expect(await store.listOutbox()).toHaveLength(1);
    });

    it("syncEngine offline keeps the outbox when a pull is offline", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      await store.enqueue(pending("w1", "ws"));
      transport.onPull = () => {
        throw new TransportError("OFFLINE", "x");
      };
      await engine.syncOnce();
      expect(engine.getStatus().state).toBe("offline");
      expect(await store.listOutbox()).toHaveLength(1);
    });

    it("syncEngine offline mid-push keeps the unsent items", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      for (const [i, id] of ["w1", "w2", "w3", "w4"].entries()) {
        await store.enqueue(pending(id, "ws", i + 1));
      }
      transport.onPull = () => emptyPull(1, ["ws"]);
      transport.onCall = (_fn, args) => {
        if (args.operationId === "w3") throw new TransportError("OFFLINE", "x");
        return null;
      };
      await engine.syncOnce();
      expect(engine.getStatus()).toMatchObject({ state: "offline", pending: 2 });
      expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["w3", "w4"]);
      expect(transport.calls.map((c) => c.args.operationId)).toEqual(["w1", "w2", "w3"]);
    });
  });

  it("syncEngine rejected keeps the text", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 1 });
    for (const [i, id] of ["w1", "w2", "w3"].entries())
      await store.enqueue(pending(id, "ws", i + 1));
    transport.onPull = () => emptyPull(1, ["ws"]);
    transport.onCall = (_fn, args) => {
      if (args.operationId === "w2") throw new TransportError("VALIDATION", "Title is too long");
      return null;
    };
    await engine.syncOnce();
    expect(transport.calls.map((c) => c.args.operationId)).toEqual(["w1", "w2", "w3"]);
    const rejected = await store.listRejected();
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      operationId: "w2",
      code: "VALIDATION",
      message: "Title is too long",
      rejectedAt: 1000,
    });
    expect(rejected[0]?.args.title).toBe("typed text w2");
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0, rejected: 1 });
  });

  describe("syncEngine error codes", () => {
    const failPull = (code: string) => (transport: FakeTransport) => {
      transport.onPull = () => {
        throw new TransportError(code, `${code} happened`);
      };
    };

    it.each(["UNAUTHENTICATED", "INTERNAL", "MEMBER_REVOKED", "FORBIDDEN"])(
      "a pull that fails with %s ends the round in error",
      async (code) => {
        const { store, transport, engine } = setup();
        await warm(store, 1, { ws: 1 });
        failPull(code)(transport);
        engine.start();
        await engine.syncOnce();
        expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: code });
        // Only UNAUTHENTICATED stops the engine; the others retry on the next trigger.
        expect(transport.unwatched).toBe(code === "UNAUTHENTICATED" ? 1 : 0);
      },
    );

    it("a pull that fails with ACCESS_LOST sets the access version to 0", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 4, { ws: 1 });
      failPull("ACCESS_LOST")(transport);
      await engine.syncOnce();
      expect(await store.getAccessState()).toEqual({ accessVersion: 0, scopes: ["ws"] });
      expect(engine.getStatus().state).not.toBe("idle");
    });

    it("a bootstrap that fails with a server code ends the round in error", async () => {
      const { transport, engine } = setup();
      serveAccess(transport, 1, ["ws"]);
      transport.onBootstrap = () => {
        throw new TransportError("VALIDATION", "Invalid cursor");
      };
      await engine.syncOnce();
      expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "VALIDATION" });
    });

    it("a bootstrap that fails with ACCESS_LOST sets the access version to 0", async () => {
      const { store, transport, engine } = setup();
      serveAccess(transport, 1, ["ws"]);
      transport.onBootstrap = () => {
        throw new TransportError("ACCESS_LOST", "gone");
      };
      await engine.syncOnce();
      expect((await store.getAccessState())?.accessVersion).toBe(0);
    });

    it("a fetchRoot that fails ends the round in error", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      await store.applyBatch({
        upserts: [],
        deletes: [],
        hydrate: [{ rootKind: "issue", rootId: "i1", scopeKey: "ws" }],
      });
      transport.onPull = () => emptyPull(1, ["ws"]);
      transport.onFetchRoot = () => {
        throw new TransportError("INTERNAL", "boom");
      };
      await engine.syncOnce();
      expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
      expect(await store.listPendingHydration()).toHaveLength(1);
    });

    it("a thrown value that is not a TransportError becomes INTERNAL", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      transport.onPull = () => {
        throw new Error("plain failure");
      };
      await engine.syncOnce();
      expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    });

    it("clears errorCode after a clean round", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      failPull("INTERNAL")(transport);
      await engine.syncOnce();
      expect(engine.getStatus().errorCode).toBe("INTERNAL");
      transport.onPull = () => emptyPull(1, ["ws"]);
      await engine.syncOnce();
      expect(engine.getStatus().state).toBe("idle");
      expect(engine.getStatus().errorCode).toBeUndefined();
    });

    describe("on push", () => {
      async function pushWith(code: string) {
        const { store, transport, engine } = setup();
        await warm(store, 3, { ws: 1 });
        await store.enqueue(pending("w1", "ws", 1));
        await store.enqueue(pending("w2", "ws", 2));
        transport.onPull = () => emptyPull(3, ["ws"]);
        transport.onCall = () => {
          throw new TransportError(code, `${code} on push`);
        };
        engine.start();
        await engine.syncOnce();
        return { store, transport, engine };
      }

      it("UNAUTHENTICATED keeps the item, errors and stops", async () => {
        const { store, transport, engine } = await pushWith("UNAUTHENTICATED");
        expect(engine.getStatus()).toMatchObject({
          state: "error",
          errorCode: "UNAUTHENTICATED",
          pending: 2,
        });
        expect(transport.calls).toHaveLength(1);
        expect(transport.unwatched).toBe(1);
        expect(await store.listRejected()).toEqual([]);
      });

      it("ACCESS_LOST retries twice at once, rejects the item on its third attempt and reports the error", async () => {
        const { store, transport, engine } = await pushWith("ACCESS_LOST");
        // One round plus two immediate retries, each failing on the first item.
        expect(transport.calls).toHaveLength(3);
        expect((await store.getAccessState())?.accessVersion).toBe(0);
        expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "ACCESS_LOST" });
        const rejected = await store.listRejected();
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({ code: "ACCESS_LOST", operationId: "w1", attempts: 3 });
        expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["w2"]);
        // Not stopped: the next trigger tries again.
        expect(transport.unwatched).toBe(0);
      });

      it("ACCESS_LOST that clears after one retry ends idle with the item sent", async () => {
        const { store, transport, engine } = setup();
        await warm(store, 3, { ws: 1 });
        await store.enqueue(pending("w1", "ws", 1));
        transport.onPull = () => emptyPull(3, ["ws"]);
        let failures = 1;
        transport.onCall = () => {
          if (failures-- > 0) throw new TransportError("ACCESS_LOST", "stale");
          return null;
        };
        await engine.syncOnce();
        expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
        expect(await store.listOutbox()).toEqual([]);
        expect(await store.listRejected()).toEqual([]);
      });

      it("each new sync gets its own ACCESS_LOST retries", async () => {
        const { store, transport, engine } = setup();
        await warm(store, 3, { ws: 1 });
        await store.enqueue(pending("w1", "ws", 1));
        transport.onPull = () => emptyPull(3, ["ws"]);
        let failures = 2;
        transport.onCall = () => {
          if (failures-- > 0) throw new TransportError("ACCESS_LOST", "stale");
          return null;
        };
        // Exhaust the retries of the first drain with a pull that always loses access.
        const okPull = transport.onPull;
        transport.onPull = () => {
          throw new TransportError("ACCESS_LOST", "gone");
        };
        await engine.syncOnce();
        expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "ACCESS_LOST" });
        transport.onPull = okPull;
        await engine.syncOnce();
        expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
      });

      it("MEMBER_REVOKED keeps the item, errors and stops", async () => {
        const { store, transport, engine } = await pushWith("MEMBER_REVOKED");
        expect(engine.getStatus()).toMatchObject({
          state: "error",
          errorCode: "MEMBER_REVOKED",
          pending: 2,
        });
        expect(transport.unwatched).toBe(1);
        expect(await store.listOutbox()).toHaveLength(2);
        expect(await store.listRejected()).toEqual([]);
      });

      it("any other code rejects the item and goes on to the next", async () => {
        const { store, transport } = await pushWith("CONFLICT");
        expect(transport.calls).toHaveLength(2);
        expect((await store.listRejected()).map((r) => r.code)).toEqual(["CONFLICT", "CONFLICT"]);
        expect(await store.listOutbox()).toEqual([]);
      });
    });
  });

  it("syncEngine poison item rejects after six INTERNAL failures", async () => {
    const { store, transport, engine, clock } = setup();
    await warm(store, 1, { ws: 1 });
    await store.enqueue(pending("w1", "ws", 1));
    await store.enqueue(pending("w2", "ws", 2));
    transport.onPull = () => emptyPull(1, ["ws"]);
    transport.onCall = (_fn, args) => {
      if (args.operationId === "w1") throw new TransportError("INTERNAL", "server crashed");
      return null;
    };

    await engine.syncOnce();
    expect((await store.listOutbox()).map((i) => [i.operationId, i.attempts])).toEqual([
      ["w1", 1],
      ["w2", 0],
    ]);
    expect(engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    expect(transport.calls).toHaveLength(1);

    // Past the longest backoff step, so every failure counts.
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      clock.value += 30_000;
      await engine.syncOnce();
      expect((await store.listOutbox())[0]?.attempts).toBe(attempt);
      expect(await store.listRejected()).toEqual([]);
    }

    clock.value += 30_000;
    await engine.syncOnce();
    expect(await store.listRejected()).toHaveLength(1);
    expect((await store.listRejected())[0]).toMatchObject({ operationId: "w1", code: "INTERNAL" });
    expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["w2"]);
    expect(engine.getStatus().rejected).toBe(1);

    await engine.syncOnce();
    expect(await store.listOutbox()).toEqual([]);
    expect(engine.getStatus().state).toBe("idle");
  });

  it("syncEngine idle waits for the round in flight and never starts one", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 1 });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    transport.onPull = async () => {
      await gate;
      return emptyPull(1, ["ws"]);
    };
    await engine.idle();
    expect(transport.pulls).toHaveLength(0);
    const round = engine.syncOnce();
    let idled = false;
    void engine.idle().then(() => {
      idled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(idled).toBe(false);
    release();
    await round;
    await engine.idle();
    expect(idled).toBe(true);
  });

  describe("rounds", () => {
    it("syncEngine stops after five rounds with state syncing", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { "team:A": 0 });
      // The server always says "more" but sends nothing: no cursor moves, so nothing is caught up.
      transport.onPull = () => ({
        kind: "ok",
        accessVersion: 1,
        scopes: [{ scopeKey: "team:A", hasMore: true, ops: [] }],
      });
      await engine.syncOnce();
      expect(transport.pulls).toHaveLength(5);
      expect(engine.getStatus()).toMatchObject({ state: "syncing", lastSyncedAt: null });
      expect((await store.getCursors())["team:A"]).toBe(0);

      // The next trigger asks again from the stored cursors.
      await engine.syncOnce();
      expect(transport.pulls).toHaveLength(10);
    });

    it("syncEngine repeats while there is more and finishes idle", async () => {
      const { store, transport, engine, clock } = setup(777);
      await warm(store, 1, { "team:A": 0 });
      let calls = 0;
      transport.onPull = () => {
        calls += 1;
        return {
          kind: "ok",
          accessVersion: 1,
          scopes: [{ scopeKey: "team:A", ops: [], hasMore: calls < 3 }],
        };
      };
      clock.value = 888;
      await engine.syncOnce();
      expect(calls).toBe(3);
      expect(engine.getStatus()).toMatchObject({ state: "idle", lastSyncedAt: 888 });
    });

    it("syncEngine repeats when the push shrank the outbox", async () => {
      const { store, transport, engine } = setup();
      await warmCurrent(store, 1, { ws: 1 });
      await store.enqueue(pending("w1", "ws"));
      transport.onPull = () => emptyPull(1, ["ws"]);
      await engine.syncOnce();
      // Round one pushed, so round two pulls again to see the effect of the write.
      expect(transport.log).toEqual(["pull", "call:w1", "pull"]);
      expect(engine.getStatus().pending).toBe(0);
    });

    it("syncEngine does not repeat when nothing changed", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      transport.onPull = () => emptyPull(1, ["ws"]);
      await engine.syncOnce();
      expect(transport.pulls).toHaveLength(1);
    });
  });

  describe("write", () => {
    it("enqueues an item with a new operationId and the optimistic row", async () => {
      const { store, engine, clock, transport } = setup();
      clock.value = 4242;
      await engine.write({
        fn: "issues:createIssue",
        args: { title: "Hello" },
        scopeKey: "team:A",
        optimistic: localRow("issues", "i1", "team:A", 0, { title: "Hello" }),
      });
      const [item] = await store.listOutbox();
      expect(item).toMatchObject({
        fn: "issues:createIssue",
        scopeKey: "team:A",
        createdAt: 4242,
        attempts: 0,
      });
      expect(typeof item?.operationId).toBe("string");
      expect(item?.args).toEqual({ title: "Hello", operationId: item?.operationId });
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("Hello");
      expect(engine.getStatus().pending).toBe(1);
      // Not started: write only enqueues.
      expect(transport.log).toEqual([]);
    });

    it("uses the operationId a caller passes, so a retry of one write keeps its id", async () => {
      const { store, engine } = setup();
      await engine.write({
        fn: "issues:updateIssue",
        args: { n: 1 },
        scopeKey: "ws",
        operationId: "op-fixed",
      });
      const [item] = await store.listOutbox();
      expect(item?.operationId).toBe("op-fixed");
      expect(item?.args).toEqual({ n: 1, operationId: "op-fixed" });
    });

    it("two writes get different operation ids", async () => {
      const { store, engine } = setup();
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "ws" });
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "ws" });
      const ids = (await store.listOutbox()).map((i) => i.operationId);
      expect(new Set(ids).size).toBe(2);
    });

    it("requests a sync when the engine is started", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      transport.onPull = () => emptyPull(1, ["ws"]);
      engine.start();
      await engine.write({ fn: "issues:createIssue", args: {}, scopeKey: "ws" });
      await flush();
      expect(transport.calls).toHaveLength(1);
      expect(await store.listOutbox()).toEqual([]);
    });
  });

  describe("start, stop and triggers", () => {
    it("start watches the heads, a fire syncs and stop unwatches", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      transport.onPull = () => emptyPull(1, ["ws"]);
      engine.start();
      expect(transport.watchers.size).toBe(1);
      transport.fireHeads();
      await flush();
      expect(transport.pulls).toHaveLength(1);
      engine.stop();
      expect(transport.watchers.size).toBe(0);
      expect(transport.unwatched).toBe(1);
    });

    it("a request during a round schedules exactly one more round", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let first = true;
      transport.onPull = async () => {
        if (first) {
          first = false;
          await gate;
        }
        return emptyPull(1, ["ws"]);
      };
      const running = engine.syncOnce();
      await flush();
      void engine.syncOnce();
      void engine.syncOnce();
      void engine.syncOnce();
      release();
      await running;
      await flush();
      expect(transport.pulls).toHaveLength(2);
    });

    it("skippedOps counts since start()", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { "team:A": 1 });
      let n = 0;
      transport.onPull = () => ({
        kind: "ok",
        accessVersion: 1,
        scopes: [
          {
            scopeKey: "team:A",
            hasMore: false,
            ops: [op({ seq: (n += 1) + 1, entityKind: "mystery" })],
          },
        ],
      });
      await engine.syncOnce();
      expect(engine.getStatus().skippedOps).toBe(1);
      engine.start();
      expect(engine.getStatus().skippedOps).toBe(0);
    });
  });

  describe("status and subscriptions", () => {
    it("notifies subscribers on status changes and engine writes, and stops after unsubscribe", async () => {
      const { store, transport, engine } = setup();
      await warm(store, 1, { ws: 1 });
      transport.onPull = () => emptyPull(1, ["ws"]);
      let fired = 0;
      const off = engine.subscribe(() => (fired += 1));
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "ws" });
      expect(fired).toBeGreaterThan(0);
      const afterWrite = fired;
      await engine.syncOnce();
      expect(fired).toBeGreaterThan(afterWrite);
      off();
      const settled = fired;
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "ws" });
      expect(fired).toBe(settled);
    });

    it("dismissRejected removes the item and refreshes the count", async () => {
      const { store, engine } = setup();
      const item = pending("w1", "ws");
      await store.enqueue(item);
      await store.reject(item, "VALIDATION", "bad", 1);
      let fired = 0;
      engine.subscribe(() => (fired += 1));
      await engine.dismissRejected("w1");
      expect(await store.listRejected()).toEqual([]);
      expect(engine.getStatus().rejected).toBe(0);
      expect(fired).toBeGreaterThan(0);
    });

    it("getStatus returns a new object after a change and the same one otherwise", async () => {
      const { engine } = setup();
      const first = engine.getStatus();
      expect(engine.getStatus()).toBe(first);
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "ws" });
      expect(engine.getStatus()).not.toBe(first);
      expect(first.pending).toBe(0);
    });
  });
});

/** Lets queued microtasks and timers run, so fire-and-forget rounds finish. */
async function flush() {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("syncEngine pointers", () => {
  const pointer = (extra: Partial<FeedOp> = {}) =>
    op({
      seq: 4,
      kind: "pointer",
      scopeKey: "team:A",
      rootId: "i1",
      entityKind: "body",
      entityId: "i1",
      patch: { child: "body", headRev: 4 },
      ...extra,
    });

  it("syncEngine pointer sets a child head and nothing else", () => {
    const { batch, unknown } = applyOp(pointer(), null);
    expect(batch).toEqual({
      upserts: [],
      deletes: [],
      cursor: { scopeKey: "team:A", seq: 4 },
      childHeads: [{ rootId: "i1", child: "body", headRev: 4, scopeKey: "team:A" }],
    });
    expect(unknown).toBe(false);
    // The key is (rootId, child): a comment pointer names the root, not the comment.
    const comment = applyOp(
      pointer({
        seq: 5,
        entityKind: "comment",
        entityId: "c1",
        patch: { child: "comments", headRev: 5 },
      }),
      null,
    );
    expect(comment.batch.childHeads).toEqual([
      { rootId: "i1", child: "comments", headRev: 5, scopeKey: "team:A" },
    ]);
  });

  it("syncEngine a malformed pointer advances the cursor and stores no head", () => {
    for (const patch of [{}, { child: "other", headRev: 3 }, { child: "body" }, { headRev: 3 }]) {
      const { batch } = applyOp(pointer({ patch }), null);
      expect(batch.childHeads ?? []).toEqual([]);
      expect(batch.cursor).toEqual({ scopeKey: "team:A", seq: 4 });
    }
  });

  it("syncEngine a pointer for an issue not held locally stores the head and fetches nothing", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 3 });
    transport.onPull = () => ({
      kind: "ok",
      accessVersion: 1,
      scopes: [{ scopeKey: "team:A", ops: [pointer()], hasMore: false }],
    });
    await engine.syncOnce();
    expect(await store.getChildHead("i1", "body")).toBe(4);
    expect(await store.getChildHead("i1", "comments")).toBeNull();
    expect(await store.getRow("issues", "i1")).toBeNull();
    expect(transport.queries).toEqual([]);
    expect(transport.log.filter((entry) => entry.startsWith("fetchRoot"))).toEqual([]);
    expect((await store.getCursors())["team:A"]).toBe(4);
    expect(engine.getStatus().skippedOps).toBe(0);
  });
});

describe("syncEngine bodies on open", () => {
  const bodyRow = (headRev: number, rev = 2, scopeKey = "team:A", text = "local") => ({
    table: "bodies",
    id: "i1",
    scopeKey,
    rev,
    data: { rootId: "i1", rev, headRev, schemaVersion: 1, content: { type: "doc", text } },
  });
  const serverBody = (headRev: number, rev = 3, text = "server") => ({
    id: "b1",
    rootId: "i1",
    scopeKey: "team:A",
    rev,
    headRev,
    schemaVersion: 1,
    content: { type: "doc", text },
  });
  async function ready(local?: ReturnType<typeof bodyRow>, head?: number) {
    const x = setup();
    await warm(x.store, 1, { "team:A": 3 });
    if (local !== undefined) await x.store.applyBatch({ upserts: [local], deletes: [] });
    if (head !== undefined) {
      await x.store.applyBatch({
        upserts: [],
        deletes: [],
        childHeads: [{ rootId: "i1", child: "body", headRev: head, scopeKey: "team:A" }],
      });
    }
    return x;
  }

  it("syncEngine bodies on open uses the cache when the head has not moved", async () => {
    const { engine, transport } = await ready(bodyRow(5), 5);
    expect(await engine.openBody("i1")).toEqual({
      rev: 2,
      content: { type: "doc", text: "local" },
    });
    expect(transport.queries).toEqual([]);
  });

  it("syncEngine bodies on open treats a missing head as 0", async () => {
    const { engine, transport } = await ready(bodyRow(0));
    expect((await engine.openBody("i1"))?.content).toEqual({ type: "doc", text: "local" });
    expect(transport.queries).toEqual([]);
  });

  it("syncEngine bodies on open fetches when the head moved and stores the result", async () => {
    const { engine, transport, store } = await ready(bodyRow(5), 7);
    transport.onQuery = () => serverBody(7);
    expect(await engine.openBody("i1")).toEqual({
      rev: 3,
      content: { type: "doc", text: "server" },
    });
    expect(transport.queries).toEqual([
      { fn: "bodies:getBody", args: { rootKind: "issue", rootId: "i1" } },
    ]);
    expect(await store.getRow("bodies", "i1")).toEqual({
      table: "bodies",
      id: "i1",
      scopeKey: "team:A",
      rev: 3,
      data: {
        rootId: "i1",
        rev: 3,
        headRev: 7,
        schemaVersion: 1,
        content: { type: "doc", text: "server" },
      },
    });
    // The stored row is now fresh: no second query.
    await engine.openBody("i1");
    expect(transport.queries).toHaveLength(1);
  });

  it("syncEngine bodies on open fetches when there is no local row", async () => {
    const { engine, transport } = await ready();
    transport.onQuery = () => serverBody(2);
    expect((await engine.openBody("i1"))?.rev).toBe(3);
    expect(transport.queries).toHaveLength(1);
  });

  it("syncEngine bodies on open stores nothing when the server has no body", async () => {
    const { engine, transport, store } = await ready();
    transport.onQuery = () => null;
    expect(await engine.openBody("i1")).toBeNull();
    expect(await engine.openBody("i1")).toBeNull();
    expect(transport.queries).toHaveLength(2);
    expect(await store.getRow("bodies", "i1")).toBeNull();
  });

  it("syncEngine bodies on open offline returns the cached row, even a stale one", async () => {
    const { engine, transport } = await ready(bodyRow(5), 9);
    transport.onQuery = () => {
      throw new TransportError("OFFLINE", "You are offline");
    };
    expect(await engine.openBody("i1")).toEqual({
      rev: 2,
      content: { type: "doc", text: "local" },
    });
    const empty = await ready();
    empty.transport.onQuery = () => {
      throw new TransportError("OFFLINE", "You are offline");
    };
    expect(await empty.engine.openBody("i1")).toBeNull();
  });

  it("syncEngine bodies on open offline refuses a body it knows exists but never stored", async () => {
    const { engine, transport } = await ready(undefined, 4);
    transport.onQuery = () => {
      throw new TransportError("OFFLINE", "You are offline");
    };
    await expect(engine.openBody("i1")).rejects.toMatchObject({ code: "OFFLINE" });
  });

  it("syncEngine bodies on open with force asks the server even when the head has not moved", async () => {
    const { engine, transport } = await ready(bodyRow(5), 5);
    transport.onQuery = () => serverBody(5);
    expect((await engine.openBody("i1", { force: true }))?.rev).toBe(3);
    expect(transport.queries).toHaveLength(1);
  });

  it("syncEngine bodies on open with force fails offline instead of answering from the cache", async () => {
    const { engine, transport } = await ready(bodyRow(5), 5);
    transport.onQuery = () => {
      throw new TransportError("OFFLINE", "You are offline");
    };
    await expect(engine.openBody("i1", { force: true })).rejects.toMatchObject({
      code: "OFFLINE",
    });
  });

  it("syncEngine bodies on open rethrows any other transport error", async () => {
    const { engine, transport } = await ready(bodyRow(5), 9);
    transport.onQuery = () => {
      throw new TransportError("FORBIDDEN", "nope");
    };
    await expect(engine.openBody("i1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    transport.onQuery = () => {
      throw new Error("socket exploded");
    };
    await expect(engine.openBody("i1")).rejects.toMatchObject({ code: "INTERNAL" });
  });

  it("syncEngine bodies on open does not keep a body of a scope the client does not hold", async () => {
    const { engine, transport, store } = await ready();
    transport.onQuery = () => ({ ...serverBody(2), scopeKey: "team:Z" });
    expect((await engine.openBody("i1"))?.rev).toBe(3);
    expect(await store.getRow("bodies", "i1")).toBeNull();
  });

  describe("prefetch", () => {
    const issueRow = (id: string, updatedAt: number) =>
      localRow("issues", id, "team:A", 1, { updatedAt });
    async function seeded(prefetchBodies: boolean) {
      const x = setup(1000, { prefetchBodies });
      await warm(x.store, 1, { "team:A": 3 });
      x.transport.onPull = () => emptyPull(1, ["team:A"]);
      x.transport.onQuery = (_fn, args) => ({
        ...serverBody(1),
        rootId: args.rootId,
        content: { type: "doc", text: String(args.rootId) },
      });
      return x;
    }

    it("syncEngine prefetch picks bodiless issues newest first and stops at 20", async () => {
      const { store, transport, engine } = await seeded(true);
      const rows = [];
      const heads: NonNullable<LocalBatch["childHeads"]> = [];
      for (let i = 0; i < 25; i += 1) {
        const id = `n${String(i).padStart(2, "0")}`;
        rows.push(issueRow(id, 100 + i));
        heads.push({ rootId: id, child: "body" as const, headRev: 1, scopeKey: "team:A" });
      }
      // No body head: never fetched. A local body row already: not fetched. Comments head only: no.
      rows.push(issueRow("nohead", 999), issueRow("have", 998), issueRow("commentsOnly", 997));
      heads.push({ rootId: "have", child: "body" as const, headRev: 1, scopeKey: "team:A" });
      heads.push({ rootId: "commentsOnly", child: "comments", headRev: 1, scopeKey: "team:A" });
      await store.applyBatch({
        upserts: [
          ...rows,
          {
            table: "bodies",
            id: "have",
            scopeKey: "team:A",
            rev: 1,
            data: { rootId: "have", rev: 1, headRev: 1, schemaVersion: 1, content: {} },
          },
        ],
        deletes: [],
        childHeads: heads,
      });

      await engine.syncOnce();

      const fetched = transport.queries.map((q) => q.args.rootId);
      expect(fetched).toEqual(
        Array.from({ length: 20 }, (_, i) => `n${String(24 - i).padStart(2, "0")}`),
      );
      expect(await store.getRow("bodies", "n24")).not.toBeNull();
      expect(await store.getRow("bodies", "n04")).toBeNull();

      // The next round continues with the rest, still newest first.
      await engine.syncOnce();
      expect(transport.queries.slice(20).map((q) => q.args.rootId)).toEqual([
        "n04",
        "n03",
        "n02",
        "n01",
        "n00",
      ]);
    });

    it("syncEngine prefetch makes one store call, not one per issue, and none when nothing is missing", async () => {
      const { store, engine } = await seeded(true);
      const issues = Array.from({ length: 50 }, (_, i) => issueRow(`i${i}`, i));
      await store.applyBatch({
        upserts: [
          ...issues,
          ...issues.map((row) => ({
            ...row,
            table: "bodies",
            data: { rootId: row.id, rev: 1, headRev: 1, schemaVersion: 1, content: {} },
          })),
        ],
        deletes: [],
        childHeads: issues.map((row) => ({
          rootId: row.id,
          child: "body" as const,
          headRev: 1,
          scopeKey: "team:A",
        })),
      });
      const calls: string[] = [];
      for (const method of [
        "listRows",
        "getRow",
        "getChildHead",
        "listBodiesToPrefetch",
      ] as const) {
        const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
        (store as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
          calls.push(
            method === "getRow" || method === "listRows" ? `${method}:${String(args[0])}` : method,
          );
          return original(...args);
        };
      }
      await engine.syncOnce();
      // Every body is stored: the idle round asks the store once and reads no issue.
      expect(calls.filter((call) => call === "listBodiesToPrefetch")).toHaveLength(1);
      expect(calls.filter((call) => call === "getChildHead")).toEqual([]);
      // The round reads its own bookkeeping rows, never a body or an issue.
      expect(calls.filter((call) => /^(getRow|listRows):(bodies|issues)$/.test(call))).toEqual([]);
    });

    it("syncEngine counts the queues without listing them", async () => {
      const { store, engine } = await seeded(false);
      const listed: string[] = [];
      for (const method of ["listOutbox", "listRejected"] as const) {
        const original = store[method].bind(store) as () => Promise<unknown>;
        (store as unknown as Record<string, unknown>)[method] = () => {
          listed.push(method);
          return original();
        };
      }
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "team:A" });
      await engine.write({ fn: "issues:updateIssue", args: {}, scopeKey: "team:A" });
      await engine.syncOnce();
      expect(listed.filter((method) => method === "listRejected")).toEqual([]);
      // Only the push loop lists the outbox (it sends the items): once per pass, two passes here.
      expect(listed.filter((method) => method === "listOutbox")).toHaveLength(2);
    });

    it("syncEngine prefetch is off unless asked", async () => {
      const { store, transport, engine } = await seeded(false);
      await store.applyBatch({
        upserts: [issueRow("i1", 5)],
        deletes: [],
        childHeads: [{ rootId: "i1", child: "body", headRev: 1, scopeKey: "team:A" }],
      });
      await engine.syncOnce();
      expect(transport.queries).toEqual([]);
    });

    it("syncEngine prefetch ends the round offline without failing it", async () => {
      const { store, transport, engine } = await seeded(true);
      await store.applyBatch({
        upserts: [issueRow("i1", 5)],
        deletes: [],
        childHeads: [{ rootId: "i1", child: "body", headRev: 1, scopeKey: "team:A" }],
      });
      transport.onQuery = () => {
        throw new TransportError("OFFLINE", "offline");
      };
      await engine.syncOnce();
      expect(engine.getStatus().state).toBe("offline");
    });
  });
});

describe("syncEngine moved issue drops its local body", () => {
  const exitOp = op({
    seq: 8,
    kind: "exit",
    scopeKey: "team:A",
    fromScopeKey: "team:A",
    rootRev: 4,
    patch: {},
  });
  const enterOp = op({
    seq: 3,
    kind: "enter",
    scopeKey: "team:B",
    fromScopeKey: "team:A",
    rootRev: 4,
    patch: { id: "i1", scopeKey: "team:B", rev: 4, title: "Moved" },
  });

  async function run(order: "exit-first" | "enter-first") {
    const { store, transport, engine } = setup();
    await warm(store, 1, { "team:A": 7, "team:B": 2 });
    await store.applyBatch({
      upserts: [
        localRow("issues", "i1", "team:A", 3, { title: "Old" }),
        {
          table: "bodies",
          id: "i1",
          scopeKey: "team:A",
          rev: 2,
          data: { rootId: "i1", rev: 2, headRev: 6, schemaVersion: 1, content: { type: "doc" } },
        },
        localRow("issues", "i2", "team:A", 1),
        {
          table: "bodies",
          id: "i2",
          scopeKey: "team:A",
          rev: 1,
          data: { rootId: "i2", rev: 1, headRev: 1, schemaVersion: 1, content: { type: "doc" } },
        },
      ],
      deletes: [],
      childHeads: [
        { rootId: "i1", child: "body", headRev: 6, scopeKey: "team:A" },
        { rootId: "i1", child: "comments", headRev: 5, scopeKey: "team:A" },
        { rootId: "i2", child: "body", headRev: 1, scopeKey: "team:A" },
      ],
    });
    // A pointer written in the old scope before the move: in `enter-first` order it is applied
    // after the issue already sits in team B, and it must not leave a head behind.
    const before = op({
      seq: 6,
      kind: "pointer",
      scopeKey: "team:A",
      rootRev: 3,
      entityKind: "body",
      entityId: "i1",
      patch: { child: "body", headRev: 6 },
    });
    const a = { scopeKey: "team:A", ops: [before, exitOp], hasMore: false };
    const b = { scopeKey: "team:B", ops: [enterOp], hasMore: false };
    transport.onPull = (): SyncPullResult => ({
      kind: "ok",
      accessVersion: 1,
      scopes: order === "exit-first" ? [a, b] : [b, a],
    });
    await engine.syncOnce();
    return store;
  }

  it.each(["exit-first", "enter-first"] as const)(
    "syncEngine moved issue drops its local body (%s)",
    async (order) => {
      const store = await run(order);
      expect(await store.getRow("issues", "i1")).toMatchObject({ scopeKey: "team:B", rev: 4 });
      expect(await store.getRow("bodies", "i1")).toBeNull();
      expect(await store.getChildHead("i1", "body")).toBeNull();
      expect(await store.getChildHead("i1", "comments")).toBeNull();
      // Another issue of the scope keeps its body and head.
      expect(await store.getRow("bodies", "i2")).not.toBeNull();
      expect(await store.getChildHead("i2", "body")).toBe(1);
    },
  );

  it("syncEngine moved issue: an enter that the rev rule skips still drops the body", () => {
    const existing = localRow("issues", "i1", "team:B", 9, { title: "Newer" });
    const { batch } = applyOp(enterOp, existing);
    expect(batch.upserts).toEqual([]);
    expect(batch.deletes).toEqual([{ table: "bodies", id: "i1" }]);
    expect(batch.childHeadDeletes).toEqual(["i1"]);
  });

  it("syncEngine moved doc: an enter and an exit drop the local body and heads like an issue", () => {
    const docEnter = {
      ...enterOp,
      rootKind: "doc",
      entityKind: "doc",
      rootId: "d1",
      entityId: "d1",
    };
    const entered = applyOp(docEnter, null);
    expect(entered.batch.upserts).toHaveLength(1);
    expect(entered.batch.upserts[0]?.table).toBe("docs");
    expect(entered.batch.deletes).toEqual([{ table: "bodies", id: "d1" }]);
    expect(entered.batch.childHeadDeletes).toEqual(["d1"]);

    const docExit = { ...exitOp, rootKind: "doc", entityKind: "doc", rootId: "d1", entityId: "d1" };
    const exited = applyOp(docExit, localRow("docs", "d1", "team:A", 3));
    expect(exited.batch.deletes).toEqual([
      { table: "docs", id: "d1" },
      { table: "bodies", id: "d1" },
    ]);
    expect(exited.batch.childHeadDeletes).toEqual(["d1"]);
  });

  it("syncEngine moved issue: an exit that keeps the row still drops the stale body", () => {
    const existing = localRow("issues", "i1", "team:C", 3);
    const { batch } = applyOp(exitOp, existing);
    expect(batch.upserts).toEqual([]);
    expect(batch.deletes).toEqual([{ table: "bodies", id: "i1" }]);
    expect(batch.childHeadDeletes).toEqual(["i1"]);
    // An exit of anything but an issue never touches bodies.
    const status = applyOp(
      op({
        kind: "exit",
        rootKind: "status",
        entityKind: "status",
        entityId: "s1",
        fromScopeKey: "team:A",
        rootRev: 2,
      }),
      localRow("statuses", "s1", "team:A", 1),
    );
    expect(status.batch.deletes).toEqual([{ table: "statuses", id: "s1" }]);
    expect(status.batch.childHeadDeletes ?? []).toEqual([]);
  });
});

describe("syncEngine purge of bodies", () => {
  it("syncEngine a lost scope purges its bodies and child heads", async () => {
    const { store, transport, engine } = setup();
    await warm(store, 1, { ws: 5, "team:A": 3, "team:B": 4 });
    const body = (id: string, scopeKey: string) => ({
      table: "bodies",
      id,
      scopeKey,
      rev: 1,
      data: { rootId: id, rev: 1, headRev: 1, schemaVersion: 1, content: {} },
    });
    await store.applyBatch({
      upserts: [body("a1", "team:A"), body("b1", "team:B")],
      deletes: [],
      childHeads: [
        { rootId: "a1", child: "body", headRev: 1, scopeKey: "team:A" },
        { rootId: "b1", child: "body", headRev: 1, scopeKey: "team:B" },
      ],
    });
    transport.onPull = ({ clientAccessVersion }) =>
      clientAccessVersion === 2
        ? emptyPull(2, ["ws", "team:A"])
        : { kind: "reconcile", accessVersion: 2, scopes: ["ws", "team:A"] };
    await engine.syncOnce();
    expect(await store.getRow("bodies", "b1")).toBeNull();
    expect(await store.getChildHead("b1", "body")).toBeNull();
    expect(await store.getRow("bodies", "a1")).not.toBeNull();
    expect(await store.getChildHead("a1", "body")).toBe(1);
  });

  it("syncEngine reconcile purges a body row whose scope has no cursor", async () => {
    const { store, transport, engine } = setup();
    // An interrupted session left a body of team:B and nothing else.
    await store.applyBatch({
      upserts: [
        {
          table: "bodies",
          id: "b1",
          scopeKey: "team:B",
          rev: 1,
          data: { rootId: "b1", rev: 1, headRev: 1, schemaVersion: 1, content: {} },
        },
      ],
      deletes: [],
    });
    transport.onPull = ({ clientAccessVersion }) =>
      clientAccessVersion === 1
        ? emptyPull(1, ["ws"])
        : { kind: "reconcile", accessVersion: 1, scopes: ["ws"] };
    await engine.syncOnce();
    expect(await store.getRow("bodies", "b1")).toBeNull();
  });
});
