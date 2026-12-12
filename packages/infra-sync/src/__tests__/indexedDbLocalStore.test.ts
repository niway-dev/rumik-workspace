import { IDBFactory } from "fake-indexeddb";
import type { LocalRow, OutboxItem } from "@rumik/domain/repositories";
import { describe, expect, it, vi } from "vitest";
import {
  IndexedDbLocalStore,
  type IndexedDbLocalStoreOptions,
  type LockManagerLike,
} from "../indexed-db-local-store";
import { FakeLocks, runLocalStoreContract } from "../testing";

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

/** What is on disk, read straight from IndexedDB: every stored record. */
async function storedRecords(w: World): Promise<{ optimistic: [string, LocalRow][] }[]> {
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
  return records;
}

/** The optimistic rows each stored record still holds. */
async function storedOptimistic(w: World): Promise<string[]> {
  return (await storedRecords(w)).flatMap((record) =>
    record.optimistic.map(([operationId]) => operationId),
  );
}

const lockNameOf = (tab: IndexedDbLocalStore): string =>
  "rumik-outbox:" +
  JSON.stringify([
    profile.deploymentUrl,
    profile.userId,
    profile.workspaceId,
    (tab as unknown as { tabId: string }).tabId,
  ]);

/** Holds an adoption (a lock request with `ifAvailable`) until the test lets it go. */
function gatedLocks(inner: FakeLocks) {
  let open = () => {};
  let reached = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const locks: LockManagerLike = {
    request: async (name, options, callback) => {
      if (options.ifAvailable === true) {
        reached();
        await gate;
      }
      return inner.request(name, options, callback);
    },
  };
  return { locks, arrived, open };
}

/** A BroadcastChannel whose messages the test delivers by hand, so it decides the order. */
class ManualChannel {
  static all: ManualChannel[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  sent: unknown[] = [];
  constructor(readonly name: string) {
    ManualChannel.all.push(this);
  }
  postMessage(data: unknown): void {
    this.sent.push(data);
  }
  closed = false;
  close(): void {
    this.closed = true;
  }
  /** A closed channel hears nothing, as in a browser. */
  deliverTo(other: ManualChannel): void {
    if (other.closed) return;
    for (const data of this.sent) other.onmessage?.({ data } as MessageEvent);
  }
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

  it("adopts a tab that closes after this one opened, without being asked again", async () => {
    const w = world();
    const tabA = await open(w);
    await tabA.enqueue(item("op1"));
    const onAdopted = vi.fn();
    const tabB = await open(w, { onAdopted });
    expect(await tabB.adoptOrphans()).toBe(0);
    expect(onAdopted).not.toHaveBeenCalled();

    await tabA.close();
    await vi.waitFor(() => expect(onAdopted).toHaveBeenCalledTimes(1));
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

  it("writes what was asked just before close, even when the change is still in flight", async () => {
    const w = world();
    const tab = await open(w);
    await tab.enqueue(item("op1", 1));
    const queued = tab.enqueue(item("op2", 2), issueRow("i2", "typed just before closing"));
    const removed = tab.removeOutbox("op1");
    const closed = tab.close();
    await Promise.all([queued, removed, closed]);

    const next = await open(w);
    expect(await ids(next)).toEqual(["op2"]);
    expect((await next.getRow("issues", "i2"))?.data.title).toBe("typed just before closing");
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

describe("IndexedDbLocalStore adoption that fails or races", () => {
  it("keeps the items out of memory when the adopting transaction fails", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1"), issueRow("i1", "queued"));
    await dead.close();

    const onPersistError = vi.fn();
    const tab = await open(w, { adoptOnOpen: false, onPersistError });
    const db = (tab as unknown as { db: IDBDatabase }).db;
    const transaction = db.transaction.bind(db);
    // A transaction whose `put` throws, as a full disk would make the commit fail.
    db.transaction = ((...args: Parameters<typeof transaction>) => {
      const tx = transaction(...args);
      const objectStore = tx.objectStore.bind(tx);
      tx.objectStore = ((name: string) => {
        const store = objectStore(name);
        store.put = () => {
          throw new Error("disk full");
        };
        return store;
      }) as typeof tx.objectStore;
      return tx;
    }) as typeof db.transaction;

    expect(await tab.adoptOrphans()).toBe(0);
    expect(onPersistError).toHaveBeenCalled();
    expect(await ids(tab)).toEqual([]);
    expect(await tab.getRow("issues", "i1")).toBeNull();
    db.transaction = transaction;
    // Still stored for another tab, which finds it once.
    expect(await ids(await open(w))).toEqual(["op1"]);
  });

  it("does not let an adoption in flight refill the store that is signed out", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1"));
    await dead.close();

    const gated = gatedLocks(w.locks);
    const tab = await open(w, { adoptOnOpen: false, locks: gated.locks });
    const adopting = tab.adoptOrphans();
    await gated.arrived;
    // The adoption is in flight, past its check that the store is still open.
    const signingOut = tab.clear();
    gated.open();
    expect(await adopting).toBe(0);
    await signingOut;
    expect(await ids(tab)).toEqual([]);
    expect(await ids(await open(w))).toEqual([]);
  });

  it("stops another open tab of the member from writing the queue back after sign-out", async () => {
    const w = world();
    const live = await open(w);
    await live.enqueue(item("op1"));
    const signingOut = await open(w, { adoptOnOpen: false });
    await signingOut.clear();

    await vi.waitFor(async () => expect(await ids(live)).toEqual([]));
    await live.enqueue(item("op2"));
    expect(await ids(await open(w))).toEqual([]);
  });
});

describe("IndexedDbLocalStore audit regressions", () => {
  it("deletes the record a peer tab wrote while another tab was signing out", async () => {
    ManualChannel.all = [];
    vi.stubGlobal("BroadcastChannel", ManualChannel);
    try {
      const w = world();
      const live = await open(w);
      await live.enqueue(item("op1"));
      const signingOut = await open(w, { adoptOnOpen: false });
      const [liveChannel, signingOutChannel] = ManualChannel.all as [ManualChannel, ManualChannel];

      // The peer writes after the signing-out tab deleted its records, and before the message.
      await signingOut.clear();
      await live.enqueue(item("op2"));
      expect(await storedRecords(w)).toHaveLength(1);

      signingOutChannel.deliverTo(liveChannel);
      await vi.waitFor(async () => expect(await storedRecords(w)).toEqual([]));
      expect(await ids(live)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not bring a purged scope back when the purge runs during an adoption", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1", 1, "team:A"), issueRow("i1", "private", "team:A"));
    await dead.close();

    const tab = await open(w, { adoptOnOpen: false });
    await Promise.all([tab.adoptOrphans(), tab.purgeScope("team:A", 123)]);

    expect(await ids(tab)).toEqual([]);
    expect(await tab.getRow("issues", "i1")).toBeNull();
    expect(await storedOptimistic(w)).toEqual([]);
  });

  it("does not show an adopted row the server has moved past", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1"), issueRow("i1", "old offline text"));
    await dead.close();

    const tab = await open(w, { adoptOnOpen: false });
    await tab.applyBatch({
      upserts: [{ ...issueRow("i1", "newer on the server"), rev: 5 }],
      deletes: [],
      cursor: { scopeKey: "team:A", seq: 5 },
    });
    expect(await tab.adoptOrphans()).toBe(1);

    expect((await tab.getRow("issues", "i1"))?.data.title).toBe("newer on the server");
    expect(await ids(tab)).toEqual(["op1"]);
  });

  it("makes a second close wait for the first one", async () => {
    const w = world();
    const tab = await open(w);
    await tab.enqueue(item("op1"));
    const first = tab.close();
    await tab.close();
    expect(w.locks.isHeld(lockNameOf(tab))).toBe(false);
    await first;
  });

  it("opens without the sign-out channel when BroadcastChannel throws", async () => {
    const w = world();
    const original = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = class {
      constructor() {
        throw new DOMException("denied", "SecurityError");
      }
    } as unknown as typeof BroadcastChannel;
    try {
      const tab = await open(w);
      await tab.enqueue(item("op1"));
      await tab.clear();
      expect(await ids(tab)).toEqual([]);
      await tab.close();
    } finally {
      globalThis.BroadcastChannel = original;
    }
  });

  it("reports the tabs adopted before an adoption failed", async () => {
    const w = world();
    const one = await open(w, { tabId: "a-first" });
    await one.enqueue(item("op1", 1));
    await one.close();
    const two = await open(w, { tabId: "b-second", adoptOnOpen: false });
    await two.enqueue(item("op2", 2));
    await two.close();

    const onPersistError = vi.fn();
    const tab = await open(w, { adoptOnOpen: false, onPersistError });
    const db = (tab as unknown as { db: IDBDatabase }).db;
    const transaction = db.transaction.bind(db);
    let calls = 0;
    db.transaction = ((...args: Parameters<IDBDatabase["transaction"]>) => {
      calls += 1;
      // 1 lists the keys, 2 adopts the first tab, 3 fails.
      if (calls === 3) throw new Error("boom");
      return transaction(...args);
    }) as IDBDatabase["transaction"];

    expect(await tab.adoptOrphans()).toBe(1);
    expect(onPersistError).toHaveBeenCalled();
    expect(await ids(tab)).toEqual(["op1"]);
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

describe("IndexedDbLocalStore while it closes", () => {
  it("deletes its record when a sign-out was heard while the close waited behind a write", async () => {
    ManualChannel.all = [];
    vi.stubGlobal("BroadcastChannel", ManualChannel);
    try {
      const w = world();
      const closing = await open(w);
      const signingOut = await open(w, { adoptOnOpen: false });
      const [closingChannel, signingOutChannel] = ManualChannel.all as [
        ManualChannel,
        ManualChannel,
      ];

      await signingOut.clear();
      // This tab's last write lands after the sign-out deleted everything.
      await closing.enqueue(item("op1"));
      expect(await storedRecords(w)).toHaveLength(1);

      const done = closing.close();
      signingOutChannel.deliverTo(closingChannel);
      await done;
      expect(await storedRecords(w)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("resolves close() only once the browser reports the lock free", async () => {
    const w = world();
    let reported = false;
    const slow: LockManagerLike = {
      request: (name, options, callback) =>
        w.locks.request(name, options, callback).then(async (value) => {
          // The lock is free for the next request, but the browser answers this one late.
          if (options.ifAvailable !== true) await new Promise((resolve) => setTimeout(resolve, 20));
          if (options.ifAvailable !== true) reported = true;
          return value;
        }),
    };
    const tab = await open(w, { locks: slow });
    await tab.close();
    expect(reported).toBe(true);
  });

  it("reports no adoption when the store closed while the adoption was in flight", async () => {
    const w = world();
    const dead = await open(w);
    await dead.enqueue(item("op1"));
    await dead.close();

    const gated = gatedLocks(w.locks);
    const tab = await open(w, { adoptOnOpen: false, locks: gated.locks });
    const adopting = tab.adoptOrphans();
    await gated.arrived;
    const closing = tab.close();
    gated.open();
    // The caller would run a sync round on a closed store for a number above 0.
    expect(await adopting).toBe(0);
    await closing;
  });
});
