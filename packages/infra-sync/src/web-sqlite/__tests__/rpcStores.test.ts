import type { OutboxItem } from "@rumik/domain/repositories";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "../../memory-local-store";
import { FakeBroadcastNetwork } from "../fakes";
import { LeaderChangedError, NewerSchemaError } from "../index";
import { LeaderEndpoint } from "../leader-endpoint";
import { PROTOCOL_VERSION, serializeError } from "../protocol";
import { RemoteSqliteLocalStore } from "../remote-sqlite-local-store";

const CHANNEL = "rumik-sqlite-rpc:test";

const item = (operationId: string, createdAt = 1): OutboxItem => ({
  operationId,
  fn: "issues:update",
  args: { operationId, title: operationId },
  scopeKey: "team:A",
  createdAt,
  attempts: 0,
});

/** Lets every queued microtask, and the messages they post, run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await vi.advanceTimersByTimeAsync(0);
}

describe("leader endpoint and remote store", () => {
  let network: FakeBroadcastNetwork;
  beforeEach(() => {
    vi.useFakeTimers();
    network = new FakeBroadcastNetwork();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function leader(id: string, store = new MemoryLocalStore(), onFollowerWrite = vi.fn()) {
    const endpoint = new LeaderEndpoint({
      channel: network.factoryFor(id)(CHANNEL),
      leaderId: id,
      store,
      onFollowerWrite,
    });
    return { endpoint, store, onFollowerWrite };
  }

  function follower(
    tabId: string,
    extra: Partial<ConstructorParameters<typeof RemoteSqliteLocalStore>[0]> = {},
  ) {
    return new RemoteSqliteLocalStore({
      channel: network.factoryFor(tabId)(CHANNEL),
      tabId,
      ...extra,
    });
  }

  it("a follower that covers for its leader writes a checked batch on the leader's store", async () => {
    const { endpoint, store } = leader("A");
    endpoint.markReady();
    const remote = follower("B");
    const keys = [{ table: "issues", id: "i1" }];
    const batch = {
      upserts: [{ table: "issues", id: "i1", scopeKey: "team:A", rev: 1, data: { id: "i1" } }],
      deletes: [],
    };
    const { rows, token } = await remote.getRows(keys);
    expect(rows).toEqual([null]);
    expect(await remote.applyBatchChecked(batch, token)).toEqual({ committed: true });
    expect(await store.getRow("issues", "i1")).toMatchObject({ rev: 1 });
    // The rows moved since the read, so the same token is refused.
    expect(await remote.applyBatchChecked(batch, token)).toEqual({ committed: false });
    remote.close();
    endpoint.close();
  });

  it("holds a call until the leader is ready, then answers it from the leader's store", async () => {
    const { endpoint, store } = leader("A");
    await store.enqueue(item("op-1"));
    const remote = follower("B");
    const outbox = remote.listOutbox();
    await settle();
    // The leader is loading: the call waits, it does not time out and it is not sent.
    expect(network.sent(CHANNEL, "rpc")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30_000);
    endpoint.markReady();
    await settle();
    expect(await outbox).toEqual([item("op-1")]);
    expect(network.sent(CHANNEL, "rpc")).toHaveLength(1);
  });

  it("a follower write reaches the leader's outbox and asks it to sync", async () => {
    const { endpoint, store, onFollowerWrite } = leader("A");
    endpoint.markReady();
    const remote = follower("B");
    await settle();
    await remote.enqueue(item("op-1"));
    expect((await store.listOutbox()).map((queued) => queued.operationId)).toEqual(["op-1"]);
    expect(onFollowerWrite).toHaveBeenCalledTimes(1);
    remote.nudgeSync();
    await settle();
    expect(onFollowerWrite).toHaveBeenCalledTimes(2);
  });

  it("never reports a busy leader as lost while its heartbeats keep coming", async () => {
    const store = new MemoryLocalStore();
    const slow = new Promise<void>((resolve) => setTimeout(resolve, 60_000));
    const apply = store.applyBatch.bind(store);
    store.applyBatch = async (batch) => {
      await slow;
      await apply(batch);
    };
    const { endpoint } = leader("A", store);
    endpoint.markReady();
    const onLeaderLost = vi.fn();
    const remote = follower("B", { onLeaderLost });
    await settle();
    const batch = remote.applyBatch({
      upserts: [],
      deletes: [],
      cursor: { scopeKey: "s", seq: 1 },
    });
    await vi.advanceTimersByTimeAsync(59_000);
    expect(onLeaderLost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    await batch;
    expect(await remote.getCursors()).toEqual({ s: 1 });
    expect(onLeaderLost).not.toHaveBeenCalled();
  });

  it("reports a silent leader after 3 missed beats and an unanswered ping", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const onLeaderLost = vi.fn();
    const remote = follower("B", { onLeaderLost });
    await settle();
    endpoint.close();
    await vi.advanceTimersByTimeAsync(5_900);
    expect(onLeaderLost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(network.sent(CHANNEL, "ping")).toHaveLength(1);
    expect(onLeaderLost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onLeaderLost).toHaveBeenCalledTimes(1);
    remote.close();
  });

  it("a ping that is answered keeps the leader", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const onLeaderLost = vi.fn();
    const remote = follower("B", { onLeaderLost });
    await settle();
    // Heartbeats stop, but the leader's main thread still answers pings.
    (endpoint as unknown as { beat: () => void }).beat = () => {};
    await vi.advanceTimersByTimeAsync(10_000);
    expect(network.sent(CHANNEL, "pong")).not.toHaveLength(0);
    expect(onLeaderLost).not.toHaveBeenCalled();
    remote.close();
  });

  it("replays an in-flight enqueue on the next leader without duplicating it", async () => {
    const stuck = new MemoryLocalStore();
    stuck.enqueue = () => new Promise(() => {});
    const a = leader("A", stuck);
    a.endpoint.markReady();
    const remote = follower("B");
    await settle();
    const write = remote.enqueue(item("op-1"));
    await settle();
    expect(network.sent(CHANNEL, "rpc")).toHaveLength(1);

    // Leader A crashes. Leader B has the item already (A committed it before dying).
    network.dropOwner("A");
    a.endpoint.close();
    const b = leader("B2", new MemoryLocalStore());
    await b.store.enqueue(item("op-1"));
    b.endpoint.markReady();
    await settle();

    await write;
    expect(await b.store.listOutbox()).toEqual([item("op-1")]);
    const sent = network.sent(CHANNEL, "rpc") as { reqId: string; args: unknown[] }[];
    expect(sent).toHaveLength(2);
    expect(sent[1]?.reqId).toBe(sent[0]?.reqId);
    expect(sent[1]?.args).toEqual(sent[0]?.args);
  });

  it("does not send a call twice to the same leader", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const remote = follower("B");
    await settle();
    const read = remote.listOutbox();
    endpoint.markReady();
    await vi.advanceTimersByTimeAsync(2_000); // a heartbeat from the same leader
    await read;
    expect(network.sent(CHANNEL, "rpc")).toHaveLength(1);
  });

  it("fails calls in flight with LeaderChangedError when it is closed", async () => {
    const { endpoint } = leader("A", new MemoryLocalStore());
    const remote = follower("B");
    const pending = remote.listOutbox();
    const failure = expect(pending).rejects.toBeInstanceOf(LeaderChangedError);
    remote.close();
    await failure;
    await expect(remote.listOutbox()).rejects.toBeInstanceOf(LeaderChangedError);
    endpoint.close();
  });

  it("forwards store-changed tables and the leader's status", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const onStoreChanged = vi.fn();
    const onRemoteStatus = vi.fn();
    follower("B", { onStoreChanged, onRemoteStatus });
    await settle();
    endpoint.broadcastStoreChanged(["issues", "$outbox"]);
    endpoint.broadcastStatus({ state: "syncing" });
    await settle();
    expect(onStoreChanged).toHaveBeenCalledWith(["issues", "$outbox"]);
    expect(onRemoteStatus).toHaveBeenCalledWith({ state: "syncing" });
  });

  it("tells the followers when the leader's replica failed for good", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const onLeaderFallback = vi.fn();
    follower("B", { onLeaderFallback });
    await settle();
    endpoint.broadcastFallback("storage-full");
    await settle();
    expect(onLeaderFallback).toHaveBeenCalledWith("storage-full");
    // A closed endpoint says nothing more.
    endpoint.close();
    endpoint.broadcastFallback("corrupt");
    await settle();
    expect(onLeaderFallback).toHaveBeenCalledTimes(1);
  });

  it("ignores a leader-fallback from a leader it does not follow", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    const onLeaderFallback = vi.fn();
    follower("B", { onLeaderFallback });
    await settle();
    network.factoryFor("Z")(CHANNEL).postMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: "leader-fallback",
      leaderId: "Z",
      reason: "corrupt",
    });
    await settle();
    expect(onLeaderFallback).not.toHaveBeenCalled();
  });

  it("rebuilds the leader's errors, including NewerSchemaError", async () => {
    const store = new MemoryLocalStore();
    store.getAccessState = () => Promise.reject(new NewerSchemaError(9, 1));
    const { endpoint } = leader("A", store);
    endpoint.markReady();
    const remote = follower("B");
    await settle();
    const error = await remote.getAccessState().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NewerSchemaError);
    expect(serializeError(error)).toMatchObject({ userVersion: 9, supportedVersion: 1 });
  });

  it("refuses methods outside the RPC list and never clears over RPC", async () => {
    const { endpoint, store } = leader("A");
    endpoint.markReady();
    await store.enqueue(item("op-1"));
    const remote = follower("B");
    await settle();
    await expect(remote.clear()).rejects.toThrow(/not available over RPC/);
    const channel = network.factoryFor("C")(CHANNEL);
    channel.postMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: "rpc",
      reqId: "x",
      tabId: "C",
      method: "clear",
      args: [],
    });
    await settle();
    expect(await store.listOutbox()).toHaveLength(1);
    const results = network.sent(CHANNEL, "rpc-result") as {
      ok: boolean;
      error?: { message: string };
    }[];
    expect(results.at(-1)).toMatchObject({ ok: false });
  });

  it("counts the queues through the leader, and by listing them when the leader is an older build", async () => {
    const { endpoint, store } = leader("A");
    endpoint.markReady();
    await store.enqueue(item("op-1"));
    await store.enqueue(item("op-2", 2));
    await store.reject(item("op-3"), "X", "x", 1);
    const remote = follower("B");
    await settle();
    expect(await remote.countQueues()).toEqual({ outbox: 2, rejected: 1 });

    // A leader tab of the previous build lists "countQueues" nowhere: its answer is this error.
    const old = new MemoryLocalStore();
    await old.enqueue(item("op-9"));
    old.countQueues = () => Promise.reject(new Error("Unknown store method: countQueues"));
    network = new FakeBroadcastNetwork();
    leader("OLD", old).endpoint.markReady();
    const behind = follower("C");
    await settle();
    const calls = () =>
      (network.sent(CHANNEL, "rpc") as { method: string }[]).filter(
        (rpc) => rpc.method === "countQueues",
      );
    expect(await behind.countQueues()).toEqual({ outbox: 1, rejected: 0 });
    expect(await behind.countQueues()).toEqual({ outbox: 1, rejected: 0 });
    // It asked once, learned that this leader lacks the method and listed from then on.
    expect(calls()).toHaveLength(1);

    // Only that one error is answered by listing: any other failure still reaches the caller.
    network = new FakeBroadcastNetwork();
    const failing = new MemoryLocalStore();
    failing.countQueues = () => Promise.reject(new Error("disk I/O error"));
    leader("FAIL", failing).endpoint.markReady();
    const other = follower("D");
    await settle();
    await expect(other.countQueues()).rejects.toThrow("disk I/O error");
  });

  it("a follower of an older build degrades when it hears a newer leader", async () => {
    const onProtocolMismatch = vi.fn();
    follower("B", { onProtocolMismatch });
    const channel = network.factoryFor("A")(CHANNEL);
    channel.postMessage({
      protocolVersion: PROTOCOL_VERSION + 1,
      type: "heartbeat",
      leaderId: "A",
      ready: true,
    });
    await settle();
    expect(onProtocolMismatch).toHaveBeenCalledWith(PROTOCOL_VERSION + 1);
  });

  it("a leader answers a follower of another build with protocol-mismatch and ignores its call", async () => {
    const { endpoint, store } = leader("A");
    endpoint.markReady();
    const channel = network.factoryFor("C")(CHANNEL);
    channel.postMessage({
      protocolVersion: PROTOCOL_VERSION + 1,
      type: "rpc",
      reqId: "x",
      tabId: "C",
      method: "enqueue",
      args: [item("op-9")],
    });
    await settle();
    expect(network.sent(CHANNEL, "protocol-mismatch")).toMatchObject([
      { protocolVersion: PROTOCOL_VERSION, to: "C" },
    ]);
    expect(await store.listOutbox()).toEqual([]);
  });

  it("a new leader announcing itself with a hello answer lets a late follower in", async () => {
    const { endpoint } = leader("A");
    endpoint.markReady();
    await vi.advanceTimersByTimeAsync(20_000);
    const remote = follower("B");
    await settle();
    expect(await remote.listOutbox()).toEqual([]);
    expect(remote.currentLeaderId).toBe("A");
  });
});
