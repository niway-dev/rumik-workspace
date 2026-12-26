import type { FeedOp, ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { describe, expect, it } from "vitest";
import { applyOp, applyPage, pageRowKeys, rowMapKey } from "../apply";
import { ENTITY_TABLES } from "../entity-tables";
import { localRow, op } from "./helpers";

type Scope = { scopeKey: string; ops: FeedOp[] };

const TABLES = ["issues", "docs", "views", "changesets", "changesetOps", "bodies"];
const ROOTS = ["i1", "i2", "i3", "d1", "c1"];

/** Everything a store holds that a feed operation can change. */
async function snapshot(store: ILocalStore) {
  const rows: Record<string, LocalRow[]> = {};
  for (const table of TABLES) {
    rows[table] = (await store.listRows(table)).toSorted((a, b) => a.id.localeCompare(b.id));
  }
  const heads: Record<string, number | null> = {};
  for (const id of [...ROOTS, "op1", "op2"]) {
    for (const child of ["body", "comments"] as const) {
      heads[`${id}:${child}`] = await store.getChildHead(id, child);
    }
  }
  return {
    rows,
    heads,
    cursors: await store.getCursors(),
    hydration: (await store.listPendingHydration()).toSorted((a, b) =>
      a.rootId.localeCompare(b.rootId),
    ),
  };
}

async function seeded(rows: LocalRow[]): Promise<MemoryLocalStore> {
  const store = new MemoryLocalStore();
  await store.applyBatch({ upserts: rows, deletes: [] });
  return store;
}

/**
 * What `applyPage` adds to the per-operation rules: a root that leaves the scope that queued its
 * hydration is no longer fetched. `queuedBy` remembers that scope, which a store does not report.
 */
async function dropMootHydration(
  store: ILocalStore,
  feedOp: FeedOp,
  queuedBy: Map<string, string>,
) {
  const isRoot = feedOp.entityKind === feedOp.rootKind && feedOp.entityId === feedOp.rootId;
  if (feedOp.kind !== "exit" || !isRoot) return;
  if (queuedBy.get(feedOp.rootId) !== (feedOp.fromScopeKey ?? feedOp.scopeKey)) return;
  queuedBy.delete(feedOp.rootId);
  await store.applyBatch({
    upserts: [],
    deletes: [],
    hydrated: [{ rootKind: feedOp.rootKind, rootId: feedOp.rootId }],
  });
}

/** The rules as `applyPulled` applied them before: one read and one batch per operation. */
async function sequential(store: ILocalStore, scopes: Scope[], skip = new Set<string>()) {
  let unknown = 0;
  const queuedBy = new Map<string, string>();
  for (const scope of scopes) {
    if (skip.has(scope.scopeKey)) continue;
    for (const feedOp of [...scope.ops].sort((a, b) => a.seq - b.seq)) {
      const table = ENTITY_TABLES[feedOp.entityKind];
      const existing = table === undefined ? null : await store.getRow(table, feedOp.entityId);
      const result = applyOp(feedOp, existing);
      await store.applyBatch(result.batch);
      if (result.unknown) unknown += 1;
      for (const entry of result.batch.hydrate ?? []) queuedBy.set(entry.rootId, entry.scopeKey);
      await dropMootHydration(store, feedOp, queuedBy);
    }
  }
  return unknown;
}

/** One read and one batch for the whole reply. */
async function folded(store: ILocalStore, scopes: Scope[], skip = new Set<string>()) {
  const keys = pageRowKeys(scopes, skip);
  const { rows } = await store.getRows(keys);
  const byKey = new Map(keys.map((key, index) => [rowMapKey(key.table, key.id), rows[index]!]));
  const { batch, unknown } = applyPage(scopes, skip, byKey);
  await store.applyBatch(batch);
  return unknown;
}

async function same(rows: LocalRow[], scopes: Scope[], skip = new Set<string>()) {
  const a = await seeded(rows);
  const b = await seeded(rows);
  const unknownA = await sequential(a, scopes, skip);
  const unknownB = await folded(b, scopes, skip);
  expect(await snapshot(b)).toEqual(await snapshot(a));
  expect(unknownB).toBe(unknownA);
  return snapshot(b);
}

const issueOp = (overrides: Partial<FeedOp>) => op({ rootId: "i1", entityId: "i1", ...overrides });

describe("applyPage matches applyOp one by one", () => {
  it("passes the intermediate row of one row's operations forward", async () => {
    const state = await same(
      [localRow("issues", "i1", "team:A", 1, { title: "Old", priority: 1 })],
      [
        {
          scopeKey: "team:A",
          ops: [
            // Out of order on purpose: a scope's operations apply in `seq` order.
            issueOp({ seq: 3, patch: { priority: 3 }, rootRev: 4 }),
            issueOp({ seq: 1, patch: { title: "New" }, rootRev: 2 }),
            issueOp({ seq: 2, patch: { priority: 2 }, rootRev: 3 }),
          ],
        },
      ],
    );
    expect(state.rows.issues?.[0]).toMatchObject({ rev: 4, data: { title: "New", priority: 3 } });
    expect(state.cursors).toEqual({ "team:A": 3 });
  });

  it("creates a row and updates it in the same page, and keeps a newer local row", async () => {
    await same(
      [localRow("issues", "i2", "team:A", 9, { title: "Newer" })],
      [
        {
          scopeKey: "team:A",
          ops: [
            issueOp({ seq: 1, kind: "create", patch: { id: "i1", title: "Made" }, rootRev: 1 }),
            issueOp({ seq: 2, patch: { title: "Renamed" }, rootRev: 2 }),
            issueOp({
              seq: 3,
              rootId: "i2",
              entityId: "i2",
              patch: { title: "Stale" },
              rootRev: 3,
            }),
          ],
        },
      ],
    );
  });

  it("drops a queued hydrate when the root then leaves the scope that queued it", () => {
    const scopes: Scope[] = [
      {
        scopeKey: "team:A",
        ops: [
          // No local row: this asks for a fetch.
          issueOp({ seq: 1, patch: { title: "Renamed" }, rootRev: 2 }),
          issueOp({ seq: 2, kind: "exit", fromScopeKey: "team:A", rootRev: 3 }),
          issueOp({ seq: 3, rootId: "i2", entityId: "i2", patch: { title: "x" }, rootRev: 2 }),
        ],
      },
    ];
    const rows = new Map(
      pageRowKeys(scopes, new Set()).map((k) => [rowMapKey(k.table, k.id), null]),
    );

    const { batch } = applyPage(scopes, new Set(), rows);

    expect(batch.hydrate?.map((entry) => entry.rootId)).toEqual(["i2"]);
  });

  it("deletes and upserts of one row cancel in operation order", async () => {
    // exit deletes the row, a later enter in the same scope puts it back, then an update lands on it.
    const state = await same(
      [localRow("issues", "i1", "team:A", 1, { title: "Here" })],
      [
        {
          scopeKey: "team:A",
          ops: [
            issueOp({ seq: 1, kind: "exit", fromScopeKey: "team:A", rootRev: 2 }),
            issueOp({
              seq: 2,
              kind: "enter",
              fromScopeKey: "team:B",
              rootRev: 3,
              patch: { id: "i1", title: "Back" },
            }),
            issueOp({ seq: 3, patch: { title: "Again" }, rootRev: 4 }),
          ],
        },
      ],
    );
    expect(state.rows.issues?.[0]?.data.title).toBe("Again");
  });

  for (const order of ["exit first", "enter first"] as const) {
    it(`moves a row between scopes, ${order}`, async () => {
      const exit = issueOp({
        seq: 8,
        kind: "exit",
        scopeKey: "team:A",
        fromScopeKey: "team:A",
        rootRev: 4,
      });
      const enter = issueOp({
        seq: 3,
        kind: "enter",
        scopeKey: "team:B",
        fromScopeKey: "team:A",
        rootRev: 4,
        patch: { id: "i1", scopeKey: "team:B", rev: 4, title: "Moved" },
      });
      const a = { scopeKey: "team:A", ops: [exit] };
      const b = { scopeKey: "team:B", ops: [enter] };
      const state = await same(
        [localRow("issues", "i1", "team:A", 3, { title: "Old" })],
        order === "exit first" ? [a, b] : [b, a],
      );
      expect(state.rows.issues?.[0]).toMatchObject({ scopeKey: "team:B", rev: 4 });
      expect(state.cursors).toEqual({ "team:A": 8, "team:B": 3 });
    });
  }

  it("ends with the row a first load reads when a draft's op is replaced in place", async () => {
    // `changesets:saveDocDraft` saved twice: the whole row, then only what changed.
    const made = {
      id: "op1",
      changesetId: "c1",
      seq: 1,
      createdAt: 100,
      savedAt: 100,
      baseRev: 3,
      patch: { contentJson: "one", baseContentJson: "base" },
    };
    const feed = (seq: number, patch: Record<string, unknown>) =>
      op({
        seq,
        scopeKey: "user:m1",
        rootKind: "changeset",
        rootId: "c1",
        entityKind: "changesetOp",
        entityId: "op1",
        rootRev: seq,
        patch,
      });
    const replaced = { patch: { contentJson: "two", baseContentJson: "base" }, savedAt: 900 };
    const state = await same(
      [],
      [{ scopeKey: "user:m1", ops: [feed(1, made), feed(2, replaced)] }],
    );
    expect(state.rows.changesetOps).toEqual([
      expect.objectContaining({ data: { ...made, ...replaced } }),
    ]);
  });

  describe("child heads", () => {
    const pointer = (seq: number, child: string, headRev: number) =>
      issueOp({ seq, kind: "pointer", patch: { child, headRev } });
    const base = [
      localRow("issues", "i1", "team:A", 1, { title: "Here" }),
      localRow("bodies", "i1", "team:A", 1, { content: {} }),
    ];

    it("enter then pointer keeps the head the pointer sets", async () => {
      const state = await same(base, [
        {
          scopeKey: "team:B",
          ops: [
            issueOp({
              seq: 1,
              kind: "enter",
              scopeKey: "team:B",
              fromScopeKey: "team:A",
              rootRev: 2,
              patch: { id: "i1", title: "Moved" },
            }),
            { ...pointer(2, "body", 5), scopeKey: "team:B" },
          ],
        },
      ]);
      expect(state.heads["i1:body"]).toBe(5);
      expect(state.rows.bodies).toEqual([]);
    });

    it("pointer then exit leaves no head and drops the body", async () => {
      const state = await same(base, [
        {
          scopeKey: "team:A",
          ops: [
            pointer(1, "body", 5),
            pointer(2, "comments", 7),
            issueOp({ seq: 3, kind: "exit", fromScopeKey: "team:A", rootRev: 2 }),
          ],
        },
      ]);
      expect(state.heads["i1:body"]).toBeNull();
      expect(state.heads["i1:comments"]).toBeNull();
      expect(state.rows.bodies).toEqual([]);
    });

    it("pointer, exit, pointer keeps only the last head", async () => {
      const state = await same(base, [
        {
          scopeKey: "team:A",
          ops: [
            pointer(1, "body", 5),
            issueOp({ seq: 2, kind: "exit", fromScopeKey: "team:A", rootRev: 2 }),
            pointer(3, "comments", 9),
          ],
        },
      ]);
      expect(state.heads["i1:body"]).toBeNull();
      expect(state.heads["i1:comments"]).toBe(9);
    });

    it("a head that was stored before the page goes with an exit in it", async () => {
      const a = await seeded(base);
      const b = await seeded(base);
      for (const store of [a, b]) {
        await store.applyBatch({
          upserts: [],
          deletes: [],
          childHeads: [{ rootId: "i1", child: "body", headRev: 2, scopeKey: "team:A" }],
        });
      }
      const scopes = [
        {
          scopeKey: "team:A",
          ops: [issueOp({ seq: 1, kind: "exit", fromScopeKey: "team:A", rootRev: 2 })],
        },
      ];
      await sequential(a, scopes);
      await folded(b, scopes);
      expect(await snapshot(b)).toEqual(await snapshot(a));
      expect(await b.getChildHead("i1", "body")).toBeNull();
    });

    it("ignores a pointer that names no known child", async () => {
      await same(base, [
        {
          scopeKey: "team:A",
          ops: [
            pointer(1, "audio", 3),
            issueOp({ seq: 2, kind: "pointer", patch: { child: "body" } }),
          ],
        },
      ]);
    });
  });

  it("hydrates a missing root once, however many operations name it", async () => {
    const state = await same(
      [],
      [
        {
          scopeKey: "team:A",
          ops: [
            issueOp({ seq: 1, patch: { title: "a" }, rootRev: 2 }),
            issueOp({ seq: 2, patch: { title: "b" }, rootRev: 3 }),
            // A child entity appended to a changeset the client does not hold.
            op({
              seq: 3,
              rootKind: "changeset",
              rootId: "c1",
              entityKind: "changesetOp",
              entityId: "op1",
              patch: { id: "op1", opCount: 2, kind: "x" },
              rootRev: 5,
            }),
          ],
        },
      ],
    );
    expect(state.hydration.map((entry) => entry.rootId)).toEqual(["c1", "i1"]);
    expect(state.rows.changesetOps).toHaveLength(1);
  });

  it("counts unknown kinds and still advances the cursor", async () => {
    const state = await same(
      [],
      [
        {
          scopeKey: "team:A",
          ops: [
            issueOp({ seq: 1, entityKind: "mystery", entityId: "m1" }),
            issueOp({ seq: 2, entityKind: "mystery", entityId: "m2" }),
          ],
        },
      ],
    );
    expect(state.cursors).toEqual({ "team:A": 2 });
  });

  it("skips a bootstrapped scope entirely, cursor included", async () => {
    const state = await same(
      [localRow("issues", "i1", "team:A", 1)],
      [
        { scopeKey: "team:A", ops: [issueOp({ seq: 4, patch: { title: "x" }, rootRev: 2 })] },
        { scopeKey: "team:B", ops: [issueOp({ seq: 1, scopeKey: "team:B", kind: "exit" })] },
      ],
      new Set(["team:A"]),
    );
    expect(state.cursors).toEqual({ "team:B": 1 });
  });

  it("reads each row once and no row for an unknown kind or a pointer", () => {
    const keys = pageRowKeys(
      [
        {
          scopeKey: "team:A",
          ops: [
            issueOp({ seq: 1, patch: {} }),
            issueOp({ seq: 2, patch: {} }),
            issueOp({ seq: 3, kind: "pointer", patch: { child: "body", headRev: 1 } }),
            issueOp({ seq: 4, entityKind: "mystery", entityId: "m" }),
          ],
        },
      ],
      new Set(),
    );
    expect(keys).toEqual([{ table: "issues", id: "i1" }]);
  });

  it("matches on a thousand seeded random pages", async () => {
    let state = 12345;
    const random = () => {
      state = (state * 1664525 + 1013904223) % 2 ** 32;
      return state / 2 ** 32;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
    const kinds = ["create", "update", "archive", "exit", "enter", "pointer"] as const;
    for (let round = 0; round < 1000; round += 1) {
      let seq = 0;
      const scopes: Scope[] = ["team:A", "team:B"].map((scopeKey) => ({
        scopeKey,
        ops: Array.from({ length: Math.floor(random() * 7) }, () => {
          seq += 1;
          const id = pick(["i1", "i2", "i3"]);
          const kind = pick(kinds);
          return op({
            seq,
            kind,
            scopeKey,
            fromScopeKey: pick(["team:A", "team:B"]),
            rootId: id,
            entityId: id,
            entityKind: random() < 0.05 ? "mystery" : "issue",
            rootRev: Math.floor(random() * 6),
            patch:
              kind === "pointer"
                ? { child: pick(["body", "comments", "other"]), headRev: Math.floor(random() * 5) }
                : { id, title: `t${seq}`, ...(random() < 0.3 ? { note: null } : {}) },
          });
        }),
      }));
      const rows = ["i1", "i2"]
        .filter(() => random() < 0.7)
        .flatMap((id) => [
          localRow("issues", id, pick(["team:A", "team:B"]), Math.floor(random() * 4), {
            title: id,
          }),
          localRow("bodies", id, "team:A", 1),
        ]);
      const a = await seeded(rows);
      const b = await seeded(rows);
      const unknownA = await sequential(a, scopes);
      const unknownB = await folded(b, scopes);
      expect(await snapshot(b)).toEqual(await snapshot(a));
      expect(unknownB).toBe(unknownA);
    }
  });
});
