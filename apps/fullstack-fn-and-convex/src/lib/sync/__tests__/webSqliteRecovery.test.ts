// @vitest-environment node
import type { LocalRow } from "@rumik/domain/repositories";
import { CorruptReplicaError, lockNameOf, profileKeysOf } from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE, World, settle, warmSqlite, type Tab } from "./webSqliteWorld";

const issueRow = (id: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title: `Issue ${id}`, scopeKey: "team:A", updatedAt: 1 },
});

const write = (tab: Tab, id: string) =>
  tab.engine.write({
    fn: "issues:create",
    args: { id },
    scopeKey: "team:A",
    optimistic: issueRow(id),
    operationId: `op-${id}`,
  });

const outboxIds = async (tab: Tab) =>
  (await tab.coordinator.store.listOutbox()).map((item) => item.operationId);

describe("a replica that fails for good while open (AC14, spec 5.2)", () => {
  let world: World;
  beforeEach(async () => {
    await warmSqlite();
    vi.useFakeTimers();
    world = new World();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const failNextEnqueueWith = (error: Error) => {
    let armed = true;
    world.hook("A", {
      before: async (method) => {
        if (method === "enqueue" && armed) {
          armed = false;
          throw error;
        }
      },
    });
  };

  it("SQLITE_FULL that dropping the bodies did not relieve: the tab carries its queue into memory and replays the failed write", async () => {
    const a = await world.tab("A");
    await write(a, "1");
    failNextEnqueueWith(Object.assign(new Error("database or disk is full"), { resultCode: 13 }));

    await write(a, "2");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(a.degraded.map((entry) => entry.reason)).toEqual(["storage-full"]);
    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2"]);
    // The lock is free: another tab, with a fresh quota or a reload, can take over.
    const { userHash, wsHash } = await profileKeysOf(PROFILE);
    expect(world.locks.holderOf(lockNameOf(userHash, wsHash))).toBeNull();
    // The queued item stays in the file for the next leader as well.
    expect((await world.disk().listOutbox()).map((item) => item.operationId)).toEqual(["op-1"]);
  });

  it("a corrupt file mid-session degrades the tab the same way and keeps the writes", async () => {
    const a = await world.tab("A");
    await write(a, "1");
    failNextEnqueueWith(new CorruptReplicaError(new Error("database disk image is malformed")));

    await write(a, "2");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(a.degraded.map((entry) => entry.reason)).toEqual(["corrupt"]);
    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2"]);
  });

  it("a follower takes over the lock the failed leader released", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await write(a, "1");
    await settle();

    expect(a.coordinator.role).toBe("degraded");
    expect(b.coordinator.role).toBe("leader");
  });

  it("calls queued behind the failing one are answered, never run on the closing database", async () => {
    const a = await world.tab("A");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await Promise.all([write(a, "1"), write(a, "2"), write(a, "3")]);
    await settle();

    expect((await outboxIds(a)).sort()).toEqual(["op-1", "op-2", "op-3"]);
    expect(a.coordinator.role).toBe("degraded");
  });

  it("a follower's write made while the leader fails lands on the next leader", async () => {
    const a = await world.tab("A");
    const b = await world.tab("B");
    failNextEnqueueWith(Object.assign(new Error("full"), { resultCode: 13 }));

    await write(a, "1");
    await write(b, "2");
    await settle();

    expect(b.coordinator.role).toBe("leader");
    const all = [...(await outboxIds(a)), ...(await outboxIds(b))];
    expect(all).toContain("op-1");
    expect(all).toContain("op-2");
  });

  it("close() called twice is one close", async () => {
    const a = await world.tab("A");
    const first = a.coordinator.close();
    const second = a.coordinator.close();
    expect(second).toBe(first);
    await settle();
    await first;
    expect(a.coordinator.role).toBe("retired");
  });
});
