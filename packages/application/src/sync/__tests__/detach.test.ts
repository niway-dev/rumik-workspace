import type { LocalBatch } from "@rumik/domain/repositories";
import { describe, expect, it, vi } from "vitest";
import type { BodyEvent } from "../cold-body-runtime";
import {
  MemoryLocalStore,
  deferred,
  emptyPull,
  localRow,
  pending,
  setup,
  setupWithTestClock,
  warmCurrent,
} from "./helpers";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Another tab takes over the same replica while this engine's round may still wait on a request.
describe("detach", () => {
  it("writes nothing from a snapshot page that answers after it", async () => {
    const { store, transport, engine } = setup();
    await store.setAccessState({ accessVersion: 1, scopes: ["team:A"] });
    transport.onPull = () => emptyPull(1, []);
    const page = deferred<{ startSeq: number; rows: never[]; next: null }>();
    transport.onBootstrap = () => page.promise;
    engine.start();
    void engine.syncOnce();
    await tick();
    const applyBatch = vi.spyOn(store, "applyBatch");

    engine.detach();
    page.resolve({
      startSeq: 5,
      rows: [{ table: "issues", row: { id: "i1", scopeKey: "team:A", rev: 1 } }] as never[],
      next: null,
    });
    await tick();

    expect(applyBatch).not.toHaveBeenCalled();
    expect(await store.getCursors()).toEqual({});
  });

  it("leaves a push whose answer comes late in the outbox, for the next owner to replay", async () => {
    const { store, transport, engine } = setup();
    await warmCurrent(store, 1, { "team:A": 1 });
    transport.onPull = () => emptyPull(1, ["team:A"]);
    await store.enqueue(pending("op-1", "team:A"));
    await store.enqueue(pending("op-2", "team:A", 2));
    const answer = deferred<unknown>();
    transport.onCall = () => answer.promise;
    engine.start();
    void engine.syncOnce();
    await tick();
    expect(transport.calls).toHaveLength(1);

    engine.detach();
    answer.resolve(null);
    await tick();

    expect((await store.listOutbox()).map((item) => item.operationId)).toEqual(["op-1", "op-2"]);
    expect(transport.calls).toHaveLength(1);
  });

  it("ends a round that was waiting on the store too", async () => {
    const store = new MemoryLocalStore();
    const { transport, engine } = setup(1000, { store });
    await warmCurrent(store, 1, { "team:A": 1 });
    transport.onPull = () => emptyPull(1, ["team:A"]);
    const gate = deferred<undefined>();
    const real = store.getCursors.bind(store);
    vi.spyOn(store, "getCursors").mockImplementationOnce(async () => {
      await gate.promise;
      return real();
    });
    void engine.syncOnce();
    await tick();

    engine.detach();
    gate.resolve(undefined);
    await tick();
    expect(transport.log).toEqual([]);
  });

  it("frees the round, so the engine works again at once when this tab leads later", async () => {
    const { store, transport, engine } = setup();
    await warmCurrent(store, 1, { "team:A": 1 });
    const hung = deferred<ReturnType<typeof emptyPull>>();
    transport.onPull = () => hung.promise;
    engine.start();
    void engine.syncOnce();
    await tick();

    engine.detach();
    await engine.idle();
    transport.onPull = () => emptyPull(1, ["team:A"]);
    await store.enqueue(pending("op-1", "team:A"));
    engine.start();
    await engine.syncOnce();
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });

    // The old answer neither clears the new round's slot nor changes the status.
    hung.resolve(emptyPull(9, ["team:A"]));
    await tick();
    expect(engine.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect(transport.calls).toHaveLength(1);
  });

  it("does not fail a member's write that was being queued", async () => {
    const store = new MemoryLocalStore();
    const { engine } = setup(1000, { store });
    const gate = deferred<undefined>();
    const real = store.countQueues.bind(store);
    vi.spyOn(store, "countQueues").mockImplementationOnce(async () => {
      await gate.promise;
      return real();
    });
    const written = engine.write({
      fn: "issues:createIssue",
      args: { id: "i1" },
      scopeKey: "team:A",
      operationId: "op-1",
    });
    await tick();
    engine.detach();
    gate.resolve(undefined);
    await expect(written).resolves.toBeUndefined();
  });

  it("keeps an open description live, which a plain stop() pauses", async () => {
    const h = setupWithTestClock();
    await warmCurrent(h.store, 1, { "team:A": 1 });
    await h.store.applyBatch({
      upserts: [localRow("bodies", "i1", "team:A", 3, { headRev: 3, content: { text: "cached" } })],
      deletes: [],
      childHeads: [{ rootId: "i1", child: "body", headRev: 5, scopeKey: "team:A" }],
    } satisfies LocalBatch);
    const events: BodyEvent[] = [];
    h.transport.onQuery = () => new Promise(() => {});
    h.engine.start();
    h.engine.openBodySession("i1", { onData: (event) => events.push(event) });
    await h.settle();
    h.engine.stop();
    h.transport.onQuery = () => ({
      rev: 5,
      headRev: 5,
      schemaVersion: 1,
      content: { text: "server" },
      scopeKey: "team:A",
    });

    h.engine.detach();
    await h.settle();
    await h.advance(0);
    expect(events).toEqual([{ body: { rev: 5, content: { text: "server" } }, stale: false }]);
    await h.dispose();
  });
});
