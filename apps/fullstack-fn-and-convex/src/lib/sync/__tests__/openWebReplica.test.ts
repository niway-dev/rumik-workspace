// @vitest-environment node
import { IDBFactory } from "fake-indexeddb";
import { createSyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { IndexedDbLocalStore } from "@rumik/infra-sync";
import { FakeLocks } from "@rumik/infra-sync/testing";
import { retiredKeyOf, userHashOf } from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liftRetiredMarker, openWebReplica, type WebReplica } from "../open-web-replica";
import { readWorkspaceHint, rememberWorkspaces } from "../workspace-hint";
import { PROFILE, StubTransport, World, settle, warmSqlite } from "./webSqliteWorld";

const issue = (id: string, rev = 1, title = `Issue ${id}`): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev,
  data: { id, scopeKey: "team:A", title, updatedAt: rev },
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
        fn: "issues:create",
        args: { id: "i1" },
        scopeKey: "team:A",
        optimistic: issue("i1", 1, "first title"),
        operationId: "op-create",
      });
      expect((await replica.store.getRow("issues", "i1"))?.data.title).toBe("first title");
      await engine.write({
        fn: "issues:update",
        args: { id: "i1", title: "second title" },
        scopeKey: "team:A",
        optimistic: issue("i1", 2, "second title"),
        operationId: "op-update",
      });
      expect((await replica.store.getRow("issues", "i1"))?.data.title).toBe("second title");
      await engine.write({
        fn: "issues:editBody",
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

  describe("stranded legacy outbox records (AC13)", () => {
    const strand = async (indexedDB: IDBFactory, locks: FakeLocks) => {
      const tab = await IndexedDbLocalStore.open({
        ...PROFILE,
        indexedDB,
        locks,
        tabId: "old-tab",
        adoptOnOpen: false,
      });
      await tab.enqueue(
        {
          operationId: "op-typed",
          fn: "issues:updateIssue",
          args: { operationId: "op-typed", title: "typed before the deploy" },
          scopeKey: "team:A",
          createdAt: 1,
          attempts: 0,
        },
        issue("i1", 2, "typed before the deploy"),
      );
      await tab.close();
    };

    it("moves them into SQLite when the tab leads, then tells the provider to push", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strand(indexedDB, locks);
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
      await strand(indexedDB, locks);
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
    const strandOne = async (indexedDB: IDBFactory, locks: FakeLocks) => {
      const tab = await IndexedDbLocalStore.open({
        ...PROFILE,
        indexedDB,
        locks,
        tabId: "old-tab",
        adoptOnOpen: false,
      });
      await tab.enqueue(
        {
          operationId: "op-typed",
          fn: "issues:updateIssue",
          args: { operationId: "op-typed", title: "typed before the deploy" },
          scopeKey: "team:A",
          createdAt: 1,
          attempts: 0,
        },
        issue("i1", 2, "typed before the deploy"),
      );
      await tab.close();
    };

    it("a replica that fails mid-migration keeps the legacy record for the next leader", async () => {
      const indexedDB = new IDBFactory();
      const locks = new FakeLocks();
      await strandOne(indexedDB, locks);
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
      const tab = await IndexedDbLocalStore.open({
        ...PROFILE,
        indexedDB,
        locks,
        tabId: "old-tab",
        adoptOnOpen: false,
      });
      await tab.enqueue({
        operationId: "op-old",
        fn: "issues:updateIssue",
        args: { operationId: "op-old" },
        scopeKey: "team:A",
        createdAt: 1,
        attempts: 0,
      });
      await tab.close();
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
      const legacy = await IndexedDbLocalStore.open({
        ...PROFILE,
        indexedDB,
        locks,
        tabId: "check",
        adoptOnOpen: false,
      });
      expect(await legacy.listOutbox()).toEqual([]);
      await legacy.close();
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
