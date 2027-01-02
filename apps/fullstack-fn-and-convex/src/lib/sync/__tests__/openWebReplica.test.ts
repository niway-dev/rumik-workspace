// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { createSyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { FakeLocks, countLegacyOutboxes, writeLegacyOutbox } from "@rumik/infra-sync/testing";
import {
  OPFS_REPLICAS_ROOT,
  lockNameOf,
  retiredKeyOf,
  userHashOf,
} from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasLocalCopy,
  liftRetiredMarker,
  openWebReplica,
  wipeMemberReplicas,
  type WebReplica,
} from "../open-web-replica";
import { readWorkspaceHint, rememberWorkspaces } from "../workspace-hint";
import { wipePendingKeyOf, type OpfsDirectoryLike } from "../web-sqlite-sign-out";
import { PROFILE, StubTransport, World, advanceUntil, settle, warmSqlite } from "./webSqliteWorld";

class FakeDirectory implements OpfsDirectoryLike {
  readonly children = new Map<string, FakeDirectory>();
  async getDirectoryHandle(name: string): Promise<OpfsDirectoryLike> {
    const child = this.children.get(name);
    if (child === undefined) throw Object.assign(new Error("not found"), { name: "NotFoundError" });
    return child;
  }
  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) {
      throw Object.assign(new Error("not found"), { name: "NotFoundError" });
    }
  }
  async *keys(): AsyncIterable<string> {
    for (const name of Array.from(this.children.keys())) yield name;
  }
  folder(name: string): FakeDirectory {
    const child = this.children.get(name) ?? new FakeDirectory();
    this.children.set(name, child);
    return child;
  }
}

const issue = (id: string, rev = 1, title = `Issue ${id}`): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev,
  data: { id, scopeKey: "team:A", title, updatedAt: rev },
});

const TYPED_ITEM = {
  operationId: "op-typed",
  fn: "issues:updateIssue",
  args: { operationId: "op-typed", title: "typed before the deploy" },
  scopeKey: "team:A",
  createdAt: 1,
  attempts: 0,
};

/** What a pre-deploy tab leaves behind: one queued write and its optimistic row. */
const strandLegacyWrite = (indexedDB: IDBFactory) =>
  writeLegacyOutbox(indexedDB, {
    profile: PROFILE,
    tabId: "old-tab",
    outbox: [TYPED_ITEM],
    optimistic: [["op-typed", issue("i1", 2, "typed before the deploy")]],
  });

describe("openWebReplica", () => {
  let world: World;
  const open: WebReplica[] = [];

  const openReplica = async (
    name: string,
    options: Parameters<typeof openWebReplica>[1] = {},
    deps: Parameters<World["replicaDeps"]>[1] = {},
  ) => {
    const replica = await openWebReplica(PROFILE, {
      ...options,
      deps: world.replicaDeps(name, deps),
    });
    open.push(replica);
    await settle();
    return replica;
  };

  beforeEach(async () => {
    await warmSqlite();
    // fake-indexeddb schedules with `setImmediate`, which must keep running for real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    world = new World();
  });
  afterEach(async () => {
    for (const replica of open.splice(0)) await replica.close();
    await settle();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens the SQLite replica behind the election when the browser has what it needs", async () => {
    const replica = await openReplica("A");
    expect(replica.mode).toBe("opfs");
    await replica.store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    expect((await replica.store.listRows("issues")).map((row) => row.id)).toEqual(["i1"]);
  });

  describe("a reload of a warm workspace (AC12)", () => {
    it("reads the cached issues from the file before any server answer", async () => {
      const first = await openReplica("A");
      await first.store.applyBatch({ upserts: [issue("i1"), issue("i2")], deletes: [] });
      await first.close();
      await settle();

      const second = await openReplica("A2");
      // The transport is offline and never asked: whatever the screen paints comes from the file.
      const transport = new StubTransport();
      const engine = second.attachEngine(
        createSyncEngine({ store: second.store, transport, now: Date.now }),
      );
      const painted = await second.store.listRows("issues");
      expect(painted.map((row) => row.id).sort()).toEqual(["i1", "i2"]);
      expect(transport.watchCalls).toBe(0);
      engine.start();
      await settle();
      // The engine revalidates by itself once it starts.
      expect(transport.watchCalls).toBeGreaterThan(0);
      engine.stop();
    });
  });

  describe("private mode or disabled OPFS/WASM (AC15)", () => {
    const writeAndRead = async (replica: WebReplica) => {
      const transport = new StubTransport();
      const engine = replica.attachEngine(
        createSyncEngine({ store: replica.store, transport, now: Date.now }),
      );
      await engine.write({
        fn: "issues:createIssue",
        args: { id: "i1" },
        scopeKey: "team:A",
        optimistic: issue("i1", 1, "first title"),
        operationId: "op-create",
      });
      expect((await replica.store.getRow("issues", "i1"))?.data.title).toBe("first title");
      await engine.write({
        fn: "issues:updateIssue",
        args: { id: "i1", title: "second title" },
        scopeKey: "team:A",
        optimistic: issue("i1", 2, "second title"),
        operationId: "op-update",
      });
      expect((await replica.store.getRow("issues", "i1"))?.data.title).toBe("second title");
      await engine.write({
        fn: "issues:archiveIssue",
        args: { rootId: "i1", content: "hello" },
        scopeKey: "team:A",
        optimistic: {
          table: "bodies",
          id: "i1",
          scopeKey: "team:A",
          rev: 1,
          data: { content: "hello", headRev: 0 },
        },
        operationId: "op-body",
      });
      expect(await engine.openBody("i1")).toEqual({ rev: 1, content: "hello" });
      return (await replica.store.listOutbox()).map((entry) => entry.operationId);
    };

    it("a browser without Workers, Web Locks or OPFS works online on a memory store", async () => {
      for (const missing of ["createWorker", "locks", "getOpfsRoot"] as const) {
        const replica = await openReplica(`M-${missing}`, {}, { [missing]: null });
        expect(replica.mode).toBe("memory");
        expect(await writeAndRead(replica)).toEqual(["op-create", "op-update", "op-body"]);
      }
      expect(world.opens).toBe(0);
    });

    it("a pool that cannot be installed degrades the tab inside the election and keeps it working", async () => {
      world.openError = Object.assign(new Error("denied"), { name: "SecurityError" });
      const onDegraded = vi.fn();
      const replica = await openReplica("P", { onDegraded });
      expect(replica.mode).toBe("opfs");
      expect(onDegraded).toHaveBeenCalledWith("open-failed", expect.anything());
      expect(await writeAndRead(replica)).toEqual(["op-create", "op-update", "op-body"]);
    });

    it("a member who signed out here opens online until the next sign-in lifts the marker", async () => {
      const userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
      world.storage.setItem(retiredKeyOf(userHash), "1");
      const replica = await openReplica("R");
      expect(replica.mode).toBe("memory");
      expect(world.opens).toBe(0);

      world.storage.removeItem(retiredKeyOf(userHash));
      const fresh = await openReplica("R2");
      expect(fresh.mode).toBe("opfs");
    });
  });

  it("liftRetiredMarker removes the marker of the signed-in member only", async () => {
    const hash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
    const other = await userHashOf(PROFILE.deploymentUrl, "user-2");
    const storage = new Map<string, string>([
      [retiredKeyOf(hash), "1"],
      [retiredKeyOf(other), "1"],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    try {
      await liftRetiredMarker(PROFILE.deploymentUrl, PROFILE.userId);
      expect(storage.has(retiredKeyOf(hash))).toBe(false);
      expect(storage.has(retiredKeyOf(other))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("a sign-out wipe that left a folder behind", () => {
    let root: FakeDirectory;
    let userHash: string;
    let release: () => void;

    const FOLDER = "ws-stuck";
    const getOpfsRoot = async () => root;

    beforeEach(async () => {
      userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
      root = new FakeDirectory();
      root.folder(OPFS_REPLICAS_ROOT).folder(userHash).folder(FOLDER);
      // The previous sign-out left both markers: it was retired, and a folder could not go.
      world.storage.setItem(retiredKeyOf(userHash), "1");
      world.storage.setItem(wipePendingKeyOf(userHash), "1");
      // Another tab's worker still holds the folder's lock until `release()`.
      void world.locks
        .forOwner("stuck")
        .request(lockNameOf(userHash, FOLDER), {}, () => new Promise<void>((r) => (release = r)));
    });

    /** Advances the fake clock past the retry's lock timeout while `work` is pending. */
    async function finish<T>(work: Promise<T>): Promise<T> {
      let done = false;
      const tracked = work.finally(() => (done = true));
      await advanceUntil(() => done);
      return tracked;
    }

    const userFolderExists = () => root.folder(OPFS_REPLICAS_ROOT).children.has(userHash);

    it("liftRetiredMarker retries the wipe: while it still fails the marker stays, afterwards it lifts", async () => {
      const deps = world.replicaDeps("L", { getOpfsRoot });
      await settle();

      await finish(liftRetiredMarker(PROFILE.deploymentUrl, PROFILE.userId, deps));
      expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
      expect(world.storage.getItem(wipePendingKeyOf(userHash))).not.toBeNull();
      expect(userFolderExists()).toBe(true);

      // The other tab let go: the next sign-in deletes the folder and only then lifts the marker.
      release();
      await settle();
      await finish(liftRetiredMarker(PROFILE.deploymentUrl, PROFILE.userId, deps));
      expect(userFolderExists()).toBe(false);
      expect(world.storage.getItem(wipePendingKeyOf(userHash))).toBeNull();
      expect(world.storage.getItem(retiredKeyOf(userHash))).toBeNull();

      const reopened = await openReplica("R2");
      expect(reopened.mode).toBe("opfs");
    });

    it("openWebReplica retries first: a retry that fails keeps the member on the memory store", async () => {
      const replica = await finish(
        openWebReplica(PROFILE, { deps: world.replicaDeps("R", { getOpfsRoot }) }),
      );
      open.push(replica);
      expect(replica.mode).toBe("memory");
      expect(world.opens).toBe(0);
      expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
      expect(world.storage.getItem(wipePendingKeyOf(userHash))).not.toBeNull();
      expect(userFolderExists()).toBe(true);
    });

    it("openWebReplica lifts the marker and opens the replica once the retry wipes everything", async () => {
      release();
      await settle();
      const replica = await finish(
        openWebReplica(PROFILE, { deps: world.replicaDeps("R", { getOpfsRoot }) }),
      );
      open.push(replica);
      await settle();
      expect(userFolderExists()).toBe(false);
      expect(world.storage.getItem(wipePendingKeyOf(userHash))).toBeNull();
      expect(world.storage.getItem(retiredKeyOf(userHash))).toBeNull();
      expect(replica.mode).toBe("opfs");
    });

    it("a retired member with no pending wipe stays retired (the sign-in lifts it, not the mount)", async () => {
      world.storage.removeItem(wipePendingKeyOf(userHash));
      const replica = await finish(
        openWebReplica(PROFILE, { deps: world.replicaDeps("R", { getOpfsRoot }) }),
      );
      open.push(replica);
      expect(replica.mode).toBe("memory");
      expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
      expect(userFolderExists()).toBe(true);
    });
  });

  describe("stranded legacy outbox records (AC13)", () => {
    it("moves them into SQLite when the tab leads, then tells the provider to push", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandLegacyWrite(indexedDB);
      const onMigrated = vi.fn();

      const replica = await openReplica("A", { onMigrated }, { legacy: { indexedDB, locks } });
      await settle(40);

      expect(onMigrated).toHaveBeenCalledWith(1);
      expect((await replica.store.listOutbox()).map((entry) => entry.operationId)).toEqual([
        "op-typed",
      ]);
      // The IndexedDB copy is gone: a second tab finds nothing to move.
      const second = vi.fn();
      await openReplica("B", { onMigrated: second }, { legacy: { indexedDB, locks } });
      await settle(40);
      expect(second).not.toHaveBeenCalled();
    });

    it("a degraded tab leaves the records in IndexedDB until a leader can take them", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandLegacyWrite(indexedDB);
      world.openError = new Error("no OPFS");
      const onMigrated = vi.fn();

      await openReplica("A", { onMigrated }, { legacy: { indexedDB, locks } });
      await settle(40);
      expect(onMigrated).not.toHaveBeenCalled();

      world.openError = null;
      const leader = await openReplica("B", { onMigrated }, { legacy: { indexedDB, locks } });
      await settle(40);
      expect(onMigrated).toHaveBeenCalledWith(1);
      expect((await leader.store.listOutbox()).length).toBe(1);
    });
  });

  describe("review fixes (Layer 4)", () => {
    it("a replica that fails mid-migration keeps the legacy record for the next leader", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandLegacyWrite(indexedDB);
      let armed = true;
      world.hook("A", {
        before: async (method) => {
          if (method === "enqueue" && armed) {
            armed = false;
            throw Object.assign(new Error("database or disk is full"), { resultCode: 13 });
          }
        },
      });

      await openReplica("A", {}, { legacy: { indexedDB, locks } });
      await settle(40);

      // The write was replayed on the memory fallback, but IndexedDB still holds the record.
      const onMigrated = vi.fn();
      const next = await openReplica("B", { onMigrated }, { legacy: { indexedDB, locks } });
      await settle(40);
      expect(onMigrated).toHaveBeenCalledWith(1);
      expect((await next.store.listOutbox()).map((entry) => entry.operationId)).toEqual([
        "op-typed",
      ]);
    });

    it("a mount that was cancelled while the profile hashed opens nothing", async () => {
      const replica = await openReplica("A", { isCancelled: () => true });
      expect(replica.mode).toBe("memory");
    });

    it("a page without crypto.subtle signs in and out without throwing", async () => {
      vi.stubGlobal("crypto", { randomUUID: () => "tab-1", subtle: undefined });
      try {
        const replica = await openReplica("M", {}, { createWorker: null });
        await replica.store.applyBatch({ upserts: [issue("i1")], deletes: [] });
        await expect(
          liftRetiredMarker("https://x.convex.cloud", "user-1"),
        ).resolves.toBeUndefined();
        await expect(replica.signOut()).resolves.toMatchObject({ wiped: [], failed: [] });
        expect(await replica.store.listRows("issues")).toEqual([]);
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe("sign-out", () => {
    it("retires the replica and clears the legacy outbox and the workspace hints", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandLegacyWrite(indexedDB);
      // The legacy database is the app-wide one: another member's key must survive.
      rememberWorkspaces(world.storage, PROFILE.deploymentUrl, PROFILE.userId, [
        { slug: "acme", workspaceId: PROFILE.workspaceId },
      ]);
      const replica = await openReplica("A", {}, { legacy: { indexedDB, locks } });

      const result = await replica.signOut();

      expect(result.failed).toEqual([]);
      const userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
      expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
      expect(
        readWorkspaceHint(world.storage, PROFILE.deploymentUrl, PROFILE.userId, "acme"),
      ).toBeNull();
      expect(await countLegacyOutboxes(indexedDB)).toBe(0);
    });

    it("erases a member's folders, hints and legacy outbox with no replica open", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandLegacyWrite(indexedDB);
      rememberWorkspaces(world.storage, PROFILE.deploymentUrl, PROFILE.userId, [
        { slug: "acme", workspaceId: PROFILE.workspaceId },
      ]);
      const userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
      const root = new FakeDirectory();
      const replicas = root.folder(OPFS_REPLICAS_ROOT);
      replicas.folder(userHash).folder("ws-one");
      replicas.folder("another-member").folder("ws-one");

      const result = await wipeMemberReplicas(
        { deploymentUrl: PROFILE.deploymentUrl, userId: PROFILE.userId },
        world.replicaDeps("none", {
          legacy: { indexedDB, locks },
          getOpfsRoot: async () => root,
        }),
      );

      expect(result).toMatchObject({ wiped: ["ws-one"], failed: [] });
      expect(Array.from(replicas.children.keys())).toEqual(["another-member"]);
      expect(world.storage.getItem(retiredKeyOf(userHash))).not.toBeNull();
      expect(
        readWorkspaceHint(world.storage, PROFILE.deploymentUrl, PROFILE.userId, "acme"),
      ).toBeNull();
      expect(await countLegacyOutboxes(indexedDB)).toBe(0);
    });

    it("knows whether this browser holds anything of a member", async () => {
      const indexedDB = new IDBFactory();
      const member = { deploymentUrl: PROFILE.deploymentUrl, userId: PROFILE.userId };
      const userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
      const root = new FakeDirectory();
      const deps = world.replicaDeps("none", {
        legacy: { indexedDB },
        getOpfsRoot: async () => root,
      });
      expect(await hasLocalCopy(member, deps)).toBe(false);

      const replicas = root.folder(OPFS_REPLICAS_ROOT);
      replicas.folder("another-member").folder("ws-one");
      replicas.folder(userHash);
      expect(await hasLocalCopy(member, deps)).toBe(false);

      replicas.folder(userHash).folder("ws-one");
      expect(await hasLocalCopy(member, deps)).toBe(true);
    });

    it("counts a legacy outbox record as a copy", async () => {
      const indexedDB = new IDBFactory();
      await strandLegacyWrite(indexedDB);
      const deps = world.replicaDeps("none", { legacy: { indexedDB }, getOpfsRoot: null });
      const member = { deploymentUrl: PROFILE.deploymentUrl, userId: PROFILE.userId };

      expect(await hasLocalCopy(member, deps)).toBe(true);
      expect(await hasLocalCopy({ ...member, userId: "another-member" }, deps)).toBe(false);
    });

    it("takes storage it cannot look into as holding a copy", async () => {
      const deps = world.replicaDeps("none", {
        getOpfsRoot: async () => {
          throw Object.assign(new Error("denied"), { name: "SecurityError" });
        },
      });

      expect(
        await hasLocalCopy({ deploymentUrl: PROFILE.deploymentUrl, userId: PROFILE.userId }, deps),
      ).toBe(true);
    });

    it("a memory replica clears its own rows", async () => {
      const replica = await openReplica("M", {}, { createWorker: null });
      await replica.store.applyBatch({ upserts: [issue("i1")], deletes: [] });
      await replica.signOut();
      expect(await replica.store.listRows("issues")).toEqual([]);
    });
  });

  it("a deleted folder (OPFS eviction) opens empty and the engine bootstraps again", async () => {
    const first = await openReplica("A");
    await first.store.applyBatch({ upserts: [issue("i1")], deletes: [] });
    await first.close();
    await settle();
    world.disks.clear();

    const second = await openReplica("A2");
    expect(await second.store.listRows("issues")).toEqual([]);
    expect(await second.store.getAccessState()).toBeNull();
    expect(await second.store.getCursors()).toEqual({});
  });
});
