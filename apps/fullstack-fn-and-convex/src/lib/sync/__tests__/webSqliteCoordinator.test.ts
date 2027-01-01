// @vitest-environment node
import type { LocalRow } from "@rumik/domain/repositories";
import {
  NewerSchemaError,
  PROTOCOL_VERSION,
  ReplicaRetiredError,
} from "@rumik/infra-sync/web-sqlite";
import { ReplicaReader } from "@rumik/sync-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE, ServerTransport, World, settle, warmSqlite, type Tab } from "./webSqliteWorld";
import { lockNameOf, profileKeysOf, rpcChannelNameOf } from "@rumik/infra-sync/web-sqlite";

const issueRow = (id: string): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:A",
  rev: 1,
  data: { id, title: `Issue ${id}`, scopeKey: "team:A", updatedAt: 1 },
});

/** The reader's key for `useReplicaRows(table)` without a scope filter. */
const rowsKey = (table: string) => `rows|${table}|*`;

const write = (tab: Tab, id: string, operationId = `op-${id}`) =>
  tab.engine.write({
    fn: "issues:createIssue",
    args: { id },
    scopeKey: "team:A",
    optimistic: issueRow(id),
    operationId,
  });

async function channels() {
  const keys = await profileKeysOf(PROFILE);
  return {
    keys,
    rpc: rpcChannelNameOf(keys.profileKey),
    lock: lockNameOf(keys.userHash, keys.wsHash),
  };
}

describe("web SQLite coordinator", () => {
  let world: World;
  beforeEach(async () => {
    await warmSqlite();
    vi.useFakeTimers();
    world = new World();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("election (AC8)", () => {
    it("elects one leader: only it opens OPFS and watchHeads, the follower runs an unstarted engine", async () => {
      const { lock } = await channels();
      const a = await world.tab("A");
      const b = await world.tab("B");

      expect(a.coordinator.role).toBe("leader");
      expect(b.coordinator.role).toBe("follower");
      expect(world.opens).toBe(1);
      expect(world.locks.holderOf(lock)).toBe(a.workers[0]);
      expect(world.locks.queuedOwners(lock)).toEqual([b.workers[0]]);
      // The provider starts every tab's engine; only the leader's reaches the server.
      expect(a.transport.watchCalls).toBe(1);
      expect(b.transport.watchCalls).toBe(0);
    });

    it("loads the WASM only after the lock: a queued tab never opens a replica", async () => {
      const a = await world.tab("A");
      await world.tab("B");
      await world.tab("C");
      expect(world.opens).toBe(1);
      expect(a.coordinator.role).toBe("leader");
    });

    it("a follower reads and writes through the leader over RPC", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      await write(b, "1");
      await settle();

      const outbox = await a.coordinator.store.listOutbox();
      expect(outbox.map((item) => item.operationId)).toEqual(["op-1"]);
      expect(await b.coordinator.store.getRow("issues", "1")).toMatchObject({ id: "1" });
      expect(await world.disk().listOutbox()).toHaveLength(1);
    });

    it("the leader beats every 2 seconds", async () => {
      const { rpc } = await channels();
      await world.tab("A");
      const before = world.network.sent(rpc, "heartbeat").length;
      await vi.advanceTimersByTimeAsync(6_000);
      expect(world.network.sent(rpc, "heartbeat").length - before).toBe(3);
    });

    it("holds followers' calls while the leader loads: nothing times out", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      world.openGate = gate;
      const a = await world.tab("A");
      const b = await world.tab("B");
      expect(a.coordinator.role).not.toBe("leader");
      const read = b.coordinator.store.listOutbox();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(b.degraded).toEqual([]);
      release();
      await settle();
      expect(await read).toEqual([]);
      expect(a.coordinator.role).toBe("leader");
    });
  });

  describe("promotion (AC9)", () => {
    it("a follower write in flight when the leader crashes replays once, by operationId", async () => {
      // The leader commits the write, then dies before it can answer.
      let died: () => void = () => {};
      const never = new Promise<void>((resolve) => (died = resolve));
      world.hook("A", { after: (method) => (method === "enqueue" ? never : Promise.resolve()) });
      const a = await world.tab("A");
      const b = await world.tab("B");
      const pending = write(b, "1");
      await settle();
      expect(await world.disk().listOutbox()).toHaveLength(1);

      world.crash("A");
      died();
      await settle();
      await vi.advanceTimersByTimeAsync(0);
      await pending;

      expect(b.coordinator.role).toBe("leader");
      expect(world.opens).toBe(2);
      const outbox = await world.disk().listOutbox();
      expect(outbox.map((item) => item.operationId)).toEqual(["op-1"]);
      expect(a.coordinator.role).not.toBe("follower");
    });

    it("pagehide terminates the leader's worker synchronously, and a follower takes over", async () => {
      const { lock } = await channels();
      const a = await world.tab("A");
      const b = await world.tab("B");
      a.page.fire("pagehide");
      // Synchronous: no awaiting between the event and the lock being free.
      expect(world.locks.holderOf(lock)).not.toBe(a.workers[0]);
      expect(a.coordinator.role).toBe("suspended");
      await settle();
      expect(b.coordinator.role).toBe("leader");
      expect(b.transport.active).toBe(1);
      expect(a.transport.active).toBe(0);
    });

    it("a leader that closes gracefully hands the lock over after closing its database", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      const closing = a.coordinator.close();
      await settle();
      await closing;
      await settle();
      expect(b.coordinator.role).toBe("leader");
      expect(a.coordinator.role).toBe("retired");
    });

    it("notifies the leader's and the follower's readers once per batch of table changes", async () => {
      const { rpc } = await channels();
      const a = await world.tab("A");
      const b = await world.tab("B");
      const onLeader = vi.fn();
      const onFollower = vi.fn();
      a.coordinator.subscribeStoreChanged(onLeader);
      b.coordinator.subscribeStoreChanged(onFollower);
      const readers = { leader: vi.fn(), follower: vi.fn() };
      a.engine.subscribe(readers.leader);
      b.engine.subscribe(readers.follower);

      await write(b, "1");
      await write(b, "2");
      await write(b, "3");
      await vi.advanceTimersByTimeAsync(20);
      await settle();

      expect(world.network.sent(rpc, "store-changed")).toHaveLength(1);
      expect(onLeader).toHaveBeenCalledTimes(1);
      expect(onFollower).toHaveBeenCalledTimes(1);
      expect(new Set(onLeader.mock.calls[0]?.[0])).toEqual(new Set(["$outbox", "issues"]));
      expect(new Set(onFollower.mock.calls[0]?.[0])).toEqual(new Set(["$outbox", "issues"]));
      expect(readers.leader).toHaveBeenCalled();
      expect(readers.follower).toHaveBeenCalled();
    });

    it("a follower's offline write shows up in the leader's reader while its status stays offline", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      await a.engine.syncOnce();
      expect(a.engine.getStatus().state).toBe("offline");
      const heard = vi.fn();
      a.engine.subscribe(heard);

      await write(b, "1");
      await vi.advanceTimersByTimeAsync(20);
      await settle();

      expect(heard).toHaveBeenCalled();
      expect((await a.coordinator.store.listRows("issues")).map((row) => row.id)).toEqual(["1"]);
      expect(a.engine.getStatus().state).toBe("offline");
    });

    it("mirrors the leader's sync status to followers", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      await write(a, "1");
      await settle();
      expect(b.engine.getStatus().pending).toBe(1);
      expect(b.engine.getStatus().pending).toBe(a.engine.getStatus().pending);
    });
  });

  describe("busy, silent and stale leaders (AC10)", () => {
    it("never degrades a follower because the leader is busy with a slow batch", async () => {
      let finish: () => void = () => {};
      const slow = new Promise<void>((resolve) => (finish = resolve));
      world.hook("A", { before: (method) => (method === "applyBatch" ? slow : Promise.resolve()) });
      const a = await world.tab("A");
      const b = await world.tab("B");
      const batch = b.coordinator.store.applyBatch({
        upserts: [issueRow("1")],
        deletes: [],
        cursor: { scopeKey: "team:A", seq: 1 },
      });

      await vi.advanceTimersByTimeAsync(120_000);
      expect(b.coordinator.role).toBe("follower");
      expect(b.degraded).toEqual([]);
      expect(a.coordinator.role).toBe("leader");

      finish();
      await settle();
      await batch;
      expect(await b.coordinator.store.getCursors()).toEqual({ "team:A": 1 });
      expect(b.degraded).toEqual([]);
    });

    it("degrades a follower after 3 missed heartbeats and keeps its queued write", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      world.freeze("A"); // the leader's tab stops beating; its worker still holds the lock

      await vi.advanceTimersByTimeAsync(5_900);
      expect(b.coordinator.role).toBe("follower");
      await vi.advanceTimersByTimeAsync(2_200);
      expect(b.coordinator.role).toBe("degraded");
      expect(b.degraded.map((entry) => entry.reason)).toEqual(["leader-lost"]);
      // Online mode: the engine runs on the in-memory store, and the write is kept.
      expect(b.transport.active).toBe(1);
      await write(b, "1");
      expect((await b.coordinator.store.listOutbox()).map((item) => item.operationId)).toEqual([
        "op-1",
      ]);
      expect(a.coordinator.role).toBe("leader");
    });

    it("moves a degraded tab's queued writes into SQLite when it is finally promoted", async () => {
      const { lock } = await channels();
      await world.tab("A");
      const b = await world.tab("B");
      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.coordinator.role).toBe("degraded");
      await write(b, "1");
      await write(b, "2");

      // The frozen tab finally dies: its lock is released and B's queued request is granted.
      world.crash("A");
      await settle();

      expect(b.coordinator.role).toBe("leader");
      expect(world.locks.holderOf(lock)).toBe(b.workers[0]);
      const outbox = await world.disk().listOutbox();
      expect(outbox.map((item) => item.operationId)).toEqual(["op-1", "op-2"]);
      // The optimistic rows came along, so the screen keeps showing the queued issues.
      expect(
        (await world.disk().listRows("issues"))
          .map((row) => row.id)
          .slice()
          .sort(),
      ).toEqual(["1", "2"]);
      expect(b.transport.active).toBe(1);
    });

    it("a leader that hits NewerSchemaError releases the lock, degrades, and loses no queued write", async () => {
      const { lock } = await channels();
      world.openError = new NewerSchemaError(9, 1);
      const a = await world.tab("A");

      expect(a.coordinator.role).toBe("degraded");
      expect(a.degraded[0]?.reason).toBe("open-failed");
      expect(a.degraded[0]?.error).toMatchObject({ name: "NewerSchemaError" });
      expect(world.locks.holderOf(lock)).toBeNull();
      await write(a, "1");
      expect((await a.coordinator.store.listOutbox()).map((item) => item.operationId)).toEqual([
        "op-1",
      ]);
      expect(a.transport.active).toBe(1);

      // A newer build opens the same file: it takes the lock the old tab let go of.
      world.openError = null;
      const c = await world.tab("C");
      expect(c.coordinator.role).toBe("leader");
      // The old tab does not queue for the lock again.
      expect(world.locks.queuedOwners(lock)).toEqual([]);
    });

    it("a follower that hears a newer build degrades and stops queuing for the lock", async () => {
      const { rpc, lock } = await channels();
      await world.tab("A");
      const b = await world.tab("B");
      const intruder = world.network.factoryFor("future")(rpc);
      intruder.postMessage({
        protocolVersion: PROTOCOL_VERSION + 1,
        type: "heartbeat",
        leaderId: "f",
        ready: true,
      });
      await settle();
      expect(b.coordinator.role).toBe("degraded");
      expect(b.degraded.map((entry) => entry.reason)).toEqual(["protocol-mismatch"]);
      // An older tab must never take over from a newer leader.
      expect(world.locks.queuedOwners(lock)).toEqual([]);
    });

    it("a follower that hears an older build degrades but keeps its place in the lock queue", async () => {
      const { rpc, lock } = await channels();
      await world.tab("A");
      const b = await world.tab("B");
      const intruder = world.network.factoryFor("past")(rpc);
      intruder.postMessage({
        protocolVersion: PROTOCOL_VERSION - 1,
        type: "heartbeat",
        leaderId: "p",
        ready: true,
      });
      await settle();
      expect(b.coordinator.role).toBe("degraded");
      expect(world.locks.queuedOwners(lock)).toEqual([b.workers[0]]);
    });

    it("moves a degraded tab's rejected writes without bringing back their optimistic rows", async () => {
      await world.tab("A");
      const b = await world.tab("B");
      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.coordinator.role).toBe("degraded");
      const item = {
        operationId: "op-r",
        fn: "issues:create",
        args: { id: "r" },
        scopeKey: "team:A",
        createdAt: 1,
        attempts: 1,
      };
      await b.coordinator.store.enqueue(item, issueRow("r"));
      await b.coordinator.store.reject(item, "FORBIDDEN", "no", 2);

      world.crash("A");
      await settle();

      expect(b.coordinator.role).toBe("leader");
      expect((await world.disk().listRejected()).map((r) => r.operationId)).toEqual(["op-r"]);
      expect(await world.disk().listOutbox()).toEqual([]);
      expect(await world.disk().getRow("issues", "r")).toBeNull();
    });

    it("moves a degraded tab's offline drafts into SQLite without clobbering newer ones", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      const doc = (
        docId: string,
        text: string,
        updatedAt: number,
        variant: "sqlite" | "fallback",
      ) => ({
        docId,
        scopeKey: variant === "sqlite" ? "team:sqlite" : "team:fallback",
        baseBodyRev: variant === "sqlite" ? 1 : 11,
        baseContent: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `${variant} base for ${docId}` }],
            },
          ],
        },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt,
      });
      const note = (
        noteId: string,
        text: string,
        updatedAt: number,
        variant: "sqlite" | "fallback",
      ) => ({
        noteId,
        scopeKey: variant === "sqlite" ? "user:sqlite" : "user:fallback",
        baseBodyRev: variant === "sqlite" ? 2 : 13,
        baseContent: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: `${variant} base for ${noteId}` }],
            },
          ],
        },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt,
      });
      const sqliteDocNewer = doc("doc-newer", "sqlite wins", 300, "sqlite");
      const sqliteDocOlder = doc("doc-older", "sqlite older", 50, "sqlite");
      const sqliteNoteNewer = note("note-newer", "sqlite wins", 300, "sqlite");
      const sqliteNoteOlder = note("note-older", "sqlite older", 50, "sqlite");
      await a.coordinator.store.putOfflineDraft(sqliteDocNewer);
      await a.coordinator.store.putOfflineDraft(sqliteDocOlder);
      await a.coordinator.store.putOfflineNoteDraft(sqliteNoteNewer);
      await a.coordinator.store.putOfflineNoteDraft(sqliteNoteOlder);
      await settle();

      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.coordinator.role).toBe("degraded");
      const memoryDocNewer = doc("doc-newer", "memory loses", 100, "fallback");
      const memoryDocOlder = doc("doc-older", "memory wins", 100, "fallback");
      const memoryDocNew = doc("doc-memory", "new from memory", 100, "fallback");
      const memoryNoteNewer = note("note-newer", "memory loses", 100, "fallback");
      const memoryNoteOlder = note("note-older", "memory wins", 100, "fallback");
      const memoryNoteNew = note("note-memory", "new from memory", 100, "fallback");
      await b.coordinator.store.putOfflineDraft(memoryDocNewer);
      await b.coordinator.store.putOfflineDraft(memoryDocOlder);
      await b.coordinator.store.putOfflineDraft(memoryDocNew);
      await b.coordinator.store.putOfflineNoteDraft(memoryNoteNewer);
      await b.coordinator.store.putOfflineNoteDraft(memoryNoteOlder);
      await b.coordinator.store.putOfflineNoteDraft(memoryNoteNew);
      await settle();

      world.crash("A");
      await settle();

      expect(b.coordinator.role).toBe("leader");
      const disk = world.disk();
      expect(await disk.getOfflineDraft("doc-newer")).toEqual(sqliteDocNewer);
      expect(await disk.getOfflineDraft("doc-older")).toEqual(memoryDocOlder);
      expect(await disk.getOfflineDraft("doc-memory")).toEqual(memoryDocNew);
      expect(await disk.getOfflineNoteDraft("note-newer")).toEqual(sqliteNoteNewer);
      expect(await disk.getOfflineNoteDraft("note-older")).toEqual(memoryNoteOlder);
      expect(await disk.getOfflineNoteDraft("note-memory")).toEqual(memoryNoteNew);
    });

    it("keeps an older durable doc draft when replacing it during fallback migration fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const draft = (text: string, updatedAt: number) => ({
        docId: "doc-1",
        scopeKey: "team:fallback",
        baseBodyRev: 3,
        baseContent: { type: "doc", content: [] },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt,
      });
      const a = await world.tab("A");
      const b = await world.tab("B");
      const held = draft("older in SQLite", 50);
      await a.coordinator.store.putOfflineDraft(held);
      await settle();

      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.coordinator.role).toBe("degraded");
      const newer = draft("newer in memory", 100);
      await b.coordinator.store.putOfflineDraft(newer);
      await settle();

      const methods: string[] = [];
      world.hook("B", {
        before: (method) => {
          methods.push(method);
          return method === "replaceOfflineDraft"
            ? Promise.reject(new Error("replacement rejected"))
            : Promise.resolve();
        },
      });
      world.crash("A");
      await settle();
      warn.mockRestore();

      expect(b.coordinator.role).toBe("degraded");
      expect(b.degraded.map((entry) => entry.reason)).toEqual(["leader-lost", "open-failed"]);
      expect(methods).toContain("replaceOfflineDraft");
      expect(methods).not.toContain("deleteOfflineDraft");
      expect(await world.disk().getOfflineDraft("doc-1")).toEqual(held);
      expect(await b.coordinator.store.getOfflineDraft("doc-1")).toEqual(newer);
    });

    it("keeps an older durable note draft when replacing it during fallback migration fails", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const draft = (text: string, updatedAt: number) => ({
        noteId: "note-1",
        scopeKey: "user:fallback",
        baseBodyRev: 5,
        baseContent: { type: "doc", content: [] },
        draftContent: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        updatedAt,
      });
      const a = await world.tab("A");
      const b = await world.tab("B");
      const held = draft("older in SQLite", 50);
      await a.coordinator.store.putOfflineNoteDraft(held);
      await settle();

      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.coordinator.role).toBe("degraded");
      const newer = draft("newer in memory", 100);
      await b.coordinator.store.putOfflineNoteDraft(newer);
      await settle();

      const methods: string[] = [];
      world.hook("B", {
        before: (method) => {
          methods.push(method);
          return method === "replaceOfflineNoteDraft"
            ? Promise.reject(new Error("replacement rejected"))
            : Promise.resolve();
        },
      });
      world.crash("A");
      await settle();
      warn.mockRestore();

      expect(b.coordinator.role).toBe("degraded");
      expect(b.degraded.map((entry) => entry.reason)).toEqual(["leader-lost", "open-failed"]);
      expect(methods).toContain("replaceOfflineNoteDraft");
      expect(methods).not.toContain("deleteOfflineNoteDraft");
      expect(await world.disk().getOfflineNoteDraft("note-1")).toEqual(held);
      expect(await b.coordinator.store.getOfflineNoteDraft("note-1")).toEqual(newer);
    });

    it("keeps a degraded tab's engine off while the replica opens, then restarts it on SQLite", async () => {
      await world.tab("A");
      const b = await world.tab("B");
      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.transport.active).toBe(1);

      let release: () => void = () => {};
      world.openGate = new Promise<void>((resolve) => (release = resolve));
      world.crash("A");
      await settle();
      expect(b.coordinator.role).toBe("loading");
      expect(b.transport.active).toBe(0);

      release();
      await settle();
      expect(b.coordinator.role).toBe("leader");
      expect(b.transport.active).toBe(1);
    });
  });

  describe("page lifecycle and sign-out marker", () => {
    it("pageshow after the back/forward cache re-enters the election", async () => {
      const a = await world.tab("A");
      a.page.fire("pagehide");
      expect(a.coordinator.role).toBe("suspended");
      a.page.fire("pageshow", { persisted: false });
      expect(a.coordinator.role).toBe("suspended");
      a.page.fire("pageshow", { persisted: true });
      await settle();
      expect(a.coordinator.role).toBe("leader");
      expect(a.transport.active).toBe(1);
      expect(a.workers).toHaveLength(2);
    });

    it("pageshow from the back/forward cache checks the sign-out marker before it spawns a worker", async () => {
      const { keys } = await channels();
      const a = await world.tab("A");
      a.page.fire("pagehide");
      world.storage.setItem(`rumik.sqlite.retired:${keys.userHash}`, "1");
      a.page.fire("pageshow", { persisted: true });
      await settle();
      expect(a.coordinator.role).toBe("retired");
      expect(a.workers).toHaveLength(1);
      expect(world.opens).toBe(1);
    });

    it("pageshow restarts the engine of a tab that was degraded when it was frozen", async () => {
      await world.tab("A");
      const b = await world.tab("B");
      world.freeze("A");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(b.transport.active).toBe(1);
      b.page.fire("pagehide");
      expect(b.transport.active).toBe(0);
      b.page.fire("pageshow", { persisted: true });
      await settle();
      expect(b.transport.active).toBe(1);
    });

    it("a follower's write that is in flight while the leader closes gracefully is replayed on the next leader", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      const closing = a.coordinator.close();
      const pending = write(b, "1");
      await settle();
      await closing;
      await settle();
      await pending;
      expect(b.coordinator.role).toBe("leader");
      expect((await world.disk().listOutbox()).map((item) => item.operationId)).toEqual(["op-1"]);
      expect(a.coordinator.role).toBe("retired");
    });

    it("leaves nothing running when the worker cannot be created", async () => {
      const failing = world.tab("Z", {
        createWorker: () => {
          throw new Error("blocked by CSP");
        },
      });
      await expect(failing).rejects.toThrow("blocked by CSP");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("refuses to open once the member signed out of this browser", async () => {
      const { keys } = await channels();
      world.storage.setItem(`rumik.sqlite.retired:${keys.userHash}`, "1");
      await expect(world.tab("A")).rejects.toBeInstanceOf(ReplicaRetiredError);
      expect(world.opens).toBe(0);
    });

    it("a sign-out that lands between the lock grant and the open wins", async () => {
      const { keys } = await channels();
      const a = await world.tab("A");
      const b = await world.tab("B");
      world.storage.setItem(`rumik.sqlite.retired:${keys.userHash}`, "1");
      world.crash("A");
      await settle();
      expect(b.coordinator.role).toBe("retired");
      // The worker may already be opening when the grant reaches the page; the page lets go of it.
      expect(world.locks.holderOf((await channels()).lock)).toBeNull();
      expect(a.coordinator.role).not.toBe("follower");
    });
  });

  describe("table-scoped reads (ReplicaReader)", () => {
    it("a follower re-reads only the tables a store-changed names", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      const reads: string[] = [];
      const reader = new ReplicaReader(b.coordinator.store, b.engine as never);
      for (const table of ["issues", "statuses", "labels", "teams"]) {
        reader.acquire(rowsKey(table), async () => {
          reads.push(table);
          return b.coordinator.store.listRows(table);
        });
      }
      await settle();
      reads.length = 0;

      // The leader writes an issue: `store-changed` names `$outbox` and `issues`.
      await write(a, "1");
      await vi.advanceTimersByTimeAsync(50); // the leader's change coalescer waits one frame
      await settle();

      expect(reads).toEqual(["issues"]);
      expect(reader.get(rowsKey("issues"))).toHaveLength(1);
    });

    it("a degraded tab re-reads every key: its memory store reports no table", async () => {
      world.openError = new NewerSchemaError(9, 1);
      const a = await world.tab("A");
      await settle();
      expect(a.coordinator.role).toBe("degraded");
      const reads: string[] = [];
      const reader = new ReplicaReader(a.coordinator.store, a.engine as never);
      for (const table of ["issues", "statuses"]) {
        reader.acquire(rowsKey(table), async () => {
          reads.push(table);
          return a.coordinator.store.listRows(table);
        });
      }
      await settle();
      reads.length = 0;

      await write(a, "1");
      await settle();

      expect([...new Set(reads)].sort()).toEqual(["issues", "statuses"]);
    });

    it("persists lastSyncedAt in SQLite WASM, broadcasts it to followers, and restores it offline on reload", async () => {
      vi.setSystemTime(new Date(1_700_000_000_000));
      const server = new ServerTransport();
      const a = await world.tab("A", { transport: server });
      const b = await world.tab("B");
      await settle();

      const syncedAt = a.engine.getStatus().lastSyncedAt;
      expect(syncedAt).toBe(1_700_000_000_000);
      expect(b.engine.getStatus().lastSyncedAt).toBe(syncedAt);

      // Both tabs close; a new tab reloads offline against the same persisted OPFS SQLite disk.
      await a.coordinator.close();
      await b.coordinator.close();
      const c = await world.tab("C");
      await settle();

      expect(c.coordinator.role).toBe("leader");
      expect(c.engine.getStatus()).toMatchObject({ state: "offline", lastSyncedAt: syncedAt });
    });

    it("propagates a follower's saved view through SQLite WASM and refreshes only declared snapshot tables", async () => {
      const a = await world.tab("A");
      const b = await world.tab("B");
      const reads: string[] = [];
      const reader = new ReplicaReader(b.coordinator.store, b.engine as never);
      reader.acquire(
        "snapshot|views",
        async () => {
          reads.push("views");
          return b.coordinator.store.listRows("views");
        },
        ["$access", "$cursors", "workspaces", "memberPrefs", "views"],
      );
      reader.acquire(rowsKey("statuses"), async () => {
        reads.push("statuses");
        return b.coordinator.store.listRows("statuses");
      });
      await settle();
      reads.length = 0;

      // Writing syncMeta (as every idle round does) must not re-read the views snapshot.
      await a.coordinator.store.applyBatch({
        upserts: [
          {
            table: "syncMeta",
            id: "lastSyncedAt",
            scopeKey: "ws",
            rev: 0,
            data: { at: 1234 },
          },
        ],
        deletes: [],
      });
      await vi.advanceTimersByTimeAsync(50);
      await settle();
      expect(reads).toEqual([]);

      // Saving a private view from the follower writes through the leader and wakes only `views`.
      await b.engine.write({
        fn: "views:createView",
        args: { viewId: "v1" },
        scopeKey: "user:M",
        operationId: "op-v1",
        optimistic: {
          table: "views",
          id: "v1",
          scopeKey: "user:M",
          rev: 0,
          data: { id: "v1", name: "Urgent", scopeKey: "user:M" },
        },
      });
      await vi.advanceTimersByTimeAsync(50);
      await settle();

      expect(reads).toEqual(["views"]);
      expect(reader.get("snapshot|views")).toHaveLength(1);
      expect(await world.disk().getRow("views", "v1")).toMatchObject({ id: "v1" });
    });
  });
});
