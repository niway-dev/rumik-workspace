import type { ILocalStore, LocalRow, OutboxItem } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import type { LockManagerLike } from "./lock-manager";

const row = (table: string, id: string, scopeKey: string, data: Record<string, unknown> = {}) =>
  ({ table, id, scopeKey, rev: 1, data: { id, scopeKey, ...data } }) satisfies LocalRow;

const item = (operationId: string, scopeKey: string, createdAt = 1): OutboxItem => ({
  operationId,
  fn: "issues:update",
  args: { operationId, title: `text of ${operationId}` },
  scopeKey,
  createdAt,
  attempts: 0,
});

const issue = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  row("issues", id, "team:A", { title, updatedAt: 10, ...extra });

const doc = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  row("docs", id, "team:A", { title, updatedAt: 10, ...extra });
const note = (id: string, title: string, excerpt: string, extra: Record<string, unknown> = {}) =>
  row("notes", id, "user:m1", { title, excerpt, updatedAt: 10, ...extra });

/** The behavior every `ILocalStore` must have. The engine relies on each case. */
export function runLocalStoreContract(make: () => Promise<ILocalStore>): void {
  describe("ILocalStore contract", () => {
    it("starts empty", async () => {
      const store = await make();
      expect(await store.getAccessState()).toBeNull();
      expect(await store.getCursors()).toEqual({});
      expect(await store.getRow("issues", "x")).toBeNull();
      expect(await store.listRows("issues")).toEqual([]);
      expect(await store.listOutbox()).toEqual([]);
      expect(await store.listRejected()).toEqual([]);
      expect(await store.listPendingHydration()).toEqual([]);
    });

    it("round-trips the access state", async () => {
      const store = await make();
      await store.setAccessState({ accessVersion: 3, scopes: ["ws", "team:A"] });
      expect(await store.getAccessState()).toEqual({ accessVersion: 3, scopes: ["ws", "team:A"] });
    });

    it("purgeScope removes the departed scope from the access state and leaves the rest", async () => {
      const store = await make();
      await store.purgeScope("team:A", 1);
      expect(await store.getAccessState()).toBeNull();

      await store.setAccessState({ accessVersion: 4, scopes: ["ws", "team:A", "team:B"] });
      await store.purgeScope("team:A", 1);
      expect(await store.getAccessState()).toEqual({
        accessVersion: 4,
        scopes: ["ws", "team:B"],
      });

      await store.purgeScope("missing", 1);
      expect(await store.getAccessState()).toEqual({
        accessVersion: 4,
        scopes: ["ws", "team:B"],
      });
    });

    it("applies upserts, deletes, cursor and hydration in one batch", async () => {
      const store = await make();
      await store.applyBatch({
        upserts: [row("issues", "i1", "team:A"), row("issues", "i2", "team:B")],
        deletes: [],
        cursor: { scopeKey: "team:A", seq: 4 },
        hydrate: [{ rootKind: "issue", rootId: "i9", scopeKey: "team:A" }],
      });
      expect((await store.getRow("issues", "i1"))?.scopeKey).toBe("team:A");
      expect(await store.getCursors()).toEqual({ "team:A": 4 });
      expect(await store.listPendingHydration()).toEqual([{ rootKind: "issue", rootId: "i9" }]);
      expect((await store.listRows("issues", { scopeKey: "team:B" })).map((r) => r.id)).toEqual([
        "i2",
      ]);
      expect(await store.listRows("issues")).toHaveLength(2);

      await store.applyBatch({
        upserts: [],
        deletes: [{ table: "issues", id: "i1" }],
        cursor: { scopeKey: "team:A", seq: 5 },
        hydrated: [{ rootKind: "issue", rootId: "i9" }],
      });
      expect(await store.getRow("issues", "i1")).toBeNull();
      expect(await store.getCursors()).toEqual({ "team:A": 5 });
      expect(await store.listPendingHydration()).toEqual([]);
    });

    it("applyBatch is atomic: a bad batch changes nothing", async () => {
      const store = await make();
      await expect(
        store.applyBatch({
          upserts: [row("issues", "i1", "team:A")],
          deletes: [],
          cursor: { scopeKey: "team:A", seq: Number.NaN },
        }),
      ).rejects.toThrow();
      expect(await store.getRow("issues", "i1")).toBeNull();
      expect(await store.getCursors()).toEqual({});
    });

    it("rejects a body row whose rootId does not match its id, atomically", async () => {
      const store = await make();
      const mismatched = row("bodies", "b-bad", "team:A", {
        rootId: "other",
        content: {},
      });
      await expect(
        store.applyBatch({
          upserts: [row("issues", "i1", "team:A"), mismatched],
          deletes: [],
        }),
      ).rejects.toThrow(/rootId/);
      expect(await store.getRow("issues", "i1")).toBeNull();
      expect(await store.getRow("bodies", "b-bad")).toBeNull();

      await expect(store.enqueue(item("o-bad", "team:A"), mismatched)).rejects.toThrow(/rootId/);
      expect(await store.listOutbox()).toEqual([]);
      expect(await store.getRow("bodies", "b-bad")).toBeNull();

      await store.applyBatch({
        upserts: [
          row("bodies", "b-match", "team:A", { rootId: "b-match", content: {} }),
          row("bodies", "b-omitted", "team:A", { content: {} }),
        ],
        deletes: [],
      });
      expect(await store.getRow("bodies", "b-match")).not.toBeNull();
      expect(await store.getRow("bodies", "b-omitted")).not.toBeNull();
    });

    it("returns copies, so a caller cannot edit the store by mutating a result", async () => {
      const store = await make();
      await store.applyBatch({
        upserts: [row("issues", "i1", "team:A", { title: "A" })],
        deletes: [],
      });
      const first = await store.getRow("issues", "i1");
      first!.data.title = "changed";
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("A");
    });

    it("enqueue stores the item and the optimistic row together", async () => {
      const store = await make();
      await store.enqueue(item("o1", "team:A"), row("issues", "i1", "team:A", { title: "draft" }));
      expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["o1"]);
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("draft");
    });

    it("enqueue is atomic: a rejected item leaves no optimistic row", async () => {
      const store = await make();
      await store.enqueue(item("o1", "team:A"));
      await expect(
        store.enqueue(item("o1", "team:A"), row("issues", "i2", "team:A")),
      ).rejects.toThrow();
      expect(await store.getRow("issues", "i2")).toBeNull();
      expect(await store.listOutbox()).toHaveLength(1);
    });

    it("enqueue writes every row of an item that changes several, or none", async () => {
      const store = await make();
      await store.enqueue(item("o1", "team:A"), [
        row("issues", "i1", "team:A", { title: "one" }),
        row("issues", "i2", "team:A", { title: "two" }),
      ]);
      expect((await store.getRow("issues", "i1"))?.data.title).toBe("one");
      expect((await store.getRow("issues", "i2"))?.data.title).toBe("two");

      await expect(
        store.enqueue(item("o2", "team:A"), [
          row("issues", "i3", "team:A"),
          row("bodies", "b1", "team:A", { rootId: "other" }),
        ]),
      ).rejects.toThrow();
      expect(await store.getRow("issues", "i3")).toBeNull();
      expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["o1"]);
    });

    it("lists the outbox in createdAt order", async () => {
      const store = await make();
      await store.enqueue(item("late", "ws", 30));
      await store.enqueue(item("early", "ws", 10));
      await store.enqueue(item("mid", "ws", 20));
      expect((await store.listOutbox()).map((i) => i.operationId)).toEqual([
        "early",
        "mid",
        "late",
      ]);
    });

    it("bumps attempts and removes items", async () => {
      const store = await make();
      await store.enqueue(item("o1", "ws"));
      expect(await store.bumpAttempts("o1")).toBe(1);
      expect(await store.bumpAttempts("o1")).toBe(2);
      expect((await store.listOutbox())[0]?.attempts).toBe(2);
      await store.removeOutbox("o1");
      expect(await store.listOutbox()).toEqual([]);
    });

    it("reject moves an item to the rejected list and keeps its args", async () => {
      const store = await make();
      const queued = item("o1", "team:A");
      await store.enqueue(queued);
      await store.reject(queued, "VALIDATION", "Title is required", 99);
      expect(await store.listOutbox()).toEqual([]);
      expect(await store.listRejected()).toEqual([
        { ...queued, code: "VALIDATION", message: "Title is required", rejectedAt: 99 },
      ]);
      await store.dismissRejected("o1");
      expect(await store.listRejected()).toEqual([]);
    });

    it("purgeScope drops one scope and moves its outbox items to rejected", async () => {
      const store = await make();
      await store.applyBatch({
        upserts: [
          row("issues", "a1", "team:A"),
          row("statuses", "a2", "team:A"),
          row("issues", "b1", "team:B"),
        ],
        deletes: [],
        cursor: { scopeKey: "team:A", seq: 7 },
        hydrate: [
          { rootKind: "issue", rootId: "ha", scopeKey: "team:A" },
          { rootKind: "issue", rootId: "hb", scopeKey: "team:B" },
        ],
      });
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:B", seq: 2 } });
      const first = item("o1", "team:A", 1);
      const second = item("o2", "team:A", 2);
      await store.enqueue(first);
      await store.enqueue(second);
      await store.enqueue(item("o3", "team:B", 3));

      await store.purgeScope("team:A", 500);

      expect(await store.listRows("issues")).toHaveLength(1);
      expect(await store.listRows("statuses")).toEqual([]);
      expect(await store.getCursors()).toEqual({ "team:B": 2 });
      expect(await store.listPendingHydration()).toEqual([{ rootKind: "issue", rootId: "hb" }]);
      expect((await store.listOutbox()).map((i) => i.operationId)).toEqual(["o3"]);
      const rejected = await store.listRejected();
      expect(rejected.map((i) => i.operationId)).toEqual(["o1", "o2"]);
      expect(rejected[0]).toMatchObject({
        args: first.args,
        code: "ACCESS_LOST",
        message: "You lost access to this scope.",
        rejectedAt: 500,
      });
    });

    it("countQueues counts the outbox and the rejected list without listing them", async () => {
      const store = await make();
      expect(await store.countQueues()).toEqual({ outbox: 0, rejected: 0 });
      const first = item("o1", "team:A", 1);
      await store.enqueue(first);
      await store.enqueue(item("o2", "team:A", 2));
      await store.enqueue(item("o3", "team:B", 3));
      expect(await store.countQueues()).toEqual({ outbox: 3, rejected: 0 });
      await store.reject(first, "VALIDATION", "No", 9);
      expect(await store.countQueues()).toEqual({ outbox: 2, rejected: 1 });
      await store.removeOutbox("o2");
      expect(await store.countQueues()).toEqual({ outbox: 1, rejected: 1 });
      await store.purgeScope("team:B", 10);
      expect(await store.countQueues()).toEqual({ outbox: 0, rejected: 2 });
      await store.dismissRejected("o1");
      expect(await store.countQueues()).toEqual({ outbox: 0, rejected: 1 });
      await store.clear();
      expect(await store.countQueues()).toEqual({ outbox: 0, rejected: 0 });
    });

    it("countQueues always equals the lengths of the two lists", async () => {
      const store = await make();
      for (let n = 1; n <= 5; n += 1) await store.enqueue(item(`o${n}`, "ws", n));
      await store.reject(item("o2", "ws", 2), "X", "x", 1);
      await store.reject(item("o4", "ws", 4), "X", "x", 1);
      const [outbox, rejected, counts] = await Promise.all([
        store.listOutbox(),
        store.listRejected(),
        store.countQueues(),
      ]);
      expect(counts).toEqual({ outbox: outbox.length, rejected: rejected.length });
    });

    describe("child heads", () => {
      const head = (
        rootId: string,
        child: "body" | "comments",
        headRev: number,
        scopeKey = "team:A",
      ) => ({
        rootId,
        child,
        headRev,
        scopeKey,
      });

      it("stores a head per root and child, and the newest write wins", async () => {
        const store = await make();
        expect(await store.getChildHead("i1", "body")).toBeNull();
        await store.applyBatch({
          upserts: [],
          deletes: [],
          childHeads: [head("i1", "body", 4), head("i1", "comments", 6)],
        });
        expect(await store.getChildHead("i1", "body")).toBe(4);
        expect(await store.getChildHead("i1", "comments")).toBe(6);
        expect(await store.getChildHead("i2", "body")).toBeNull();
        await store.applyBatch({ upserts: [], deletes: [], childHeads: [head("i1", "body", 9)] });
        expect(await store.getChildHead("i1", "body")).toBe(9);
        expect(await store.getChildHead("i1", "comments")).toBe(6);
      });

      it("childHeadDeletes removes both heads of the root only", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [],
          deletes: [],
          childHeads: [head("i1", "body", 1), head("i1", "comments", 2), head("i2", "body", 3)],
        });
        await store.applyBatch({ upserts: [], deletes: [], childHeadDeletes: ["i1"] });
        expect(await store.getChildHead("i1", "body")).toBeNull();
        expect(await store.getChildHead("i1", "comments")).toBeNull();
        expect(await store.getChildHead("i2", "body")).toBe(3);
      });

      it("a batch that sets and deletes a head of one root keeps the set", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [],
          deletes: [],
          childHeads: [head("i1", "body", 5)],
          childHeadDeletes: ["i1"],
        });
        expect(await store.getChildHead("i1", "body")).toBe(5);
      });

      it("a bad head changes nothing", async () => {
        const store = await make();
        await expect(
          store.applyBatch({
            upserts: [row("issues", "i1", "team:A")],
            deletes: [],
            childHeads: [head("i1", "body", Number.NaN)],
          }),
        ).rejects.toThrow();
        expect(await store.getRow("issues", "i1")).toBeNull();
      });

      it("purgeScope drops the heads of the scope and keeps the others", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [],
          deletes: [],
          childHeads: [head("a", "body", 1, "team:A"), head("b", "body", 2, "team:B")],
        });
        await store.purgeScope("team:A", 1);
        expect(await store.getChildHead("a", "body")).toBeNull();
        expect(await store.getChildHead("b", "body")).toBe(2);
      });

      it("listBodiesToPrefetch returns issues with a body head and no stored body, newest first", async () => {
        const store = await make();
        const body = (id: string) => row("bodies", id, "team:A", { headRev: 1, content: {} });
        await store.applyBatch({
          upserts: [
            issue("a", "old", { updatedAt: 5 }),
            issue("b", "newest", { updatedAt: 90 }),
            issue("c", "tie one", { updatedAt: 50 }),
            issue("d", "tie two", { updatedAt: 50 }),
            issue("e", "stored body", { updatedAt: 100 }),
            issue("f", "no head", { updatedAt: 99 }),
            issue("g", "comments head only", { updatedAt: 98 }),
            issue("h", "archived", { updatedAt: 70, archivedAt: 71 }),
            issue("i", "text stamp", { updatedAt: "99" }),
            row("issues", "j", "team:B", { title: "no stamp" }),
            row("docs", "doc1", "team:A", { title: "a doc", updatedAt: 1000 }),
            body("e"),
          ],
          deletes: [],
          childHeads: [
            head("a", "body", 1),
            head("b", "body", 1),
            head("c", "body", 1),
            head("d", "body", 1),
            head("e", "body", 1),
            head("g", "comments", 1),
            head("h", "body", 1),
            head("i", "body", 1),
            head("j", "body", 1, "team:B"),
            head("doc1", "body", 1),
            head("ghost", "body", 1),
          ],
        });
        // Descending `updatedAt` (a missing or non-numeric one counts as 0), then ascending id.
        expect(await store.listBodiesToPrefetch(20)).toEqual(["b", "h", "c", "d", "a", "i", "j"]);
        expect(await store.listBodiesToPrefetch(3)).toEqual(["b", "h", "c"]);
        expect(await store.listBodiesToPrefetch(0)).toEqual([]);
      });

      it("listBodiesToPrefetch follows the body as it is stored, the head as it moves and a purge", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [issue("a", "A", { updatedAt: 2 }), issue("b", "B", { updatedAt: 1 })],
          deletes: [],
          childHeads: [head("a", "body", 1), head("b", "body", 1)],
        });
        expect(await store.listBodiesToPrefetch(20)).toEqual(["a", "b"]);
        await store.applyBatch({
          upserts: [row("bodies", "a", "team:A", { headRev: 1, content: {} })],
          deletes: [],
        });
        expect(await store.listBodiesToPrefetch(20)).toEqual(["b"]);
        await store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: "a" }] });
        expect(await store.listBodiesToPrefetch(20)).toEqual(["a", "b"]);
        await store.applyBatch({ upserts: [], deletes: [], childHeadDeletes: ["a"] });
        expect(await store.listBodiesToPrefetch(20)).toEqual(["b"]);
        await store.purgeScope("team:A", 1);
        expect(await store.listBodiesToPrefetch(20)).toEqual([]);
      });

      it("clear drops every head", async () => {
        const store = await make();
        await store.applyBatch({ upserts: [], deletes: [], childHeads: [head("a", "body", 1)] });
        await store.clear();
        expect(await store.getChildHead("a", "body")).toBeNull();
      });
    });

    describe("searchIssues", () => {
      it("matches word prefixes, folds case and diacritics", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [
            issue("i1", "Café menu redesign"),
            issue("i2", "Año nuevo"),
            issue("i3", "Naïve test 2"),
            issue("i4", "Unrelated"),
          ],
          deletes: [],
        });
        const ids = async (text: string) => (await store.searchIssues(text)).map((r) => r.id);
        expect(await ids("cafe")).toEqual(["i1"]);
        expect(await ids("CAF")).toEqual(["i1"]);
        expect(await ids("ano")).toEqual(["i2"]);
        expect(await ids("naive te")).toEqual(["i3"]);
        expect(await ids("redes caf")).toEqual(["i1"]);
        expect(await ids("afe")).toEqual([]);
        expect(await ids("cafe nuevo")).toEqual([]);
        expect(await ids("   ")).toEqual([]);
      });

      it("excludes archived issues and rows with no title", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [
            issue("i1", "Alpha"),
            issue("i2", "Alpha archived", { archivedAt: 5 }),
            row("issues", "i3", "team:A", {}),
          ],
          deletes: [],
        });
        expect((await store.searchIssues("alpha")).map((r) => r.id)).toEqual(["i1"]);
      });

      it("sorts by updatedAt DESC then id ASC and returns at most 50", async () => {
        const store = await make();
        const rows = [
          issue("b", "Task", { updatedAt: 5 }),
          issue("a", "Task", { updatedAt: 5 }),
          issue("c", "Task", { updatedAt: 9 }),
        ];
        for (let i = 0; i < 60; i += 1)
          rows.push(issue(`z${String(i).padStart(2, "0")}`, "Task", { updatedAt: 1 }));
        await store.applyBatch({ upserts: rows, deletes: [] });
        const found = await store.searchIssues("task");
        expect(found).toHaveLength(50);
        expect(found.slice(0, 3).map((r) => r.id)).toEqual(["c", "a", "b"]);
        expect(found[3]?.id).toBe("z00");
      });
    });

    describe("searchIssues by identifier", () => {
      const workspace = (data: Record<string, unknown> = { issuePrefix: "RUM" }) =>
        row("workspaces", "w1", "ws", data);
      const seeded = async (upserts: LocalRow[]) => {
        const store = await make();
        await store.applyBatch({ upserts, deletes: [] });
        return async (text: string) => (await store.searchIssues(text)).map((r) => r.id);
      };

      it("matches the <prefix>-<number> key by a case-insensitive prefix", async () => {
        const ids = await seeded([
          workspace(),
          issue("i1", "Alpha", { number: 7 }),
          issue("i2", "Beta", { number: 12 }),
          issue("i3", "Gamma", { number: 1 }),
          issue("i4", "Unnumbered draft"),
          issue("i5", "Archived", { number: 70, archivedAt: 5 }),
        ]);
        expect(await ids("RUM-7")).toEqual(["i1"]);
        expect(await ids("rum-7")).toEqual(["i1"]);
        expect(await ids("  Rum-1 ")).toEqual(["i2", "i3"]);
        expect(await ids("um-7")).toEqual([]);
        expect(await ids("rum-999")).toEqual([]);
      });

      it("reads wildcards and punctuation literally", async () => {
        const ids = await seeded([workspace(), issue("i1", "Alpha", { number: 7 })]);
        for (const text of ["RUM-%", "RUM-_", "rum%", "rum-\\", "-", "---", '"', "%"])
          expect(await ids(text), `"${text}" matches nothing`).toEqual([]);
      });

      it("lists a title and key hit once, newest first, at most 50", async () => {
        const both = await seeded([workspace(), issue("i1", "RUM 1 report", { number: 1 })]);
        expect(await both("rum-1")).toEqual(["i1"]);

        const upserts = [
          workspace(),
          issue("b", "Task", { number: 101, updatedAt: 5 }),
          issue("a", "Task", { number: 102, updatedAt: 5 }),
          issue("c", "rum 1 by title", { updatedAt: 9 }),
        ];
        for (let i = 0; i < 60; i += 1)
          upserts.push(
            issue(`z${String(i).padStart(2, "0")}`, "Task", { number: 103 + i, updatedAt: 1 }),
          );
        const found = await (await seeded(upserts))("rum-1");
        expect(found).toHaveLength(50);
        expect(found.slice(0, 4)).toEqual(["c", "a", "b", "z00"]);
      });

      it("matches titles only while the workspace has no prefix", async () => {
        const numbered = issue("i1", "Alpha", { number: 7 });
        const missing = await seeded([numbered]);
        expect(await missing("rum-7")).toEqual([]);
        expect(await missing("alpha")).toEqual(["i1"]);

        const empty = await seeded([workspace({ issuePrefix: "" }), numbered]);
        expect(await empty("-7")).toEqual([]);
        expect(await empty("alpha")).toEqual(["i1"]);
      });
    });

    describe("searchDocs", () => {
      it("matches word prefixes of doc titles and never returns issues", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [
            doc("d1", "Café guide"),
            doc("d2", "Release checklist"),
            issue("i1", "Café issue"),
          ],
          deletes: [],
        });
        const ids = async (text: string) => (await store.searchDocs(text)).map((r) => r.id);
        expect(await ids("cafe")).toEqual(["d1"]);
        expect(await ids("rel chec")).toEqual(["d2"]);
        expect(await ids("afe")).toEqual([]);
        expect((await store.searchIssues("cafe")).map((r) => r.id)).toEqual(["i1"]);
      });

      it("excludes archived docs and follows renames and deletes", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [doc("d1", "Alpha"), doc("d2", "Alpha old", { archivedAt: 5 })],
          deletes: [],
        });
        expect((await store.searchDocs("alpha")).map((r) => r.id)).toEqual(["d1"]);
        await store.applyBatch({ upserts: [doc("d1", "Beta")], deletes: [] });
        expect(await store.searchDocs("alpha")).toEqual([]);
        expect((await store.searchDocs("beta")).map((r) => r.id)).toEqual(["d1"]);
        await store.applyBatch({ upserts: [], deletes: [{ table: "docs", id: "d1" }] });
        expect(await store.searchDocs("beta")).toEqual([]);
      });

      it("purgeScope drops the departed scope's hits and keeps the others", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [doc("d1", "Shared plan"), row("docs", "d2", "ws", { title: "Shared plan" })],
          deletes: [],
        });
        expect((await store.searchDocs("shared")).map((r) => r.id).sort()).toEqual(["d1", "d2"]);
        await store.purgeScope("team:A", 1);
        expect((await store.searchDocs("shared")).map((r) => r.id)).toEqual(["d2"]);
      });
    });

    describe("offline doc drafts", () => {
      const draft = (docId: string, text: string, extra: Record<string, unknown> = {}) => ({
        docId,
        scopeKey: "team:A",
        baseBodyRev: 3,
        baseContent: { type: "doc", content: [{ type: "paragraph" }] },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt: 100,
        ...extra,
      });

      it("round-trips a draft and lists it, optionally by scope", async () => {
        const store = await make();
        expect(await store.getOfflineDraft("d1")).toBeNull();
        await store.putOfflineDraft(draft("d1", "mine"));
        await store.putOfflineDraft(draft("d2", "other", { scopeKey: "ws" }));
        expect(await store.getOfflineDraft("d1")).toEqual(draft("d1", "mine"));
        expect((await store.listOfflineDrafts()).map((d) => d.docId).sort()).toEqual(["d1", "d2"]);
        expect((await store.listOfflineDrafts({ scopeKey: "ws" })).map((d) => d.docId)).toEqual([
          "d2",
        ]);
      });

      it("a second put keeps the first base and replaces the draft", async () => {
        const store = await make();
        await store.putOfflineDraft(draft("d1", "first"));
        await store.putOfflineDraft(
          draft("d1", "second", { baseBodyRev: 9, baseContent: { type: "doc" }, updatedAt: 200 }),
        );
        expect(await store.getOfflineDraft("d1")).toEqual(
          draft("d1", "second", { updatedAt: 200 }),
        );
      });

      it("a rebase replaces only the base, and a missing draft is not an error", async () => {
        const store = await make();
        const baseContent = { type: "doc", content: [{ type: "paragraph" }] };
        await store.putOfflineDraft(draft("d1", "mine"));
        await store.rebaseOfflineDraft("d1", baseContent);
        await store.rebaseOfflineDraft("missing", baseContent);
        expect(await store.listOfflineDrafts()).toEqual([draft("d1", "mine", { baseContent })]);
      });

      it("deletes a draft", async () => {
        const store = await make();
        await store.putOfflineDraft(draft("d1", "mine"));
        await store.deleteOfflineDraft("d1");
        expect(await store.getOfflineDraft("d1")).toBeNull();
        await store.deleteOfflineDraft("d1");
      });

      it("purgeScope never destroys a draft: the member's unsynced words wait for an export", async () => {
        const store = await make();
        await store.putOfflineDraft(draft("d1", "mine"));
        await store.purgeScope("team:A", 1);
        expect((await store.getOfflineDraft("d1"))?.draftContent).toEqual(
          draft("d1", "mine").draftContent,
        );
      });

      it("clear removes drafts too", async () => {
        const store = await make();
        await store.putOfflineDraft(draft("d1", "mine"));
        await store.clear();
        expect(await store.listOfflineDrafts()).toEqual([]);
      });
    });

    describe("searchNotes", () => {
      it("matches word prefixes of the title and the excerpt, diacritics folded", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [
            note("n1", "Café standup", "Ship the notes layer"),
            note("n2", "", "Reunión semanal con diseño"),
            doc("d1", "Café guide"),
            issue("i1", "Café issue"),
          ],
          deletes: [],
        });
        const ids = async (text: string) => (await store.searchNotes(text)).map((r) => r.id);
        expect(await ids("cafe")).toEqual(["n1"]);
        expect(await ids("ship lay")).toEqual(["n1"]);
        expect(await ids("reunion")).toEqual(["n2"]);
        expect(await ids("afe")).toEqual([]);
      });

      it("excludes archived notes and follows edits and deletes", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [note("n1", "Alpha", "first"), note("n2", "Alpha old", "x", { archivedAt: 5 })],
          deletes: [],
        });
        expect((await store.searchNotes("alpha")).map((r) => r.id)).toEqual(["n1"]);
        await store.applyBatch({ upserts: [note("n1", "Beta", "second")], deletes: [] });
        expect(await store.searchNotes("alpha")).toEqual([]);
        expect(await store.searchNotes("first")).toEqual([]);
        expect((await store.searchNotes("second")).map((r) => r.id)).toEqual(["n1"]);
        await store.applyBatch({ upserts: [], deletes: [{ table: "notes", id: "n1" }] });
        expect(await store.searchNotes("beta")).toEqual([]);
      });

      it("matches a cached note body word past character 240 and follows body updates and deletes", async () => {
        const store = await make();
        const long = `${"prefix ".repeat(40)}needletoken`;
        const body = (id: string, text: string) =>
          row("bodies", id, "user:m1", {
            rootId: id,
            rev: 1,
            headRev: 1,
            schemaVersion: 1,
            content: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text }] }],
            },
          });
        await store.applyBatch({
          upserts: [note("n1", "Short title", "short excerpt"), body("n1", long)],
          deletes: [],
        });
        expect(long.length).toBeGreaterThan(240);
        expect((await store.searchNotes("needletoken")).map((r) => r.id)).toEqual(["n1"]);
        // A metadata edit keeps the cached body searchable.
        await store.applyBatch({ upserts: [note("n1", "Renamed", "other")], deletes: [] });
        expect((await store.searchNotes("needletoken")).map((r) => r.id)).toEqual(["n1"]);
        await store.applyBatch({
          upserts: [body("n1", `${"x ".repeat(260)}replacementword`)],
          deletes: [],
        });
        expect(await store.searchNotes("needletoken")).toEqual([]);
        expect((await store.searchNotes("replacementword")).map((r) => r.id)).toEqual(["n1"]);
        await store.applyBatch({
          upserts: [],
          deletes: [{ table: "bodies", id: "n1" }],
        });
        expect(await store.searchNotes("replacementword")).toEqual([]);
        expect((await store.searchNotes("renamed")).map((r) => r.id)).toEqual(["n1"]);
      });

      it("purgeScope drops the departed scope's notes and hits and keeps the others", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [
            note("n1", "Shared plan", ""),
            row("notes", "n2", "user:m2", { title: "Shared plan" }),
          ],
          deletes: [],
        });
        expect((await store.searchNotes("shared")).map((r) => r.id).sort()).toEqual(["n1", "n2"]);
        await store.purgeScope("user:m1", 1);
        expect((await store.searchNotes("shared")).map((r) => r.id)).toEqual(["n2"]);
        expect((await store.listRows("notes")).map((r) => r.id)).toEqual(["n2"]);
      });
    });

    describe("offline note drafts", () => {
      const draft = (noteId: string, text: string, extra: Record<string, unknown> = {}) => ({
        noteId,
        scopeKey: "user:m1",
        baseBodyRev: 0,
        baseContent: { type: "doc", content: [{ type: "paragraph" }] },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt: 100,
        ...extra,
      });

      it("round-trips a draft and lists it, optionally by scope", async () => {
        const store = await make();
        expect(await store.getOfflineNoteDraft("n1")).toBeNull();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        await store.putOfflineNoteDraft(draft("n2", "other", { scopeKey: "user:m2" }));
        expect(await store.getOfflineNoteDraft("n1")).toEqual(draft("n1", "mine"));
        expect((await store.listOfflineNoteDrafts()).map((d) => d.noteId).sort()).toEqual([
          "n1",
          "n2",
        ]);
        expect(
          (await store.listOfflineNoteDrafts({ scopeKey: "user:m2" })).map((d) => d.noteId),
        ).toEqual(["n2"]);
      });

      it("a second put keeps the first base and replaces the draft", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "first"));
        await store.putOfflineNoteDraft(
          draft("n1", "second", { baseBodyRev: 9, baseContent: { type: "doc" }, updatedAt: 200 }),
        );
        expect(await store.getOfflineNoteDraft("n1")).toEqual(
          draft("n1", "second", { updatedAt: 200 }),
        );
      });

      it("a rebase replaces only the base, and a missing draft is not an error", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        const baseContent = { type: "doc", content: [{ type: "paragraph" }] };
        await store.rebaseOfflineNoteDraft("n1", baseContent);
        await store.rebaseOfflineNoteDraft("missing", baseContent);
        expect(await store.listOfflineNoteDrafts()).toEqual([draft("n1", "mine", { baseContent })]);
      });

      it("deletes a draft", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        await store.deleteOfflineNoteDraft("n1");
        expect(await store.getOfflineNoteDraft("n1")).toBeNull();
        await store.deleteOfflineNoteDraft("n1");
      });

      it("keeps note drafts and doc drafts apart", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        expect(await store.listOfflineDrafts()).toEqual([]);
      });

      it("purgeScope never destroys a draft: the member's unsynced words wait for an export", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        await store.purgeScope("user:m1", 1);
        expect((await store.getOfflineNoteDraft("n1"))?.draftContent).toEqual(
          draft("n1", "mine").draftContent,
        );
      });

      it("clear removes note drafts too", async () => {
        const store = await make();
        await store.putOfflineNoteDraft(draft("n1", "mine"));
        await store.clear();
        expect(await store.listOfflineNoteDrafts()).toEqual([]);
      });
    });

    describe("getRows and applyBatchChecked", () => {
      it("getRows answers in input order, null for a missing key, and a token", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [row("issues", "i1", "team:A"), row("docs", "d1", "team:A")],
          deletes: [],
        });
        const { rows, token } = await store.getRows([
          { table: "docs", id: "d1" },
          { table: "issues", id: "missing" },
          { table: "issues", id: "i1" },
        ]);
        expect(rows.map((r) => r && `${r.table}:${r.id}`)).toEqual(["docs:d1", null, "issues:i1"]);
        expect(typeof token).toBe("string");
        expect((await store.getRows([])).rows).toEqual([]);
      });

      it("a token commits once, then goes stale when rows change", async () => {
        const store = await make();
        const { token } = await store.getRows([{ table: "issues", id: "i1" }]);
        expect(
          await store.applyBatchChecked(
            { upserts: [row("issues", "i1", "team:A")], deletes: [] },
            token,
          ),
        ).toEqual({ committed: true });
        expect(await store.getRow("issues", "i1")).not.toBeNull();
        // The commit changed rows, so the same token is now stale.
        expect(
          await store.applyBatchChecked(
            { upserts: [row("issues", "i2", "team:A")], deletes: [] },
            token,
          ),
        ).toEqual({ committed: false });
        expect(await store.getRow("issues", "i2")).toBeNull();
      });

      it("a stale token changes nothing, cursors and hydration included", async () => {
        const store = await make();
        const { token } = await store.getRows([]);
        await store.applyBatch({ upserts: [row("issues", "i1", "team:A")], deletes: [] });
        const result = await store.applyBatchChecked(
          {
            upserts: [row("issues", "i9", "team:A")],
            deletes: [{ table: "issues", id: "i1" }],
            cursor: { scopeKey: "team:A", seq: 9 },
            hydrate: [{ rootKind: "issue", rootId: "x", scopeKey: "team:A" }],
          },
          token,
        );
        expect(result).toEqual({ committed: false });
        expect(await store.getRow("issues", "i9")).toBeNull();
        expect(await store.getRow("issues", "i1")).not.toBeNull();
        expect(await store.getCursors()).toEqual({});
        expect(await store.listPendingHydration()).toEqual([]);
      });

      it("every write that changes rows moves the token", async () => {
        const store = await make();
        const stale = async (token: string) =>
          (
            await store.applyBatchChecked(
              { upserts: [], deletes: [{ table: "t", id: "x" }] },
              token,
            )
          ).committed === false;
        const fresh = async () => (await store.getRows([])).token;

        let token = await fresh();
        await store.applyBatch({ upserts: [row("issues", "i1", "team:A")], deletes: [] });
        expect(await stale(token)).toBe(true);

        token = await fresh();
        await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i1" }] });
        expect(await stale(token)).toBe(true);

        token = await fresh();
        await store.enqueue(item("o1", "team:A"), row("issues", "i2", "team:A"));
        expect(await stale(token)).toBe(true);

        token = await fresh();
        await store.purgeScope("team:A", 1);
        expect(await stale(token)).toBe(true);

        token = await fresh();
        await store.clear();
        expect(await stale(token)).toBe(true);
      });

      it("a write that leaves rows alone keeps the token", async () => {
        const store = await make();
        await store.applyBatch({ upserts: [row("issues", "i1", "team:A")], deletes: [] });
        const { token } = await store.getRows([{ table: "issues", id: "i1" }]);

        await store.applyBatch({
          upserts: [],
          deletes: [],
          cursor: { scopeKey: "team:A", seq: 1 },
        });
        await store.applyBatch({
          upserts: [],
          deletes: [],
          hydrate: [{ rootKind: "issue", rootId: "i7", scopeKey: "team:A" }],
          childHeads: [{ rootId: "i1", child: "body", headRev: 2, scopeKey: "team:A" }],
        });
        await store.setAccessState({ accessVersion: 1, scopes: ["team:A"] });
        await store.enqueue(item("o1", "team:A"));
        await store.bumpAttempts("o1");
        await store.removeOutbox("o1");
        await store.putOfflineDraft({
          docId: "d1",
          scopeKey: "team:A",
          baseBodyRev: 0,
          baseContent: {},
          draftContent: {},
          updatedAt: 1,
        });
        await store.getRow("issues", "i1");
        await store.getRows([{ table: "issues", id: "i1" }]);

        expect((await store.getRows([])).token).toBe(token);
        expect(
          await store.applyBatchChecked(
            { upserts: [row("issues", "i2", "team:A")], deletes: [] },
            token,
          ),
        ).toEqual({ committed: true });
      });

      it("a batch that fails keeps the token and changes nothing", async () => {
        const store = await make();
        const { token } = await store.getRows([]);
        await expect(
          store.applyBatchChecked(
            {
              upserts: [row("issues", "i1", "team:A")],
              deletes: [],
              cursors: [
                { scopeKey: "team:A", seq: 3 },
                { scopeKey: "team:B", seq: Number.NaN },
              ],
            },
            token,
          ),
        ).rejects.toThrow();
        expect(await store.getRow("issues", "i1")).toBeNull();
        expect(await store.getCursors()).toEqual({});
        expect((await store.getRows([])).token).toBe(token);
      });

      it("cursors commit every scope with the rows, and cursor is still applied", async () => {
        const store = await make();
        const { token } = await store.getRows([]);
        expect(
          await store.applyBatchChecked(
            {
              upserts: [row("issues", "i1", "team:A")],
              deletes: [],
              cursor: { scopeKey: "team:C", seq: 7 },
              cursors: [
                { scopeKey: "team:A", seq: 3 },
                { scopeKey: "team:B", seq: 5 },
              ],
            },
            token,
          ),
        ).toEqual({ committed: true });
        expect(await store.getCursors()).toEqual({ "team:A": 3, "team:B": 5, "team:C": 7 });
      });

      it("applyBatch honors cursors too", async () => {
        const store = await make();
        await store.applyBatch({
          upserts: [],
          deletes: [],
          cursors: [
            { scopeKey: "team:A", seq: 1 },
            { scopeKey: "team:B", seq: 2 },
          ],
        });
        expect(await store.getCursors()).toEqual({ "team:A": 1, "team:B": 2 });
      });

      it("an empty batch commits against a current token without moving it", async () => {
        const store = await make();
        const { token } = await store.getRows([]);
        expect(await store.applyBatchChecked({ upserts: [], deletes: [] }, token)).toEqual({
          committed: true,
        });
        expect((await store.getRows([])).token).toBe(token);
      });

      it("a token from another store never commits", async () => {
        const first = await make();
        const second = await make();
        const { token } = await first.getRows([]);
        expect(
          await second.applyBatchChecked(
            { upserts: [row("issues", "i1", "team:A")], deletes: [] },
            token,
          ),
        ).toEqual({ committed: false });
        expect(await second.getRow("issues", "i1")).toBeNull();
      });

      it("a body write in a checked batch indexes like applyBatch", async () => {
        const store = await make();
        const { token } = await store.getRows([]);
        await store.applyBatchChecked(
          {
            upserts: [issue("i1", "Alpha"), row("bodies", "i1", "team:A", { content: {} })],
            deletes: [],
          },
          token,
        );
        expect((await store.searchIssues("alp")).map((r) => r.id)).toEqual(["i1"]);
        expect(await store.getRow("bodies", "i1")).not.toBeNull();
      });
    });

    it("clear empties everything, outbox and rejected included", async () => {
      const store = await make();
      await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
      await store.applyBatch({
        upserts: [row("issues", "i1", "ws")],
        deletes: [],
        cursor: { scopeKey: "ws", seq: 1 },
        hydrate: [{ rootKind: "issue", rootId: "x", scopeKey: "ws" }],
      });
      await store.enqueue(item("o1", "ws"));
      const rejected = item("o2", "ws");
      await store.enqueue(rejected);
      await store.reject(rejected, "VALIDATION", "no", 1);

      await store.clear();

      expect(await store.getAccessState()).toBeNull();
      expect(await store.getCursors()).toEqual({});
      expect(await store.listRows("issues")).toEqual([]);
      expect(await store.listOutbox()).toEqual([]);
      expect(await store.listRejected()).toEqual([]);
      expect(await store.listPendingHydration()).toEqual([]);
    });
  });
}

/** The Web Locks behavior the store uses: exclusive named locks, `ifAvailable`, `signal`, a FIFO queue. */
export class FakeLocks implements LockManagerLike {
  private held = new Set<string>();
  private waiting = new Map<string, { grant: () => void }[]>();

  isHeld(name: string): boolean {
    return this.held.has(name);
  }

  async request<T>(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T> {
    if (options.signal?.aborted === true) {
      throw new DOMException("The request was aborted", "AbortError");
    }
    if (this.held.has(name)) {
      if (options.ifAvailable === true) return callback(null);
      // The releasing request hands the lock over without freeing it, so no other request slips in.
      await new Promise<void>((resolve, reject) => {
        const entry = { grant: resolve };
        this.waiting.set(name, [...(this.waiting.get(name) ?? []), entry]);
        options.signal?.addEventListener("abort", () => {
          this.waiting.set(
            name,
            (this.waiting.get(name) ?? []).filter((other) => other !== entry),
          );
          reject(new DOMException("The request was aborted", "AbortError"));
        });
      });
    } else {
      this.held.add(name);
    }
    try {
      return await callback({ name });
    } finally {
      const next = this.waiting.get(name)?.shift();
      if (next === undefined) this.held.delete(name);
      else next.grant();
    }
  }
}
export { FakeBroadcastNetwork, FakeLockManager } from "./web-sqlite/fakes";

export {
  countLegacyOutboxes,
  holdLegacyTabLock,
  writeLegacyOutbox,
  type LegacyOutboxInput,
} from "./legacy-outbox-fixture";
