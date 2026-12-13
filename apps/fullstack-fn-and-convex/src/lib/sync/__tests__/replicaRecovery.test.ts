// @vitest-environment node
import {
  OPFS_REPLICAS_ROOT,
  lockNameOf,
  userHashOf,
  workspaceHashOf,
} from "@rumik/infra-sync/web-sqlite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { wipeWorkspaceReplica } from "../replica-recovery";
import type { OpfsDirectoryLike } from "../web-sqlite-sign-out";
import { PROFILE, World, settle } from "./webSqliteWorld";

class FakeDirectory implements OpfsDirectoryLike {
  readonly children = new Map<string, FakeDirectory>();
  busy = 0;
  async getDirectoryHandle(name: string): Promise<OpfsDirectoryLike> {
    const child = this.children.get(name);
    if (child === undefined) throw Object.assign(new Error("not found"), { name: "NotFoundError" });
    return child;
  }
  async removeEntry(name: string): Promise<void> {
    if (this.busy > 0) {
      this.busy -= 1;
      throw Object.assign(new Error("busy"), { name: "NoModificationAllowedError" });
    }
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

describe("wipeWorkspaceReplica (revocation, AC14)", () => {
  let world: World;
  let root: FakeDirectory;
  let userFolder: FakeDirectory;
  let userHash: string;
  let wsHash: string;

  beforeEach(async () => {
    world = new World();
    root = new FakeDirectory();
    userHash = await userHashOf(PROFILE.deploymentUrl, PROFILE.userId);
    wsHash = await workspaceHashOf(PROFILE.workspaceId);
    userFolder = root.folder(OPFS_REPLICAS_ROOT).folder(userHash);
    userFolder.folder(wsHash);
    userFolder.folder("other-workspace");
  });

  const wipe = (extra: Partial<Parameters<typeof wipeWorkspaceReplica>[0]> = {}) =>
    wipeWorkspaceReplica({
      deploymentUrl: PROFILE.deploymentUrl,
      userId: PROFILE.userId,
      workspaceId: PROFILE.workspaceId,
      locks: world.locks.forOwner("tab/main"),
      getOpfsRoot: async () => root,
      ...extra,
    });

  it("deletes only the revoked workspace's folder", async () => {
    const result = await wipe();
    expect(result).toEqual({ wiped: true });
    expect([...userFolder.children.keys()]).toEqual(["other-workspace"]);
  });

  it("treats a missing folder as wiped (OPFS evicted or already wiped by another tab)", async () => {
    userFolder.children.delete(wsHash);
    expect(await wipe()).toEqual({ wiped: true });
    root.children.clear();
    expect(await wipe()).toEqual({ wiped: true });
  });

  it("retries a delete that a closing worker still blocks", async () => {
    userFolder.busy = 1;
    expect(await wipe()).toEqual({ wiped: true });
    expect(userFolder.children.has(wsHash)).toBe(false);
  });

  it("reports a lock another tab never releases instead of throwing", async () => {
    vi.useFakeTimers();
    try {
      void world.locks
        .forOwner("stuck/worker")
        .request(lockNameOf(userHash, wsHash), {}, () => new Promise<never>(() => {}));
      await settle();
      let result: Awaited<ReturnType<typeof wipe>> | undefined;
      void wipe({ lockTimeoutMs: 500 }).then((value) => (result = value));
      // The hashes use real `crypto.subtle`, so keep advancing until the timeout has fired.
      for (let i = 0; i < 400 && result === undefined; i += 1) {
        await vi.advanceTimersByTimeAsync(25);
      }
      if (result === undefined) throw new Error("the wipe never finished");
      expect(result.wiped).toBe(false);
      expect(result.reason).toContain(lockNameOf(userHash, wsHash));
      expect(userFolder.children.has(wsHash)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing in a browser without OPFS", async () => {
    expect(await wipe({ getOpfsRoot: null })).toEqual({ wiped: true });
    expect(userFolder.children.has(wsHash)).toBe(true);
  });
});
