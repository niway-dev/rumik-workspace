// @vitest-environment node
import { TransportError, type LocalRow } from "@rumik/domain/repositories";
import { lockNameOf, profileKeysOf, rpcChannelNameOf } from "@rumik/infra-sync/web-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE, ServerTransport, World, settle, warmSqlite, type Tab } from "./webSqliteWorld";

const issueRow = (id: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title: `Issue ${id}`, scopeKey: "team:A", updatedAt: 1 },
});

const write = (tab: Tab, id: string) =>
  tab.engine.write({
    fn: "issues:createIssue",
    args: { id },
    scopeKey: "team:A",
    optimistic: issueRow(id),
    operationId: `op-${id}`,
  });

/** One tab's own Convex client: it can lose its identity while the others keep theirs. */
class TabClient extends ServerTransport {
  able = true;
  constructor() {
    super();
    const answer = this.pull;
    this.pull = (args) =>
      this.able ? answer(args) : Promise.reject(new TransportError("UNAUTHENTICATED", "no token"));
  }
}

// The member has many tabs and must never need to know which one syncs: when the leader cannot
// reach the server as the member and another tab can, that tab takes over by itself.
describe("handing the lead to a tab that can sync", () => {
  let world: World;
  let rpc: string;
  let lock: string;

  beforeEach(async () => {
    await warmSqlite();
    const keys = await profileKeysOf(PROFILE);
    rpc = rpcChannelNameOf(keys.profileKey);
    lock = lockNameOf(keys.userHash, keys.wsHash);
    vi.useFakeTimers();
    world = new World();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function openTab(name: string, able = true): Promise<Tab & { transport: TabClient }> {
    const transport = new TabClient();
    transport.able = able;
    const tab = await world.tab(name, { transport, canSync: () => transport.able });
    return tab as Tab & { transport: TabClient };
  }

  /** The tab's Convex client loses its identity, and its provider stops the engine for it. */
  function signOutTab(tab: Tab & { transport: TabClient }): void {
    tab.transport.able = false;
    tab.engine.stop();
    void tab.engine.syncOnce();
  }

  const pass = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
  };
  const leaders = (...tabs: Tab[]) =>
    tabs.filter((tab) => tab.coordinator.role === "leader").map((tab) => tab.name);

  it("pushes the queue from a healthy tab within seconds, with nobody touching anything", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    signOutTab(a);
    await write(b, "1");
    await settle();
    expect(b.transport.pushed).toEqual([]);

    await pass(8_000);

    expect(leaders(a, b)).toEqual(["B"]);
    expect(a.coordinator.role).toBe("follower");
    expect(b.transport.pushed).toEqual(["op-1"]);
    expect(a.transport.pushed).toEqual([]);
    expect(await world.disk().listOutbox()).toEqual([]);
    // Both show the truth of the tab that syncs now, the one without an identity included.
    expect(b.engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect(a.engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect([...a.degraded, ...b.degraded]).toEqual([]);
  });

  it("syncs what the tab without an identity writes after the handover", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    signOutTab(a);
    await pass(8_000);
    await write(a, "1");
    await pass(100);
    expect(b.transport.pushed).toEqual(["op-1"]);
  });

  it("keeps leading while no tab can sync, and never reopens the replica", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    signOutTab(a);
    signOutTab(b);
    await pass(120_000);
    expect(leaders(a, b)).toEqual(["A"]);
    expect(world.opens).toBe(1);
    expect(b.engine.getStatus()).toMatchObject({ state: "error", errorCode: "UNAUTHENTICATED" });
  });

  it("rides out a short loss: a token refresh closes the connection for a moment", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    a.transport.able = false;
    await pass(4_000);
    a.transport.able = true;
    await pass(4_000);
    a.transport.able = false;
    await pass(4_000);
    expect(leaders(a, b)).toEqual(["A"]);
    expect(world.opens).toBe(1);
  });

  it("goes through the tabs that cannot sync either until it reaches one that can", async () => {
    const a = await openTab("A");
    const b = await openTab("B", false);
    const c = await openTab("C", false);
    const d = await openTab("D");
    signOutTab(a);
    await write(b, "1");
    // The Web Lock is granted in order, so B and C hold it for a moment on the way.
    await pass(8_000);
    expect(leaders(a, b, c, d)).toEqual(["D"]);
    expect(d.transport.pushed).toEqual(["op-1"]);
  });

  it("stays with the new leader when the old one recovers", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    signOutTab(a);
    await pass(8_000);
    a.transport.able = true;
    a.engine.start();
    await pass(120_000);
    expect(leaders(a, b)).toEqual(["B"]);
    expect(world.opens).toBe(2);
    // And the first tab leads again, with a working engine, when it is needed.
    signOutTab(b);
    await write(b, "1");
    await pass(8_000);
    expect(leaders(a, b)).toEqual(["A"]);
    expect(a.transport.pushed).toEqual(["op-1"]);
  });

  it("does not wait for a request that hangs on a dead connection", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    a.transport.call = () => new Promise(() => {});
    await write(a, "1");
    await settle();
    a.transport.able = false;
    await pass(12_000);
    expect(leaders(a, b)).toEqual(["B"]);
    expect(b.transport.pushed).toEqual(["op-1"]);
    // The silence of the handover is shorter than the one that reads as a dead leader.
    expect(b.degraded).toEqual([]);
  });

  it("frees the lock when a tab closes with a request that hangs", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    a.transport.call = () => new Promise(() => {});
    await write(a, "1");
    await settle();
    void a.coordinator.close();
    await pass(5_000);
    expect(leaders(a, b)).toEqual(["B"]);
    expect(b.transport.pushed).toEqual(["op-1"]);
    expect(b.degraded).toEqual([]);
  });

  it("answers a follower's call made in the middle of the handover, exactly once", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    const c = await openTab("C");
    let release = () => {};
    signOutTab(a);
    await pass(3_000);
    world.openGate = new Promise<void>((resolve) => (release = resolve));
    await pass(6_000);
    expect(b.coordinator.role).toBe("loading");
    const writes = Promise.all([write(c, "1"), write(a, "2")]);
    await pass(1_000);
    release();
    await pass(1_000);
    await writes;
    expect([...b.transport.pushed].sort()).toEqual(["op-1", "op-2"]);
    expect(leaders(a, b, c)).toEqual(["B"]);
  });

  it("hands over on a follower's message when the hidden leader's own timers barely run", async () => {
    // A leader whose heartbeat fires once a minute, as in a background tab.
    const transport = new TabClient();
    const a = await world.tab("A", {
      transport,
      canSync: () => transport.able,
      heartbeatMs: 60_000,
    });
    const b = await openTab("B");
    transport.able = false;
    await pass(30_000);
    expect(leaders(a, b)).toEqual(["B"]);
    expect(b.degraded).toEqual([]);
  });

  it("keeps an open description of the demoted tab working", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    a.transport.query = () => new Promise(() => {});
    const bodies: unknown[] = [];
    a.engine.openBodySession("i1", { onData: (event) => bodies.push(event.body) });
    await settle();
    signOutTab(a);
    a.transport.query = () =>
      Promise.resolve({ rev: 1, headRev: 1, schemaVersion: 1, content: "hi", scopeKey: "team:A" });
    await pass(8_000);
    expect(leaders(a, b)).toEqual(["B"]);
    expect(bodies).toEqual([{ rev: 1, content: "hi" }]);
  });

  it("asks nothing and offers nothing without a `canSync`", async () => {
    await world.tab("A");
    await world.tab("B");
    await pass(30_000);
    expect(world.network.sent(rpc, "who-can-sync")).toEqual([]);
  });

  describe("what the member sees meanwhile", () => {
    it("a healthy tab never shows the failing leader's state", async () => {
      const a = await openTab("A");
      const b = await openTab("B");
      const seen = new Set<string>();
      b.engine.subscribe(() => {
        const { state, errorCode } = b.engine.getStatus();
        seen.add(errorCode ?? state);
      });
      signOutTab(a);
      await write(b, "1");
      await pass(10_000);
      expect(b.engine.getStatus().state).toBe("idle");
      expect([...seen].sort()).toEqual(["idle", "syncing"]);
    });

    it("says it when the handover does not come and this tab is out of sight", async () => {
      const transport = new TabClient();
      const a = await world.tab("A", { transport });
      const b = await world.tab("B", {
        transport: new TabClient(),
        canSync: () => true,
        isVisible: () => false,
      });
      transport.able = false;
      void a.engine.syncOnce();
      await settle();
      expect(b.engine.getStatus()).toMatchObject({ state: "syncing" });
      const snapshot = b.engine.getStatus();
      expect(b.engine.getStatus()).toBe(snapshot);
      await pass(21_000);
      expect(b.engine.getStatus()).toMatchObject({ errorCode: "UNAUTHENTICATED" });
    });
  });

  it("never sends a write of the abandoned round to the next leader's replica", async () => {
    const a = await openTab("A");
    const b = await openTab("B");
    const stale = { ...issueRow("1"), data: { ...issueRow("1").data, title: "stale" } };
    const optimistic = { ...issueRow("2"), data: { ...issueRow("2").data, title: "read" } };
    // Both reach the worker of A and are still there when the page freezes.
    let held = 0;
    world.hook("A", {
      before: (method) => {
        if (method !== "applyBatch") return Promise.resolve();
        held += 1;
        return new Promise(() => {});
      },
    });
    const round = a.coordinator.roundStore.applyBatch({ upserts: [stale], deletes: [] });
    const refused = expect(round).rejects.toThrow();
    const screen = a.coordinator.store.applyBatch({ upserts: [optimistic], deletes: [] });
    await settle();
    expect(held).toBeGreaterThan(0);
    a.page.fire("pagehide");
    await pass(1_000);
    expect(leaders(b)).toEqual(["B"]);
    a.page.fire("pageshow", { persisted: true });
    await pass(1_000);

    await refused;
    await screen;
    expect(await world.disk().getRow("issues", "1")).toBeNull();
    // What a screen wrote is still sent again.
    expect((await world.disk().getRow("issues", "2"))?.data.title).toBe("read");
  });

  describe("a tab that goes away in the middle of it", () => {
    /** Reaches the moment the old leader waits for its hung round, before its worker closes. */
    async function midway() {
      const a = await openTab("A");
      const b = await openTab("B");
      a.transport.call = () => new Promise(() => {});
      await write(a, "1");
      await settle();
      a.transport.able = false;
      await pass(8_500);
      // It still holds the lock, and it stopped beating: the handover has begun.
      expect(a.coordinator.role).toBe("leader");
      const beats = world.network.sent(rpc, "heartbeat").length;
      await pass(1_000);
      expect(world.network.sent(rpc, "heartbeat")).toHaveLength(beats);
      expect(b.coordinator.role).toBe("follower");
      return { a, b };
    }

    it("closes for good", async () => {
      const { a, b } = await midway();
      const closed = a.coordinator.close();
      await pass(6_000);
      await closed;
      expect(a.coordinator.role).toBe("retired");
      expect(leaders(b)).toEqual(["B"]);
      expect(world.locks.queuedOwners(lock)).toEqual([]);
    });

    it("signs out", async () => {
      const { a, b } = await midway();
      await a.coordinator.retire();
      await pass(6_000);
      expect(a.coordinator.role).toBe("retired");
      expect(world.locks.queuedOwners(lock)).toEqual([]);
      expect(leaders(b)).toEqual(["B"]);
    });

    // The queue is on the file too, so the write may reach the server from both: it keeps its
    // `operationId`, and the server answers the second one from the first.
    it("loses its worker, and goes on syncing on memory", async () => {
      const { a, b } = await midway();
      a.transport.able = true;
      const pulls = vi.spyOn(a.transport, "pull");
      world.failWorker("A");
      await pass(6_000);
      expect(a.coordinator.role).toBe("degraded");
      expect(pulls).toHaveBeenCalled();
      expect(a.engine.getStatus()).toMatchObject({ state: "idle" });
      expect(leaders(b)).toEqual(["B"]);
    });

    it("freezes and comes back", async () => {
      const { a, b } = await midway();
      a.page.fire("pagehide");
      await settle();
      a.page.fire("pageshow", { persisted: true });
      await pass(6_000);
      expect(a.coordinator.role).toBe("follower");
      expect(world.locks.queuedOwners(lock)).toHaveLength(1);
      expect(leaders(b)).toEqual(["B"]);
    });
  });
});
