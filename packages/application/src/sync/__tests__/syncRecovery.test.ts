import { afterEach, describe, expect, it } from "vitest";
import type { FeedOp, SyncPullResult } from "@rumik/domain/repositories";
import {
  TransportError,
  emptyPull,
  localRow,
  op,
  pending,
  setup,
  setupWithTestClock,
  warm,
  warmCurrent,
  type FakeTransport,
} from "./helpers";

/**
 * How a round recovers: a push failure keeps what the pass already pulled, a backlog is caught up
 * by one `syncOnce`, and an `INTERNAL` failure is retried. Timers run on a test clock.
 */

const create = (seq: number): FeedOp =>
  op({
    seq,
    operationId: `op-${seq}`,
    kind: "create",
    entityId: `i${seq}`,
    rootId: `i${seq}`,
    rootRev: 1,
    patch: { id: `i${seq}`, title: `Issue ${seq}` },
  });

const okPull = (ops: FeedOp[], hasMore = false): SyncPullResult => ({
  kind: "ok",
  accessVersion: 1,
  scopes: [{ scopeKey: "team:A", ops, hasMore }],
});

describe("a push failure keeps what the pass pulled", () => {
  async function pushFailing(code: string) {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onPull = () => okPull([create(2)]);
    h.transport.onCall = () => {
      throw new TransportError(code, `${code} on push`);
    };
    await h.engine.syncOnce();
    return h;
  }

  it.each(["RATE_LIMITED", "INTERNAL", "OFFLINE"])(
    "applies the pulled operations after a %s push failure, then ends with that error",
    async (code) => {
      const h = await pushFailing(code);
      expect(await h.store.getRow("issues", "i2")).not.toBeNull();
      expect((await h.store.getCursors())["team:A"]).toBe(2);
      expect((await h.store.listOutbox()).map((i) => i.operationId)).toEqual(["w1"]);
      expect(h.engine.getStatus()).toMatchObject(
        code === "OFFLINE" ? { state: "offline" } : { state: "error", errorCode: code },
      );
    },
  );

  it.each(["ACCESS_LOST", "MEMBER_REVOKED", "UNAUTHENTICATED"])(
    "applies nothing after a %s push failure: access is in doubt",
    async (code) => {
      const h = await pushFailing(code);
      expect(await h.store.getRow("issues", "i2")).toBeNull();
      expect((await h.store.getCursors())["team:A"]).toBe(1);
    },
  );

  it("surfaces the error of applying, not the push error, when applying throws", async () => {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onPull = () => okPull([create(2)]);
    h.transport.onCall = () => {
      throw new TransportError("RATE_LIMITED", "slow down");
    };
    // A pulled reply is written by `applyBatchChecked`, with its cursors.
    const applyBatchChecked = h.store.applyBatchChecked.bind(h.store);
    h.store.applyBatchChecked = async (batch, token) => {
      if (batch.cursors !== undefined) throw new Error("disk is full");
      return applyBatchChecked(batch, token);
    };
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
  });

  it("still pushes first and applies after, when the push succeeds", async () => {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onPull = () => okPull([create(2)]);
    const applyBatchChecked = h.store.applyBatchChecked.bind(h.store);
    h.store.applyBatchChecked = async (batch, token) => {
      if (batch.cursors !== undefined) h.transport.log.push("apply");
      return applyBatchChecked(batch, token);
    };
    await h.engine.syncOnce();
    // The push emptied the outbox, so a second pass follows; the first two events tell the order.
    const events = h.transport.log.filter(
      (entry) => entry === "apply" || entry.startsWith("call:"),
    );
    expect(events.slice(0, 2)).toEqual(["call:w1", "apply"]);
  });
});

describe("a backlog is caught up by one syncOnce", () => {
  const TOTAL = 1_500;
  const PAGE = 200;

  /** A server holding `total` operations that hands out `PAGE` per pull from the client's cursor. */
  function serveBacklog(transport: FakeTransport, total = TOTAL) {
    transport.onPull = ({ cursors }) => {
      const from = cursors["team:A"] ?? 0;
      const to = Math.min(from + PAGE, total);
      const ops = Array.from({ length: to - from }, (_, index) => create(from + index + 1));
      return okPull(ops, to < total);
    };
  }

  it.each([true, false])(
    "applies 1,500 pending operations in full (engine started: %s)",
    async (started) => {
      const h = setup();
      await warmCurrent(h.store, 1, { "team:A": 0 });
      serveBacklog(h.transport);
      if (started) h.engine.start();
      await h.engine.syncOnce();
      expect((await h.store.getCursors())["team:A"]).toBe(TOTAL);
      expect(await h.store.getRow("issues", `i${TOTAL}`)).not.toBeNull();
      expect(h.engine.getStatus()).toMatchObject({ state: "idle" });
      expect(h.engine.getStatus().lastSyncedAt).not.toBeNull();
      expect(h.transport.pulls).toHaveLength(Math.ceil(TOTAL / PAGE));
      h.engine.stop();
    },
  );

  it("notifies subscribers between the rounds of the catch-up", async () => {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 0 });
    serveBacklog(h.transport);
    const pullsAtEvent: number[] = [];
    h.engine.subscribe(() => pullsAtEvent.push(h.transport.pulls.length));
    await h.engine.syncOnce();
    // Five passes are one round: the readers hear about what it applied before the next starts.
    expect(pullsAtEvent).toContain(5);
  });

  it("stops by itself when a round made no progress", async () => {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 0 });
    h.transport.onPull = () => okPull([], true);
    await h.engine.syncOnce();
    expect(h.transport.pulls).toHaveLength(5);
    expect(h.engine.getStatus()).toMatchObject({ state: "syncing", lastSyncedAt: null });
  });

  it.each([true, false])(
    "ends when stop() is called during the catch-up (engine started: %s)",
    async (started) => {
      const h = setup();
      await warmCurrent(h.store, 1, { "team:A": 0 });
      serveBacklog(h.transport);
      const serve = h.transport.onPull;
      h.transport.onPull = (args) => {
        // The round in flight finishes its passes; no further round may follow it.
        if (h.transport.pulls.length === 3) h.engine.stop();
        return serve(args);
      };
      if (started) h.engine.start();
      await h.engine.syncOnce();
      expect(h.transport.pulls).toHaveLength(5);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(h.transport.pulls).toHaveLength(5);
      expect((await h.store.getCursors())["team:A"]).toBe(5 * PAGE);
    },
  );

  it("catches up in full when stop() and start() follow each other during a round", async () => {
    const h = setup();
    await warmCurrent(h.store, 1, { "team:A": 0 });
    // Enough for the new session to need more than one round of its own.
    const total = 2_500;
    serveBacklog(h.transport, total);
    const serve = h.transport.onPull;
    h.transport.onPull = (args) => {
      if (h.transport.pulls.length === 1) {
        h.engine.stop();
        h.engine.start();
        // The heads watch of the new session answers while the old round is still in flight.
        h.transport.fireHeads();
      }
      return serve(args);
    };
    h.engine.start();
    await h.engine.syncOnce();
    expect((await h.store.getCursors())["team:A"]).toBe(total);
    expect(h.engine.getStatus()).toMatchObject({ state: "idle" });
    h.engine.stop();
  });
});

describe("INTERNAL is retried", () => {
  type Harness = ReturnType<typeof setupWithTestClock>;
  const open: Harness[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((h) => h.dispose()));
  });

  async function ready(options: { prefetchBodies?: boolean } = {}) {
    const h = setupWithTestClock(1000, options);
    open.push(h);
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.onPull = () => emptyPull(1, ["team:A"]);
    h.engine.start();
    return h;
  }

  /** Fails `failures` times with INTERNAL, then answers `answer`. */
  function failing<T>(failures: number, answer: () => T) {
    let left = failures;
    return () => {
      if (left-- > 0) throw new TransportError("INTERNAL", "server crashed");
      return answer();
    };
  }

  it("retries a failed pull after the first backoff, and doubles it", async () => {
    const h = await ready();
    h.transport.onPull = failing(2, () => emptyPull(1, ["team:A"]));
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    expect(h.transport.pulls).toHaveLength(1);

    await h.advance(999);
    expect(h.transport.pulls).toHaveLength(1);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(2);
    expect(h.engine.getStatus().state).toBe("error");

    await h.advance(1_999);
    expect(h.transport.pulls).toHaveLength(2);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(3);
    expect(h.engine.getStatus()).toMatchObject({ state: "idle" });
    expect(h.engine.getStatus().errorCode).toBeUndefined();
  });

  it("retries a failed push, counting an attempt on the item", async () => {
    const h = await ready();
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onCall = failing(1, () => null);
    await h.engine.syncOnce();
    expect((await h.store.listOutbox()).map((i) => [i.operationId, i.attempts])).toEqual([
      ["w1", 1],
    ]);
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });

    await h.advance(1_000);
    await h.engine.idle();
    expect(h.transport.calls).toHaveLength(2);
    expect(await h.store.listOutbox()).toEqual([]);
    expect(h.engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
  });

  it("retries a failed bootstrap", async () => {
    const h = setupWithTestClock();
    open.push(h);
    h.transport.onPull = ({ clientAccessVersion }) =>
      clientAccessVersion === 1
        ? emptyPull(1, ["team:A"])
        : { kind: "reconcile", accessVersion: 1, scopes: ["team:A"] };
    h.transport.onBootstrap = failing(1, () => ({ startSeq: 0, rows: [], next: null }));
    h.engine.start();
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.transport.bootstraps).toHaveLength(2);
    expect(h.engine.getStatus().state).toBe("idle");
  });

  it("retries a failed fetchRoot", async () => {
    const h = await ready();
    await h.store.applyBatch({
      upserts: [],
      deletes: [],
      hydrate: [{ rootKind: "issue", rootId: "i1", scopeKey: "team:A" }],
    });
    h.transport.onFetchRoot = failing(1, () => ({ kind: "gone" as const }));
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.engine.getStatus().state).toBe("idle");
    expect(await h.store.listPendingHydration()).toEqual([]);
  });

  it("retries a failed body prefetch", async () => {
    const h = await ready({ prefetchBodies: true });
    await h.store.applyBatch({
      upserts: [localRow("issues", "i1", "team:A", 1)],
      deletes: [],
      childHeads: [{ rootId: "i1", child: "body", headRev: 1, scopeKey: "team:A" }],
    });
    h.transport.onQuery = failing(1, () => null);
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.transport.queries).toHaveLength(2);
    expect(h.engine.getStatus().state).toBe("idle");
  });

  it("retries the INTERNAL the engine raises for a second reconcile in one round", async () => {
    const h = await ready();
    let reconciles = 2;
    h.transport.onPull = () =>
      reconciles-- > 0
        ? { kind: "reconcile", accessVersion: 2, scopes: ["team:A"] }
        : emptyPull(2, ["team:A"]);
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.engine.getStatus().state).toBe("idle");
  });

  it("schedules no retry for an engine that was not started", async () => {
    const h = setupWithTestClock();
    open.push(h);
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.onPull = failing(1, () => emptyPull(1, ["team:A"]));
    await h.engine.syncOnce();
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(1);
  });

  it("cancels the retry on stop()", async () => {
    const h = await ready();
    h.transport.onPull = failing(1, () => emptyPull(1, ["team:A"]));
    await h.engine.syncOnce();
    h.engine.stop();
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(1);
  });

  it("replaces the retry with a newer round and starts the backoff over after a success", async () => {
    const h = await ready();
    h.transport.onPull = failing(1, () => emptyPull(1, ["team:A"]));
    await h.engine.syncOnce();
    await h.engine.syncOnce();
    expect(h.engine.getStatus().state).toBe("idle");
    expect(h.transport.pulls).toHaveLength(2);
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(2);

    h.transport.onPull = failing(1, () => emptyPull(1, ["team:A"]));
    await h.engine.syncOnce();
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(4);
  });

  it("schedules no retry for an error that is not a transport failure", async () => {
    const h = await ready();
    h.store.getAccessState = async () => {
      throw new Error("the replica is unreadable");
    };
    await h.engine.syncOnce();
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "INTERNAL" });
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(0);
  });

  it("rejects an item at its 6th INTERNAL failure, after about 31 s of backoff", async () => {
    const h = await ready();
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onCall = () => {
      throw new TransportError("INTERNAL", "server crashed");
    };
    await h.engine.syncOnce();
    // Waits of 1, 2, 4, 8 and 16 s lead to the 2nd through 6th attempts.
    for (const wait of [1_000, 2_000, 4_000, 8_000]) {
      await h.advance(wait);
      await h.engine.idle();
      expect(await h.store.listRejected()).toEqual([]);
    }
    expect(h.transport.calls).toHaveLength(5);
    expect((await h.store.listOutbox())[0]?.attempts).toBe(5);

    await h.advance(16_000);
    await h.engine.idle();
    expect(h.transport.calls).toHaveLength(6);
    expect((await h.store.listRejected()).map((r) => [r.operationId, r.code, r.attempts])).toEqual([
      ["w1", "INTERNAL", 6],
    ]);
    expect(await h.store.listOutbox()).toEqual([]);
  });

  it("keeps a queued write through a burst of rounds during a short INTERNAL outage", async () => {
    const h = await ready();
    await h.store.enqueue(pending("w1", "team:A"));
    let down = true;
    h.transport.onCall = () => {
      if (down) throw new TransportError("INTERNAL", "server crashed");
      return null;
    };
    // Ten edits or head changes at once: every round pushes, one attempt counts.
    for (let round = 0; round < 10; round += 1) await h.engine.syncOnce();
    expect(h.transport.calls).toHaveLength(10);
    expect((await h.store.listOutbox()).map((i) => [i.operationId, i.attempts])).toEqual([
      ["w1", 1],
    ]);

    down = false;
    await h.engine.syncOnce();
    expect(await h.store.listOutbox()).toEqual([]);
    expect(await h.store.listRejected()).toEqual([]);
  });

  it("still rejects a poison item under a constant stream of rounds, not before 31 s", async () => {
    const h = await ready();
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onCall = () => {
      throw new TransportError("INTERNAL", "server crashed");
    };
    let elapsed = 0;
    await h.engine.syncOnce();
    while ((await h.store.listRejected()).length === 0 && elapsed < 120_000) {
      await h.advance(500);
      elapsed += 500;
      await h.engine.syncOnce();
    }
    expect(elapsed).toBe(31_000);
  });

  it("keeps the cap of three attempts for ACCESS_LOST", async () => {
    const h = setup();
    await warm(h.store, 3, { ws: 1 });
    await h.store.enqueue(pending("w1", "ws"));
    h.transport.onPull = () => emptyPull(3, ["ws"]);
    h.transport.onCall = () => {
      throw new TransportError("ACCESS_LOST", "stale");
    };
    await h.engine.syncOnce();
    expect((await h.store.listRejected()).map((r) => [r.code, r.attempts])).toEqual([
      ["ACCESS_LOST", 3],
    ]);
  });
});
