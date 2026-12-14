import { afterEach, describe, expect, it, vi } from "vitest";
import type { BodyEvent } from "../cold-body-runtime";
import {
  TransportError,
  deferred,
  emptyPull,
  localRow,
  pending,
  setupWithTestClock,
  warmCurrent,
} from "./helpers";

/**
 * The COLD body session and the retry backoff, on a test clock: nothing here sleeps. A request that
 * the test answers by hand (`deferred`) stands for a slow network.
 */

type Harness = ReturnType<typeof setupWithTestClock>;
const open: Harness[] = [];
function harness(): Harness {
  const h = setupWithTestClock();
  open.push(h);
  return h;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((h) => h.dispose()));
});

const SERVER_BODY = {
  rev: 5,
  headRev: 5,
  schemaVersion: 1,
  content: { text: "server" },
  scopeKey: "team:A",
};

/** A stored body at `headRev`, with the server's head at `head`. */
async function seedBody(h: Harness, { headRev, head }: { headRev: number; head: number }) {
  await warmCurrent(h.store, 1, { "team:A": 1 });
  await h.store.applyBatch({
    upserts: [
      localRow("bodies", "i1", "team:A", headRev, { headRev, content: { text: "cached" } }),
    ],
    deletes: [],
    childHeads: [{ rootId: "i1", child: "body", headRev: head, scopeKey: "team:A" }],
  });
}

function listen() {
  const events: BodyEvent[] = [];
  const errors: TransportError[] = [];
  return {
    events,
    errors,
    handlers: {
      onData: (event: BodyEvent) => events.push(event),
      onError: (error: TransportError) => errors.push(error),
    },
  };
}

const CACHED = { rev: 3, content: { text: "cached" } };
const FRESH = { rev: 5, content: { text: "server" } };

describe("openBodySession", () => {
  it("delivers a fresh stored body at once and asks the server nothing", async () => {
    const h = harness();
    await seedBody(h, { headRev: 3, head: 3 });
    const { events, handlers } = listen();

    h.engine.openBodySession("i1", handlers);
    await h.settle();

    expect(events).toEqual([{ body: CACHED, stale: false }]);
    expect(h.transport.queries).toEqual([]);
  });

  it("delivers a stale stored body as stale, with no request, while offline", async () => {
    const h = harness();
    await seedBody(h, { headRev: 3, head: 5 });
    h.transport.online = false;
    const { events, errors, handlers } = listen();

    h.engine.openBodySession("i1", handlers);
    await h.settle();

    expect(events).toEqual([{ body: CACHED, stale: true }]);
    expect(errors).toEqual([]);
    expect(h.transport.queries).toEqual([]);
  });

  it("fetches a body that is not stored, keeps it, and delivers it fresh", async () => {
    const h = harness();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.onQuery = () => SERVER_BODY;
    const { events, handlers } = listen();

    h.engine.openBodySession("i1", handlers);
    await h.settle();

    expect(events).toEqual([{ body: FRESH, stale: false }]);
    expect((await h.store.getRow("bodies", "i1"))?.data.content).toEqual({ text: "server" });
  });

  it("never delivers an empty body over a known one that is not stored, offline", async () => {
    const h = harness();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    await h.store.applyBatch({
      upserts: [],
      deletes: [],
      childHeads: [{ rootId: "i1", child: "body", headRev: 4, scopeKey: "team:A" }],
    });
    h.transport.online = false;
    const { events, errors, handlers } = listen();

    h.engine.openBodySession("i1", handlers);
    await h.settle();

    expect(events).toEqual([]);
    expect(errors).toMatchObject([{ code: "OFFLINE" }]);
  });

  it("delivers null for an issue with no body, offline or online", async () => {
    const h = harness();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.online = false;
    const offline = listen();
    h.engine.openBodySession("i1", offline.handlers);
    await h.settle();
    expect(offline.events).toEqual([{ body: null, stale: false }]);

    h.transport.online = true;
    h.transport.onQuery = () => null;
    const online = listen();
    h.engine.openBodySession("i2", online.handlers);
    await h.settle();
    expect(online.events).toEqual([{ body: null, stale: false }]);
  });

  it("reports a rejected replica read as a TransportError instead of dying silently", async () => {
    const h = harness();
    await seedBody(h, { headRev: 3, head: 3 });
    vi.spyOn(h.store, "getRow").mockRejectedValue(new Error("disk is gone"));
    const { events, errors, handlers } = listen();

    h.engine.openBodySession("i1", handlers);
    await h.settle();
    await h.advance(1_000);

    expect(events).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(TransportError);
    expect(errors[0]).toMatchObject({ code: "INTERNAL", message: "disk is gone" });
  });

  describe("the 150 ms freshness window", () => {
    it("delivers the stale body at 150 ms, then the fresh one when the fetch ends", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, handlers } = listen();

      h.engine.openBodySession("i1", handlers);
      // The window opens once the stored copy has been read.
      await h.settle();
      await h.advance(149);
      expect(events).toEqual([]);

      await h.advance(1);
      expect(events).toEqual([{ body: CACHED, stale: true }]);

      // The wait did not cancel the request: it is still the one, and its answer arrives.
      await h.advance(5_000);
      reply.resolve(SERVER_BODY);
      await h.settle();
      expect(events).toEqual([
        { body: CACHED, stale: true },
        { body: FRESH, stale: false },
      ]);
      expect(h.transport.queries).toHaveLength(1);
    });

    it("delivers only the fresh body when the fetch ends inside the window", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, handlers } = listen();

      h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(100);
      reply.resolve(SERVER_BODY);
      await h.settle();
      expect(events).toEqual([{ body: FRESH, stale: false }]);

      // The window's timer is gone: no stale body follows the fresh one.
      await h.advance(1_000);
      expect(events).toEqual([{ body: FRESH, stale: false }]);
    });

    it("keeps the stale body when the late fetch fails with OFFLINE, and reports any other failure", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, errors, handlers } = listen();

      h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(150);
      reply.reject(new TransportError("OFFLINE", "gone"));
      await h.settle();
      expect(events).toEqual([{ body: CACHED, stale: true }]);
      expect(errors).toEqual([]);

      const other = listen();
      const second = deferred<unknown>();
      h.transport.onQuery = () => second.promise;
      h.engine.openBodySession("i1", other.handlers);
      await h.settle();
      await h.advance(150);
      second.reject(new TransportError("FORBIDDEN", "no"));
      await h.settle();
      expect(other.events).toEqual([{ body: CACHED, stale: true }]);
      expect(other.errors).toMatchObject([{ code: "FORBIDDEN" }]);
    });
  });

  describe("the 15 s grace window", () => {
    it("reuses the stored body of a reopen within 15 s: one request in all", async () => {
      const h = harness();
      await warmCurrent(h.store, 1, { "team:A": 1 });
      h.transport.onQuery = () => SERVER_BODY;
      const first = listen();
      const session = h.engine.openBodySession("i1", first.handlers);
      await h.settle();
      session.close();

      await h.advance(14_999);
      const second = listen();
      h.engine.openBodySession("i1", second.handlers);
      await h.settle();

      expect(second.events).toEqual([{ body: FRESH, stale: false }]);
      expect(h.transport.queries).toHaveLength(1);
    });

    it("shares the request in flight between a close and a reopen", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const first = listen();
      const closed = h.engine.openBodySession("i1", first.handlers);
      await h.settle();
      closed.close();
      await h.advance(10_000);

      const second = listen();
      h.engine.openBodySession("i1", second.handlers);
      await h.settle();
      await h.advance(150);
      reply.resolve(SERVER_BODY);
      await h.settle();

      expect(h.transport.queries).toHaveLength(1);
      expect(first.events).toEqual([]);
      expect(second.events).toEqual([
        { body: CACHED, stale: true },
        { body: FRESH, stale: false },
      ]);
    });

    it("shares one request between subscribers that are open together", async () => {
      const h = harness();
      await warmCurrent(h.store, 1, { "team:A": 1 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const a = listen();
      const b = listen();
      h.engine.openBodySession("i1", a.handlers);
      h.engine.openBodySession("i1", b.handlers);
      await h.settle();
      reply.resolve(SERVER_BODY);
      await h.settle();

      expect(h.transport.queries).toHaveLength(1);
      expect(a.events).toEqual([{ body: FRESH, stale: false }]);
      expect(b.events).toEqual([{ body: FRESH, stale: false }]);
    });

    it("serves a body the replica did not keep from memory inside the window, not after it", async () => {
      const h = harness();
      // No access state: the scope is not held, so the answer is delivered but not stored.
      h.transport.onQuery = () => SERVER_BODY;
      const first = listen();
      const opened = h.engine.openBodySession("i1", first.handlers);
      await h.settle();
      opened.close();
      expect(await h.store.getRow("bodies", "i1")).toBeNull();

      await h.advance(14_000);
      const within = listen();
      const reopened = h.engine.openBodySession("i1", within.handlers);
      await h.settle();
      reopened.close();
      expect(within.events).toEqual([{ body: FRESH, stale: false }]);
      expect(h.transport.queries).toHaveLength(1);

      // 15 s with nobody subscribed releases the session.
      await h.advance(15_000);
      const after = listen();
      h.engine.openBodySession("i1", after.handlers);
      await h.settle();
      expect(h.transport.queries).toHaveLength(2);
    });

    it("fetches again when the stored body was forgotten, not serving a deleted one", async () => {
      const h = harness();
      await warmCurrent(h.store, 1, { "team:A": 1 });
      h.transport.onQuery = () => SERVER_BODY;
      const first = listen();
      const opened = h.engine.openBodySession("i1", first.handlers);
      await h.settle();
      opened.close();
      expect(await h.store.getRow("bodies", "i1")).not.toBeNull();

      // `forget()`: a save dropped the stored copy.
      await h.store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: "i1" }] });
      const again = listen();
      h.engine.openBodySession("i1", again.handlers);
      await h.settle();

      expect(h.transport.queries).toHaveLength(2);
      expect(again.events).toEqual([{ body: FRESH, stale: false }]);
    });

    it("delivers nothing to a subscriber that closed", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, handlers } = listen();

      const session = h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(150);
      session.close();
      reply.resolve(SERVER_BODY);
      await h.settle();

      expect(events).toEqual([{ body: CACHED, stale: true }]);
    });
  });

  describe("stop()", () => {
    it("drops a fetch in flight: no callback and no write when the request answers later", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, errors, handlers } = listen();
      const applyBatch = vi.spyOn(h.store, "applyBatch");

      h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(100);
      h.engine.stop();
      reply.resolve(SERVER_BODY);
      await h.advance(60_000);

      expect(events).toEqual([]);
      expect(errors).toEqual([]);
      expect(applyBatch).not.toHaveBeenCalled();
      expect((await h.store.getRow("bodies", "i1"))?.rev).toBe(3);
    });

    it("cancels the pending 150 ms race and the late delivery after it", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const racing = listen();
      h.engine.openBodySession("i1", racing.handlers);
      await h.settle();
      await h.advance(50);
      h.engine.stop();
      await h.advance(150);
      expect(racing.events).toEqual([]);

      // And one that already showed the stale body is not given the fresh one.
      h.engine.start();
      const late = listen();
      h.engine.openBodySession("i1", late.handlers);
      await h.settle();
      await h.advance(150);
      expect(late.events).toEqual([{ body: CACHED, stale: true }]);
      h.engine.stop();
      reply.resolve(SERVER_BODY);
      await h.settle();
      expect(late.events).toEqual([{ body: CACHED, stale: true }]);
    });

    it("ends the sessions in grace, so a reopen after it starts clean", async () => {
      const h = harness();
      await warmCurrent(h.store, 1, { "team:A": 1 });
      h.transport.onQuery = () => SERVER_BODY;
      const opened = h.engine.openBodySession("i1", listen().handlers);
      await h.settle();
      opened.close();
      expect(h.transport.queries).toHaveLength(1);

      h.engine.stop();
      await h.store.applyBatch({ upserts: [], deletes: [{ table: "bodies", id: "i1" }] });
      const again = listen();
      h.engine.openBodySession("i1", again.handlers);
      await h.settle();

      expect(h.transport.queries).toHaveLength(2);
      expect(again.events).toEqual([{ body: FRESH, stale: false }]);
    });

    it("resumes a mounted subscriber when the engine starts again", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const { events, errors, handlers } = listen();
      const applyBatch = vi.spyOn(h.store, "applyBatch");

      h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(100);
      h.engine.stop();
      reply.resolve(SERVER_BODY);
      await h.advance(60_000);
      // The stopped session delivers and writes nothing, however late its request settles.
      expect(events).toEqual([]);
      expect(errors).toEqual([]);
      expect(applyBatch).not.toHaveBeenCalled();

      h.engine.start();
      await h.settle();
      await h.advance(0);

      expect(events).toEqual([{ body: FRESH, stale: false }]);
      expect(errors).toEqual([]);
      expect(h.transport.queries).toHaveLength(2);
    });

    it("does not resume a subscriber that closed while the engine was stopped", async () => {
      const h = harness();
      await seedBody(h, { headRev: 3, head: 5 });
      h.transport.onQuery = () => SERVER_BODY;
      const { events, errors, handlers } = listen();

      const opened = h.engine.openBodySession("i1", handlers);
      await h.settle();
      await h.advance(0);
      const delivered = events.length;
      const queried = h.transport.queries.length;
      h.engine.stop();
      opened.close();
      h.engine.start();
      await h.settle();
      await h.advance(60_000);

      expect(events).toHaveLength(delivered);
      expect(errors).toEqual([]);
      expect(h.transport.queries).toHaveLength(queried);
    });

    it("keeps openBody from writing the answer of a request that outlived it", async () => {
      const h = harness();
      await warmCurrent(h.store, 1, { "team:A": 1 });
      const reply = deferred<unknown>();
      h.transport.onQuery = () => reply.promise;
      const applyBatch = vi.spyOn(h.store, "applyBatch");

      const opened = h.engine.openBody("i1");
      await h.settle();
      h.engine.stop();
      reply.resolve(SERVER_BODY);

      await expect(opened).resolves.toEqual(FRESH);
      expect(applyBatch).not.toHaveBeenCalled();
      expect(await h.store.getRow("bodies", "i1")).toBeNull();
    });
  });
});

describe("recoverable failures", () => {
  const RECOVERABLE = ["RATE_LIMITED", "MIGRATING", "SERVICE_UNAVAILABLE"] as const;

  /** An engine that is started, holds team:A, and answers pulls with nothing new. */
  async function ready() {
    const h = harness();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.onPull = () => emptyPull(1, ["team:A"]);
    h.engine.start();
    return h;
  }

  describe.each(RECOVERABLE)("%s", (code) => {
    it("keeps the outbox item queued, counts no attempt and retries by itself", async () => {
      const h = await ready();
      await h.store.enqueue(pending("w1", "team:A"));
      let failures = 1;
      h.transport.onCall = () => {
        if (failures-- > 0) throw new TransportError(code, "later");
      };

      await h.engine.syncOnce();

      expect(h.engine.getStatus()).toMatchObject({
        state: "error",
        errorCode: code,
        pending: 1,
        rejected: 0,
      });
      expect((await h.store.listOutbox()).map((i) => [i.operationId, i.attempts])).toEqual([
        ["w1", 0],
      ]);

      await h.advance(999);
      expect(h.transport.calls).toHaveLength(1);
      await h.advance(1);
      await h.engine.idle();
      await h.settle();

      expect(h.transport.calls).toHaveLength(2);
      expect(await h.store.listOutbox()).toEqual([]);
      expect(await h.store.listRejected()).toEqual([]);
      expect(h.engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
      expect(h.engine.getStatus().errorCode).toBeUndefined();
    });

    it("retries a failed pull", async () => {
      const h = await ready();
      let failures = 1;
      h.transport.onPull = () => {
        if (failures-- > 0) throw new TransportError(code, "later");
        return emptyPull(1, ["team:A"]);
      };

      await h.engine.syncOnce();
      expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: code });
      expect(h.transport.pulls).toHaveLength(1);

      await h.advance(1_000);
      await h.engine.idle();
      expect(h.transport.pulls).toHaveLength(2);
      expect(h.engine.getStatus().state).toBe("idle");
    });
  });

  it("doubles the wait on each consecutive failure up to 30 s, and starts over after a success", async () => {
    const h = await ready();
    let failing = true;
    h.transport.onPull = () => {
      if (failing) throw new TransportError("SERVICE_UNAVAILABLE", "down");
      return emptyPull(1, ["team:A"]);
    };
    await h.engine.syncOnce();

    const waits: number[] = [];
    for (let round = 0; round < 7; round += 1) {
      const before = h.transport.pulls.length;
      let waited = 0;
      while (h.transport.pulls.length === before) {
        await h.advance(1_000);
        await h.engine.idle();
        waited += 1_000;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);

    failing = false;
    await h.advance(30_000);
    await h.engine.idle();
    expect(h.engine.getStatus().state).toBe("idle");

    // A new failure waits the first delay again.
    failing = true;
    await h.engine.syncOnce();
    const before = h.transport.pulls.length;
    await h.advance(999);
    expect(h.transport.pulls).toHaveLength(before);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(before + 1);
  });

  it("waits for the server's retryAfterMs, capped at 60 s", async () => {
    const h = await ready();
    let wait = 2_500;
    h.transport.onPull = () => {
      throw new TransportError("RATE_LIMITED", "slow down", wait);
    };
    await h.engine.syncOnce();

    await h.advance(2_499);
    expect(h.transport.pulls).toHaveLength(1);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(2);

    wait = 10 * 60_000;
    await h.advance(2_500);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(3);
    await h.advance(59_999);
    expect(h.transport.pulls).toHaveLength(3);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(4);
  });

  it.each([0, 50])(
    "never retries sooner than the backoff for a retryAfterMs of %i",
    async (hint) => {
      const h = await ready();
      h.transport.onPull = () => {
        throw new TransportError("MIGRATING", "moving", hint);
      };
      await h.engine.syncOnce();
      expect(h.transport.pulls).toHaveLength(1);

      // First retry: the 1 s base backoff, not the hint.
      await h.advance(0);
      await h.advance(999);
      expect(h.transport.pulls).toHaveLength(1);
      await h.advance(1);
      await h.engine.idle();
      expect(h.transport.pulls).toHaveLength(2);

      // Second retry: 2 s.
      await h.advance(1_999);
      expect(h.transport.pulls).toHaveLength(2);
      await h.advance(1);
      await h.engine.idle();
      expect(h.transport.pulls).toHaveLength(3);
    },
  );

  it("starts the backoff over after an offline round", async () => {
    const h = await ready();
    let failing = true;
    h.transport.onPull = () => {
      if (failing) throw new TransportError("SERVICE_UNAVAILABLE", "down");
      return emptyPull(1, ["team:A"]);
    };
    await h.engine.syncOnce();
    await h.advance(1_000);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(2);
    // The next retry would wait 4 s (attempt 2).

    h.transport.online = false;
    await h.engine.syncOnce();
    expect(h.engine.getStatus().state).toBe("offline");
    h.transport.online = true;
    await h.engine.syncOnce();
    const before = h.transport.pulls.length;
    expect(h.engine.getStatus().state).toBe("error");

    await h.advance(999);
    expect(h.transport.pulls).toHaveLength(before);
    await h.advance(1);
    await h.engine.idle();
    expect(h.transport.pulls).toHaveLength(before + 1);
  });

  it("cancels the scheduled retry on stop()", async () => {
    const h = await ready();
    h.transport.onPull = () => {
      throw new TransportError("RATE_LIMITED", "slow down");
    };
    await h.engine.syncOnce();
    h.engine.stop();

    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(1);
  });

  it("cancels the scheduled retry when another sync starts", async () => {
    const h = await ready();
    let failing = true;
    h.transport.onPull = () => {
      if (failing) throw new TransportError("RATE_LIMITED", "slow down");
      return emptyPull(1, ["team:A"]);
    };
    await h.engine.syncOnce();
    expect(h.transport.pulls).toHaveLength(1);

    // A head change (or a manual sync) runs a round now; the timer must not add a second one.
    failing = false;
    await h.engine.syncOnce();
    expect(h.transport.pulls).toHaveLength(2);
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(2);
  });

  it("schedules no retry for an engine that was not started", async () => {
    const h = harness();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    h.transport.onPull = () => {
      throw new TransportError("RATE_LIMITED", "slow down");
    };
    await h.engine.syncOnce();
    await h.advance(120_000);
    expect(h.transport.pulls).toHaveLength(1);
    expect(h.engine.getStatus()).toMatchObject({ state: "error", errorCode: "RATE_LIMITED" });
  });

  it("still rejects an item for a failure that is the item's own", async () => {
    const h = await ready();
    await h.store.enqueue(pending("w1", "team:A"));
    h.transport.onCall = () => {
      throw new TransportError("VALIDATION", "bad");
    };
    await h.engine.syncOnce();
    expect((await h.store.listRejected()).map((r) => r.operationId)).toEqual(["w1"]);
    expect(h.engine.getStatus().state).toBe("idle");
  });
});
