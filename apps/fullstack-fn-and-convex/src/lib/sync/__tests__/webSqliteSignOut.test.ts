// @vitest-environment node
import {
  LEGACY_SIGN_OUT_CHANNEL,
  OPFS_REPLICAS_ROOT,
  ReplicaRetiredError,
  authChannelNameOf,
  lockNameOf,
  userHashOf,
  workspaceHashOf,
} from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearRetiredMarker,
  isProfileRetired,
  isSignOutOf,
  isWipePending,
  retryPendingSignOutWipe,
  wipeReplicasOnSignOut,
  type OpfsDirectoryLike,
} from "../web-sqlite-sign-out";
import { PROFILE, World, advanceUntil, settle, warmSqlite } from "./webSqliteWorld";

class FakeDirectory implements OpfsDirectoryLike {
  readonly children = new Map<string, FakeDirectory>();
  removed: string[] = [];
  async getDirectoryHandle(name: string): Promise<OpfsDirectoryLike> {
    const child = this.children.get(name);
    if (child === undefined) throw Object.assign(new Error("not found"), { name: "NotFoundError" });
    return child;
  }
  async removeEntry(name: string, _options?: { recursive?: boolean }): Promise<void> {
    if (!this.children.delete(name)) {
      throw Object.assign(new Error("not found"), { name: "NotFoundError" });
    }
    this.removed.push(name);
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

const OTHER = { ...PROFILE, userId: "user-2" };

describe("lock-guarded sign-out wipe (AC11)", () => {
  let world: World;
  let root: FakeDirectory;
  let userA: string;
  let userB: string;
  let wsFolders: string[];
  let realWs: string;

  beforeEach(async () => {
    await warmSqlite();
    vi.useFakeTimers();
    world = new World();
    root = new FakeDirectory();
    userA = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
    userB = await userHashOf(OTHER.deploymentUrl, OTHER.userId);
    // The member's open workspace is one of the folders: its lock is really held by a worker.
    realWs = await workspaceHashOf(PROFILE.workspaceId);
    wsFolders = [realWs, "ws-two"];
    for (const ws of wsFolders) root.folder(OPFS_REPLICAS_ROOT).folder(userA).folder(ws);
    root.folder(OPFS_REPLICAS_ROOT).folder(userB).folder("ws-one");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const wipe = (tabId: string, extra: Partial<Parameters<typeof wipeReplicasOnSignOut>[0]> = {}) =>
    wipeReplicasOnSignOut({
      deploymentUrl: PROFILE.deploymentUrl,
      userId: PROFILE.userId,
      tabId,
      locks: world.locks.forOwner(`${tabId}/main`),
      createChannel: world.network.factoryFor(`${tabId}/main`),
      storage: world.storage,
      getOpfsRoot: async () => root,
      ...extra,
    });

  async function run<T>(work: Promise<T>): Promise<T> {
    let value: T | undefined;
    let failure: unknown;
    let done = false;
    work.then(
      (v) => ((value = v), (done = true)),
      (e) => ((failure = e), (done = true)),
    );
    // The hashing of the user id runs on real crypto, which fake timers cannot advance, so the wait is
    // bounded by real time, not by a count of clock steps a loaded machine can run out of.
    await advanceUntil(() => done);
    if (failure !== undefined) throw failure;
    return value as T;
  }

  it("retires every tab of the member, wipes each folder under its lock, and spares other users", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    const other = await world.tab("X", { profile: OTHER });
    expect(a.coordinator.role).toBe("leader");
    expect(other.coordinator.role).toBe("leader");
    const legacyTab = world.network.factoryFor("legacy")(LEGACY_SIGN_OUT_CHANNEL);
    const heardLegacy = vi.fn();
    legacyTab.onmessage = (event) => heardLegacy(event.data);
    const cleared = vi.fn(async () => {});

    const result = await run(wipe("A", { coordinator: a.coordinator, clearLegacy: cleared }));
    await settle();

    expect(result.userHash).toBe(userA);
    expect(result.wiped.slice().sort()).toEqual(wsFolders);
    expect(result.failed).toEqual([]);
    expect(a.coordinator.role).toBe("retired");
    expect(b.coordinator.role).toBe("retired");
    expect(a.transport.active + b.transport.active).toBe(0);
    // Both channels carried the announcement, so tabs from before this deploy hear it too.
    expect(world.network.sent(authChannelNameOf(userA), "sign-out")).toHaveLength(1);
    expect(world.network.sent(LEGACY_SIGN_OUT_CHANNEL, "sign-out")).toHaveLength(1);
    expect(heardLegacy).toHaveBeenCalledWith(
      expect.objectContaining({ deploymentUrl: PROFILE.deploymentUrl, userId: PROFILE.userId }),
    );
    expect(cleared).toHaveBeenCalledTimes(1);
    // The open workspace's lock went to the leader's worker first, then to the wipe, which waited
    // for the worker to close its database. The other folder had no holder.
    const owners = (ws: string) =>
      world.locks.grants
        .filter((entry) => entry.name === lockNameOf(userA, ws))
        .map((entry) => entry.owner);
    expect(owners(realWs)[0]).toBe(a.workers[0]);
    expect(owners(realWs).at(-1)).toBe("A/main");
    expect(owners("ws-two")).toEqual(["A/main"]);
    // The member's whole folder is gone, the other member's is intact and still led by its tab.
    const replicas = root.folder(OPFS_REPLICAS_ROOT);
    expect([...replicas.children.keys()]).toEqual([userB]);
    expect([...replicas.folder(userB).children.keys()]).toEqual(["ws-one"]);
    expect(other.coordinator.role).toBe("leader");
    expect(world.storage.getItem(`rumik.sqlite.retired:${userB}`)).toBeNull();
    expect(isProfileRetired(world.storage, userA)).toBe(true);
  });

  it("the marker keeps a new tab from opening the replica until the next sign-in lifts it", async () => {
    await run(wipe("A"));
    await expect(world.tab("N")).rejects.toBeInstanceOf(ReplicaRetiredError);
    expect(world.opens).toBe(0);
    clearRetiredMarker(world.storage, userA);
    const fresh = await world.tab("N2");
    expect(fresh.coordinator.role).toBe("leader");
  });

  it("a worker that never lets go leaves its folder, the marker and a failure to retry", async () => {
    // A tab of an old build that never hears the broadcast keeps one workspace lock.
    const stuckName = lockNameOf(userA, "ws-two");
    void world.locks.forOwner("stuck").request(stuckName, {}, () => new Promise<never>(() => {}));
    await settle();

    const result = await run(wipe("A", { lockTimeoutMs: 500 }));

    expect(result.wiped).toEqual([realWs]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.wsHash).toBe("ws-two");
    expect(root.folder(OPFS_REPLICAS_ROOT).children.has(userA)).toBe(true);
    expect(isProfileRetired(world.storage, userA)).toBe(true);
    // The abandoned request does not stay queued behind the stuck holder.
    expect(world.locks.queuedOwners(stuckName)).toEqual([]);
  });

  describe("retrying a wipe that left folders behind", () => {
    /** Another tab keeps `ws-two`'s lock until `release()`. */
    async function holdWsTwo() {
      let release = () => {};
      void world.locks
        .forOwner("stuck")
        .request(lockNameOf(userA, "ws-two"), {}, () => new Promise<void>((r) => (release = r)));
      await settle();
      return () => release();
    }
    const retry = (extra: Partial<Parameters<typeof retryPendingSignOutWipe>[0]> = {}) =>
      retryPendingSignOutWipe({
        deploymentUrl: PROFILE.deploymentUrl,
        userId: PROFILE.userId,
        locks: world.locks.forOwner("retry/main"),
        storage: world.storage,
        getOpfsRoot: async () => root,
        lockTimeoutMs: 500,
        ...extra,
      });

    it("a clean wipe leaves no pending marker, and a retry then has nothing to do", async () => {
      await run(wipe("A"));
      expect(isWipePending(world.storage, userA)).toBe(false);
      expect(await run(retry())).toBeNull();
    });

    it("a failed wipe persists the pending marker next to the retired one", async () => {
      await holdWsTwo();
      const result = await run(wipe("A", { lockTimeoutMs: 500 }));
      expect(result.failed).toHaveLength(1);
      expect(isWipePending(world.storage, userA)).toBe(true);
      expect(isProfileRetired(world.storage, userA)).toBe(true);
      expect(world.storage.getItem(`rumik.sqlite.wipePending:${userA}`)).not.toBeNull();
    });

    it("once the lock is released the retry deletes the folder and clears the pending marker", async () => {
      const release = await holdWsTwo();
      await run(wipe("A", { lockTimeoutMs: 500 }));
      release();
      await settle();
      const cleared = vi.fn(async () => {});

      const result = await run(retry({ clearLegacy: cleared }));

      expect(result?.failed).toEqual([]);
      expect(result?.wiped).toEqual(["ws-two"]);
      expect(cleared).toHaveBeenCalledTimes(1);
      expect(root.folder(OPFS_REPLICAS_ROOT).children.has(userA)).toBe(false);
      expect(root.folder(OPFS_REPLICAS_ROOT).children.has(userB)).toBe(true);
      expect(isWipePending(world.storage, userA)).toBe(false);
      // The retry never lifts the retired marker: that is the caller's decision.
      expect(isProfileRetired(world.storage, userA)).toBe(true);
    });

    it("a retry that still fails keeps the pending marker", async () => {
      await holdWsTwo();
      await run(wipe("A", { lockTimeoutMs: 500 }));

      const result = await run(retry());

      expect(result?.failed.map((failure) => failure.wsHash)).toEqual(["ws-two"]);
      expect(isWipePending(world.storage, userA)).toBe(true);
      expect(root.folder(OPFS_REPLICAS_ROOT).children.has(userA)).toBe(true);
    });
  });

  it("a follower tab can sign out while another tab leads: the wipe waits for the leader's worker", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    const result = await run(wipe("B", { coordinator: b.coordinator }));
    await settle();
    expect(result.failed).toEqual([]);
    expect(result.wiped.slice().sort()).toEqual(wsFolders.slice().sort());
    // The leader heard the broadcast, closed its replica and let go; the wipe took the lock after.
    expect(a.coordinator.role).toBe("retired");
    expect(b.coordinator.role).toBe("retired");
    const owners = world.locks.grants
      .filter((entry) => entry.name === lockNameOf(userA, realWs))
      .map((entry) => entry.owner);
    expect(owners[0]).toBe(a.workers[0]);
    expect(owners.at(-1)).toBe("B/main");
  });

  it("retries a delete the terminated worker's handles still block", async () => {
    const folder = root.folder(OPFS_REPLICAS_ROOT).folder(userA);
    const remove = folder.removeEntry.bind(folder);
    let blocked = 2;
    folder.removeEntry = async (name, options) => {
      if (name === wsFolders[1] && blocked-- > 0) {
        throw Object.assign(new Error("handles in use"), { name: "NoModificationAllowedError" });
      }
      return remove(name, options);
    };
    const result = await run(wipe("A"));
    expect(result.failed).toEqual([]);
    expect(result.wiped.slice().sort()).toEqual(wsFolders.slice().sort());
  });

  it("reports an OPFS error that is not 'not found' instead of pretending the wipe worked", async () => {
    const result = await run(
      wipe("A", {
        getOpfsRoot: async () => {
          throw Object.assign(new Error("denied"), { name: "SecurityError" });
        },
      }),
    );
    expect(result.failed).toEqual([{ wsHash: "", reason: "SecurityError: denied" }]);
    expect(isProfileRetired(world.storage, userA)).toBe(true);
  });

  it("keeps the wipe pending when the member's folder cannot be listed", async () => {
    const folder = await (
      await root.getDirectoryHandle(OPFS_REPLICAS_ROOT)
    ).getDirectoryHandle(userA);
    vi.spyOn(folder as FakeDirectory, "keys").mockImplementation(() => {
      throw Object.assign(new Error("gone"), { name: "InvalidStateError" });
    });
    const result = await run(wipe("A"));
    expect(result.failed).toEqual([{ wsHash: "", reason: "InvalidStateError: gone" }]);
    expect(isWipePending(world.storage, userA)).toBe(true);
  });

  it("works without OPFS and without a coordinator: it still retires the member", async () => {
    const result = await run(wipe("A", { getOpfsRoot: null }));
    expect(result.wiped).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(isProfileRetired(world.storage, userA)).toBe(true);
    expect(root.folder(OPFS_REPLICAS_ROOT).children.has(userA)).toBe(true);
  });

  it("recognizes only another tab's sign-out of the same member", () => {
    const message = {
      type: "sign-out",
      deploymentUrl: PROFILE.deploymentUrl,
      userId: PROFILE.userId,
      tabId: "A",
    };
    expect(isSignOutOf(message, PROFILE, "B")).toBe(true);
    expect(isSignOutOf(message, PROFILE, "A")).toBe(false);
    expect(isSignOutOf(message, OTHER, "B")).toBe(false);
    expect(isSignOutOf(null, PROFILE, "B")).toBe(false);
    expect(isSignOutOf("x", PROFILE, "B")).toBe(false);
  });
});
