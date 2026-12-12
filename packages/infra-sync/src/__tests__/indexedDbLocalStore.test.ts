import { IDBFactory } from "fake-indexeddb";
import type { LocalRow, OutboxItem } from "@rumik/domain/repositories";
import { describe, expect, it, vi } from "vitest";
import {
  IndexedDbLocalStore,
  type IndexedDbLocalStoreOptions,
  type LockManagerLike,
} from "../indexed-db-local-store";
import { runLocalStoreContract } from "../testing";

/** The Web Locks behavior the store uses: exclusive named locks, `ifAvailable`, release on return. */
class FakeLocks implements LockManagerLike {
  private held = new Set<string>();
  private waiting = new Map<string, (() => void)[]>();

  isHeld(name: string): boolean {
    return this.held.has(name);
  }

  async request<T>(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T> {
    if (this.held.has(name)) {
      if (options.ifAvailable === true) return callback(null);
      await new Promise<void>((resolve) => {
        this.waiting.set(name, [...(this.waiting.get(name) ?? []), resolve]);
      });
    }
    this.held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.held.delete(name);
      this.waiting.get(name)?.shift()?.();
    }
  }
}

type World = { indexedDB: IDBFactory; locks: FakeLocks };
const world = (): World => ({ indexedDB: new IDBFactory(), locks: new FakeLocks() });

const profile = { deploymentUrl: "https://a.convex.cloud", userId: "u1", workspaceId: "w1" };

let tabCounter = 0;
function open(
  w: World,
  overrides: Partial<IndexedDbLocalStoreOptions> = {},
): Promise<IndexedDbLocalStore> {
  tabCounter += 1;
  return IndexedDbLocalStore.open({
    ...profile,
    indexedDB: w.indexedDB,
    locks: w.locks,
    tabId: `tab${tabCounter}`,
    ...overrides,
  });
}

const item = (operationId: string, createdAt = 1, scopeKey = "team:A"): OutboxItem => ({
  operationId,
  fn: "issues:update",
  args: { operationId, title: `text of ${operationId}` },
  scopeKey,
  createdAt,
  attempts: 0,
});

const issueRow = (id: string, title: string, scopeKey = "team:A"): LocalRow => ({
  table: "issues",
  id,
  scopeKey,
  rev: 1,
  data: { id, scopeKey, title },
});

const ids = async (store: IndexedDbLocalStore) =>
  (await store.listOutbox()).map((queued) => queued.operationId);

/** What is on disk, read straight from IndexedDB: the optimistic rows each record still holds. */
async function storedOptimistic(w: World): Promise<string[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = w.indexedDB.open("rumik-web-outbox", 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const records = await new Promise<{ optimistic: [string, LocalRow][] }[]>((resolve, reject) => {
    const request = db.transaction("outboxes").objectStore("outboxes").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return records.flatMap((record) => record.optimistic.map(([operationId]) => operationId));
}

runLocalStoreContract(async () => open(world()));

describe("IndexedDbLocalStore persistence", () => {
  it("restores the outbox, the rejected list and the optimistic rows after a reload", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1", 1), issueRow("i1", "typed offline"));
    await first.enqueue(item("op2", 2));
    await first.enqueue(item("op3", 3));
    await first.bumpAttempts("op2");
    await first.reject(item("op3", 3), "CONFLICT", "stale", 9);
    await first.close();

    const reloaded = await open(w);
    expect(await ids(reloaded)).toEqual(["op1", "op2"]);
    expect((await reloaded.listOutbox())[1]?.attempts).toBe(1);
    expect(
      (await reloaded.listRejected()).map((r) => [r.operationId, r.code, r.rejectedAt]),
    ).toEqual([["op3", "CONFLICT", 9]]);
    expect((await reloaded.getRow("issues", "i1"))?.data.title).toBe("typed offline");
  });

  it("does not persist rows that bootstrap again: only the queued writes' rows come back", async () => {
    const w = world();
    const first = await open(w);
    await first.applyBatch({ upserts: [issueRow("i9", "from the server")], deletes: [] });
    await first.setAccessState({ accessVersion: 1, scopes: ["team:A"] });
    await first.enqueue(item("op1"), issueRow("i1", "queued"));
    await first.close();

    const reloaded = await open(w);
    expect(await reloaded.getRow("issues", "i9")).toBeNull();
    expect(await reloaded.getAccessState()).toBeNull();
    expect(await reloaded.getCursors()).toEqual({});
    expect(await reloaded.getRow("issues", "i1")).not.toBeNull();
  });

  it("restores the optimistic rows so that the newest queued write wins", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1", 1), issueRow("i1", "first edit"));
    await first.enqueue(item("op2", 2), issueRow("i1", "second edit"));
    await first.close();

    const reloaded = await open(w);
    expect((await reloaded.getRow("issues", "i1"))?.data.title).toBe("second edit");
  });

  it("keeps an empty tab from leaving a record behind", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1"));
    await first.removeOutbox("op1");
    await first.close();

    const second = await open(w);
    expect(await second.adoptOrphans()).toBe(0);
  });
});

describe("IndexedDbLocalStore optimistic rows (AC25)", () => {
  it("drops the stored optimistic row of an item that was pushed", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1"), issueRow("i1", "queued"));
    await first.enqueue(item("op2"));
    await first.removeOutbox("op1");
    expect(await storedOptimistic(w)).toEqual([]);
    await first.close();

    const reloaded = await open(w);
    expect(await ids(reloaded)).toEqual(["op2"]);
    expect(await reloaded.getRow("issues", "i1")).toBeNull();
  });

  it("drops the stored optimistic row of an item that was rejected", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1"), issueRow("i1", "queued"));
    await first.enqueue(item("op2"));
    await first.reject(item("op1"), "FORBIDDEN", "no", 5);
    expect(await storedOptimistic(w)).toEqual([]);
    await first.close();

    const reloaded = await open(w);
    expect(await reloaded.getRow("issues", "i1")).toBeNull();
    expect((await reloaded.listRejected()).map((r) => r.operationId)).toEqual(["op1"]);
  });

  it("drops the stored optimistic rows of the items a purge moved to rejected", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1", 1, "team:A"), issueRow("i1", "queued"));
    await first.enqueue(item("op2", 2, "team:B"), issueRow("i2", "other scope", "team:B"));
    await first.purgeScope("team:A", 7);
    expect(await storedOptimistic(w)).toEqual(["op2"]);
    await first.close();

    const reloaded = await open(w);
    expect(await ids(reloaded)).toEqual(["op2"]);
    expect(await reloaded.getRow("issues", "i1")).toBeNull();
    expect(await reloaded.getRow("issues", "i2")).not.toBeNull();
    expect((await reloaded.listRejected()).map((r) => [r.operationId, r.code])).toEqual([
      ["op1", "ACCESS_LOST"],
    ]);
  });

  it("keeps a dismissed rejection out of the next load", async () => {
    const w = world();
    const first = await open(w);
    await first.enqueue(item("op1"));
    await first.reject(item("op1"), "CONFLICT", "stale", 5);
    await first.dismissRejected("op1");
    await first.close();

    expect(await (await open(w)).listRejected()).toEqual([]);
  });
});

describe("IndexedDbLocalStore tabs (AC23)", () => {
  it("never adopts the outbox of a tab that is still open", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1"), issueRow("i1", "queued"));

    const tabB = await open(w);
    expect(await tabB.adoptOrphans()).toBe(0);
    expect(await ids(tabB)).toEqual([]);
    expect(await ids(tabA)).toEqual(["op1"]);
  });

  it("adopts the outbox, rejected list and optimistic rows of a closed tab", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1", 1), issueRow("i1", "queued"));
    await tabA.enqueue(item("op2", 2));
    await tabA.reject(item("op2", 2), "CONFLICT", "stale", 4);
    await tabA.close();

    const tabB = await open(w);
    expect(await ids(tabB)).toEqual(["op1"]);
    expect((await tabB.listRejected()).map((r) => r.operationId)).toEqual(["op2"]);
    expect((await tabB.getRow("issues", "i1"))?.data.title).toBe("queued");
  });

  it("adopts a tab that closes after this one opened", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1"));
    const tabB = await open(w);
    expect(await tabB.adoptOrphans()).toBe(0);

    await tabA.close();
    expect(await tabB.adoptOrphans()).toBe(1);
    expect(await ids(tabB)).toEqual(["op1"]);
  });

  it("hands the adopted items over once: a third tab finds nothing", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1"));
    await tabA.close();

    const tabB = await open(w);
    const tabC = await open(w);
    expect(await ids(tabB)).toEqual(["op1"]);
    expect(await ids(tabC)).toEqual([]);
  });

  it("lets only one of two tabs adopt the same closed tab, even at the same time", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1"));
    await dead.enqueue(item("op2", 2));
    await dead.close();

    // Both open at once: each runs its own adoption pass inside `open`.
    const [tabB, tabC] = await Promise.all([open(w), open(w)]);
    const all = [...(await ids(tabB)), ...(await ids(tabC))].sort();
    expect(all).toEqual(["op1", "op2"]);
  });

  it("merges an adopted item that this tab already holds once", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1", 1));
    await tabA.close();
    const tabB = await open(w, { adoptOnOpen: false });
    await tabB.enqueue(item("op1", 1));
    await tabB.adoptOrphans();
    expect(await ids(tabB)).toEqual(["op1"]);
  });

  it("merges adopted items into createdAt order", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("old", 1));
    await tabA.enqueue(item("late", 30));
    await tabA.close();
    const tabB = await open(w, { adoptOnOpen: false });
    await tabB.enqueue(item("mid", 10));
    await tabB.adoptOrphans();
    expect(await ids(tabB)).toEqual(["old", "mid", "late"]);
  });

  it("holds a lock named after the tab for its lifetime and releases it on close", async () => {
    const w = world();
    const tab = await open(w, { tabId: "t-lock" });
    const lockName = `rumik-outbox:${JSON.stringify([
      profile.deploymentUrl,
      profile.userId,
      profile.workspaceId,
      "t-lock",
    ])}`;
    const held = () => w.locks.isHeld(lockName);
    expect(held()).toBe(true);
    await tab.close();
    expect(held()).toBe(false);
  });

  it("does not write after it was closed", async () => {
    const w = world();
    const tab = await open(w);
    await tab.close();
    await tab.enqueue(item("late"));
    const next = await open(w);
    expect(await ids(next)).toEqual([]);
  });
});

describe("IndexedDbLocalStore isolation (AC24)", () => {
  const closedTabWithItem = async (w: World) => {
    const tab = await open(w);
    await tab.enqueue(item("op1"), issueRow("i1", "private text"));
    await tab.close();
  };

  it.each([
    ["another user", { userId: "u2" }],
    ["another workspace", { workspaceId: "w2" }],
    ["another deployment", { deploymentUrl: "https://b.convex.cloud" }],
  ])("never lets %s read or adopt it", async (_label, other) => {
    const w = world();
    await closedTabWithItem(w);
    const stranger = await open(w, other);
    expect(await stranger.adoptOrphans()).toBe(0);
    expect(await ids(stranger)).toEqual([]);
    expect(await stranger.getRow("issues", "i1")).toBeNull();
    // The owner still finds it.
    expect(await ids(await open(w))).toEqual(["op1"]);
  });

  it("deletes every record of the user on sign-out, any workspace or tab, and no other user's", async () => {
    const w = world();
    await closedTabWithItem(w);
    const otherWorkspace = await open(w, { workspaceId: "w2" });
    await otherWorkspace.enqueue(item("op-w2"));
    await otherWorkspace.close();
    const otherUser = await open(w, { userId: "u2" });
    await otherUser.enqueue(item("op-u2"));
    await otherUser.close();

    const current = await open(w, { adoptOnOpen: false });
    await current.enqueue(item("op-live"));
    await current.clear();
    expect(await ids(current)).toEqual([]);
    await current.close();

    expect(await ids(await open(w))).toEqual([]);
    expect(await ids(await open(w, { workspaceId: "w2" }))).toEqual([]);
    expect(await ids(await open(w, { userId: "u2" }))).toEqual(["op-u2"]);
  });
});

describe("IndexedDbLocalStore when IndexedDB fails", () => {
  it("keeps the queue in memory and reports the failure", async () => {
    const w = world();
    const onPersistError = vi.fn();
    const tab = await open(w, { onPersistError });
    await tab.enqueue(item("op1"));
    // Closing the database makes every later transaction throw, as a revoked or full store would.
    (tab as unknown as { db: { close(): void } }).db.close();

    await expect(tab.enqueue(item("op2", 2), issueRow("i2", "queued"))).resolves.toBeUndefined();
    expect(await ids(tab)).toEqual(["op1", "op2"]);
    expect(await tab.getRow("issues", "i2")).not.toBeNull();
    expect(onPersistError).toHaveBeenCalled();
  });
});
