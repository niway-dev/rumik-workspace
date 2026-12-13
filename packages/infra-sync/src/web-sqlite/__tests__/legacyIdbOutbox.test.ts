import { IDBFactory } from "fake-indexeddb";
import type { ILocalStore, LocalRow, OutboxItem } from "@rumik/domain/repositories";
import { describe, expect, it, vi } from "vitest";
import {
  FakeLocks,
  countLegacyOutboxes,
  holdLegacyTabLock,
  writeLegacyOutbox,
  type LegacyOutboxInput,
} from "../../testing";
import {
  clearLegacyIdbOutbox,
  legacyOutboxLockName,
  migrateLegacyIdbOutbox,
} from "../legacy-idb-outbox";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

const profile = { deploymentUrl: "https://a.convex.cloud", userId: "u1", workspaceId: "w1" };

const item = (operationId: string, createdAt = 1): OutboxItem => ({
  operationId,
  fn: "issues:updateIssue",
  args: { operationId, title: `text of ${operationId}` },
  scopeKey: "team:A",
  createdAt,
  attempts: 0,
});

const issueRow = (id: string, title: string, rev = 1): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev,
  data: { id, scopeKey: "team:A", title },
});

type World = { indexedDB: IDBFactory; locks: FakeLocks };
const world = (): World => ({ indexedDB: new IDBFactory(), locks: new FakeLocks() });

let tabs = 0;
/** What a pre-deploy tab leaves behind: a record under its own key. `keepOpen` holds its lock. */
async function strand(
  w: World,
  fill: Pick<LegacyOutboxInput, "outbox" | "rejected" | "optimistic">,
  overrides: Partial<typeof profile> = {},
  keepOpen = false,
): Promise<void> {
  tabs += 1;
  const input = { profile: { ...profile, ...overrides }, tabId: `old-tab-${tabs}`, ...fill };
  await writeLegacyOutbox(w.indexedDB, input);
  if (keepOpen) await holdLegacyTabLock(w.locks, input);
}

const sqlite = async () => SqliteReplicaCore.open(await openMemoryDb());
const ids = async (store: ILocalStore) =>
  (await store.listOutbox()).map((entry) => entry.operationId);

const recordCount = (w: World) => countLegacyOutboxes(w.indexedDB);

describe("migrateLegacyIdbOutbox", () => {
  it("moves a stranded record into SQLite and deletes it from IndexedDB afterwards", async () => {
    const w = world();
    await strand(w, {
      outbox: [item("a", 1), item("b", 2)],
      optimistic: [["a", issueRow("i1", "typed before the deploy", 1)]],
      rejected: [{ ...item("r", 3), code: "CONFLICT", message: "stale", rejectedAt: 8 }],
    });
    const store = await sqlite();

    const result = await migrateLegacyIdbOutbox({ profile, store, ...w });

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(await ids(store)).toEqual(["a", "b"]);
    expect((await store.listRejected()).map((entry) => entry.operationId)).toEqual(["r"]);
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("typed before the deploy");
    expect(await recordCount(w)).toBe(0);
  });

  it("holds the legacy lock across the read, the SQLite commit and the delete", async () => {
    const w = world();
    await strand(w, { outbox: [item("a")] });
    const store = await sqlite();
    const name = legacyOutboxLockName(["https://a.convex.cloud", "u1", "w1", "old-tab-" + tabs]);
    const heldDuring: boolean[] = [];
    const probing: ILocalStore = new Proxy(store, {
      get(target, property, receiver) {
        if (property === "enqueue") {
          return async (...args: Parameters<ILocalStore["enqueue"]>) => {
            heldDuring.push(w.locks.isHeld(name));
            return target.enqueue(...args);
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });

    await migrateLegacyIdbOutbox({ profile, store: probing, ...w });

    expect(heldDuring).toEqual([true]);
    expect(w.locks.isHeld(name)).toBe(false);
  });

  it("leaves the record of a pre-deploy tab that is still open", async () => {
    const w = world();
    await strand(w, { outbox: [item("a")] }, {}, true);
    const store = await sqlite();

    const result = await migrateLegacyIdbOutbox({ profile, store, ...w });

    expect(result).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(await ids(store)).toEqual([]);
    expect(await recordCount(w)).toBe(1);
  });

  it("keeps the record when the SQLite commit fails, so the next open tries again", async () => {
    const w = world();
    await strand(w, { outbox: [item("a")] });
    const store = await sqlite();
    const failing: ILocalStore = new Proxy(store, {
      get(target, property, receiver) {
        if (property === "enqueue") return () => Promise.reject(new Error("SQLITE_FULL"));
        return Reflect.get(target, property, receiver);
      },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await migrateLegacyIdbOutbox({ profile, store: failing, ...w });

    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 1 });
    expect(await recordCount(w)).toBe(1);
    expect(await migrateLegacyIdbOutbox({ profile, store, ...w })).toEqual({
      migrated: 1,
      skipped: 0,
      failed: 0,
    });
    expect(await ids(store)).toEqual(["a"]);
  });

  it("is idempotent: a record that outlived its delete imports nothing twice", async () => {
    const w = world();
    await strand(w, { outbox: [item("a")] });
    const store = await sqlite();
    // The first run commits to SQLite, then its IndexedDB delete fails.
    const realOpen = w.indexedDB.open.bind(w.indexedDB);
    let blockDelete = true;
    vi.spyOn(w.indexedDB, "open").mockImplementation((...args: Parameters<IDBFactory["open"]>) => {
      const request = realOpen(...args);
      request.addEventListener("success", () => {
        const db = request.result;
        const transaction = db.transaction.bind(db);
        db.transaction = ((names: string | string[], mode?: IDBTransactionMode) => {
          if (blockDelete && mode === "readwrite") throw new Error("IndexedDB write refused");
          return transaction(names, mode);
        }) as typeof db.transaction;
      });
      return request;
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const first = await migrateLegacyIdbOutbox({ profile, store, ...w });
    expect(first.failed).toBe(0);
    expect(await ids(store)).toEqual(["a"]);

    blockDelete = false;
    await migrateLegacyIdbOutbox({ profile, store, ...w });

    expect(await ids(store)).toEqual(["a"]);
    expect(await recordCount(w)).toBe(0);
  });

  it("does not bring an optimistic row the server has already moved past", async () => {
    const w = world();
    await strand(w, {
      outbox: [item("a")],
      optimistic: [["a", issueRow("i1", "typed offline", 1)]],
    });
    const store = await sqlite();
    await store.applyBatch({ upserts: [issueRow("i1", "server title", 5)], deletes: [] });

    await migrateLegacyIdbOutbox({ profile, store, ...w });

    expect(await ids(store)).toEqual(["a"]);
    expect((await store.getRow("issues", "i1"))?.data.title).toBe("server title");
  });

  it("migrates only this member's records of this workspace", async () => {
    const w = world();
    await strand(w, { outbox: [item("other-user")] }, { userId: "u2" });
    await strand(w, { outbox: [item("other-ws")] }, { workspaceId: "w2" });
    await strand(w, { outbox: [item("mine")] });
    const store = await sqlite();

    await migrateLegacyIdbOutbox({ profile, store, ...w });

    expect(await ids(store)).toEqual(["mine"]);
    expect(await recordCount(w)).toBe(2);
  });

  it("does nothing, and creates nothing, in a browser without IndexedDB or locks", async () => {
    const store = await sqlite();
    const w = world();
    expect(
      await migrateLegacyIdbOutbox({ profile, store, indexedDB: undefined, locks: w.locks }),
    ).toEqual({ migrated: 0, skipped: 0, failed: 0 });
    expect(
      await migrateLegacyIdbOutbox({ profile, store, indexedDB: w.indexedDB, locks: undefined }),
    ).toEqual({ migrated: 0, skipped: 0, failed: 0 });
  });

  it("never opens the legacy database when it does not exist", async () => {
    const w = world();
    const store = await sqlite();

    expect(await migrateLegacyIdbOutbox({ profile, store, ...w })).toEqual({
      migrated: 0,
      skipped: 0,
      failed: 0,
    });
    expect((await w.indexedDB.databases()).map((database) => database.name)).not.toContain(
      "rumik-web-outbox",
    );
  });

  it("never throws when IndexedDB refuses to open", async () => {
    const w = world();
    vi.spyOn(w.indexedDB, "open").mockImplementation(() => {
      throw new Error("The operation is insecure");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(migrateLegacyIdbOutbox({ profile, store: await sqlite(), ...w })).resolves.toEqual(
      { migrated: 0, skipped: 0, failed: 1 },
    );
  });
});

describe("clearLegacyIdbOutbox", () => {
  it("deletes every record of the member, in every workspace, and no one else's", async () => {
    const w = world();
    await strand(w, { outbox: [item("a")] });
    await strand(w, { outbox: [item("b")] }, { workspaceId: "w2" });
    await strand(w, { outbox: [item("c")] }, { userId: "u2" });

    await clearLegacyIdbOutbox({ deploymentUrl: profile.deploymentUrl, userId: "u1" }, w);

    expect(await recordCount(w)).toBe(1);
  });

  it("is a no-op without IndexedDB", async () => {
    await expect(
      clearLegacyIdbOutbox({ deploymentUrl: profile.deploymentUrl, userId: "u1" }, {}),
    ).resolves.toBeUndefined();
  });
});
