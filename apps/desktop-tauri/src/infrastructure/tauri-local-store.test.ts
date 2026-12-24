import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { runLocalStoreContract } from "@rumik/infra-sync/testing";
import type {
  LocalBatch,
  LocalRow,
  OfflineDocDraft,
  OfflineNoteDraft,
  OutboxItem,
} from "@rumik/domain/repositories";
import { createSyncEngine, SYNC_SCHEMA_TABLE, syncedTables } from "@rumik/application/sync";
import type { ISyncTransport } from "@rumik/domain/repositories";
import { ReplicaReader } from "@rumik/sync-react";
import { afterEach, describe, expect, it } from "vitest";
import { readerEngineOf } from "@/features/sync/desktop-sync-provider";
import type {
  AccessStateDto,
  LocalBatchDto,
  LocalRowDto,
  OfflineDraftDto,
  OfflineNoteDraftDto,
  OutboxItemDto,
  RejectedItemDto,
} from "../bindings";
import { ReplicaIpcError, TauriLocalStore, toReplicaIpcError } from "./tauri-local-store";

type Call = { cmd: string; args: Record<string, unknown> };

const rowFromDto = (dto: LocalRowDto): LocalRow => ({
  table: dto.table,
  id: dto.id,
  scopeKey: dto.scopeKey,
  rev: dto.rev as number,
  data: JSON.parse(dto.dataJson) as Record<string, unknown>,
});

const rowToDto = (row: LocalRow): LocalRowDto => ({
  table: row.table,
  id: row.id,
  scopeKey: row.scopeKey,
  rev: row.rev,
  dataJson: JSON.stringify(row.data),
});

const itemFromDto = (dto: OutboxItemDto): OutboxItem => ({
  operationId: dto.operationId,
  fn: dto.fn,
  args: JSON.parse(dto.argsJson) as Record<string, unknown>,
  scopeKey: dto.scopeKey,
  createdAt: dto.createdAt as number,
  attempts: dto.attempts as number,
});

const itemToDto = (item: OutboxItem): OutboxItemDto => ({
  operationId: item.operationId,
  fn: item.fn,
  argsJson: JSON.stringify(item.args),
  scopeKey: item.scopeKey,
  createdAt: item.createdAt,
  attempts: item.attempts,
});

const draftFromDto = (dto: OfflineDraftDto): OfflineDocDraft => ({
  docId: dto.docId,
  scopeKey: dto.scopeKey,
  baseBodyRev: dto.baseBodyRev as number,
  baseContent: JSON.parse(dto.baseContentJson) as unknown,
  draftContent: JSON.parse(dto.draftContentJson) as unknown,
  updatedAt: dto.updatedAt as number,
});

const draftToDto = (draft: OfflineDocDraft): OfflineDraftDto => ({
  docId: draft.docId,
  scopeKey: draft.scopeKey,
  baseBodyRev: draft.baseBodyRev,
  baseContentJson: JSON.stringify(draft.baseContent),
  draftContentJson: JSON.stringify(draft.draftContent),
  updatedAt: draft.updatedAt,
});

const noteDraftFromDto = (dto: OfflineNoteDraftDto): OfflineNoteDraft => ({
  noteId: dto.noteId,
  scopeKey: dto.scopeKey,
  baseBodyRev: dto.baseBodyRev as number,
  baseContent: JSON.parse(dto.baseContentJson) as unknown,
  draftContent: JSON.parse(dto.draftContentJson) as unknown,
  updatedAt: dto.updatedAt as number,
});

const noteDraftToDto = (draft: OfflineNoteDraft): OfflineNoteDraftDto => ({
  noteId: draft.noteId,
  scopeKey: draft.scopeKey,
  baseBodyRev: draft.baseBodyRev,
  baseContentJson: JSON.stringify(draft.baseContent),
  draftContentJson: JSON.stringify(draft.draftContent),
  updatedAt: draft.updatedAt,
});

const batchFromDto = (batch: LocalBatchDto): LocalBatch => ({
  upserts: (batch.upserts ?? []).map(rowFromDto),
  deletes: batch.deletes ?? [],
  ...(batch.cursor
    ? { cursor: { scopeKey: batch.cursor.scopeKey, seq: batch.cursor.seq as number } }
    : {}),
  cursors: (batch.cursors ?? []).map((c) => ({ scopeKey: c.scopeKey, seq: c.seq as number })),
  hydrate: batch.hydrate ?? [],
  hydrated: batch.hydrated ?? [],
  childHeads: (batch.childHeads ?? []).map((h) => ({
    rootId: h.rootId,
    child: h.child as "body" | "comments",
    headRev: h.headRev as number,
    scopeKey: h.scopeKey,
  })),
  childHeadDeletes: batch.childHeadDeletes ?? [],
});

/**
 * A stand-in for the Rust replica at the IPC layer: it parses each command's DTOs the way
 * the Rust side does and applies them to a `MemoryLocalStore`. Going through Tauri's own
 * `mockIPC` checks the command names, the argument keys and the DTO conversion; the SQL
 * semantics are covered by the Rust tests.
 */
function installFakeReplica(): { calls: Call[]; open: Map<string, MemoryLocalStore> } {
  const open = new Map<string, MemoryLocalStore>();
  const calls: Call[] = [];

  mockIPC(async (cmd, payload) => {
    const args = (payload ?? {}) as Record<string, unknown>;
    calls.push({ cmd, args });
    if (cmd === "replica_open") {
      const key = `${args.deploymentUrl}|${args.userId}|${args.workspaceId}`;
      if (!open.has(key)) open.set(key, new MemoryLocalStore());
      return key;
    }
    const store = open.get(args.profileKey as string);
    if (store === undefined) throw new Error("Replica is not open");

    switch (cmd) {
      case "replica_close":
        open.delete(args.profileKey as string);
        return null;
      case "replica_clear":
        return store.clear().then(() => null);
      case "replica_get_access_state":
        return store.getAccessState();
      case "replica_set_access_state": {
        const state = args.state as AccessStateDto;
        return store
          .setAccessState({ accessVersion: state.accessVersion as number, scopes: state.scopes })
          .then(() => null);
      }
      case "replica_get_cursors": {
        const cursors = await store.getCursors();
        return Object.entries(cursors).map(([scopeKey, seq]) => ({ scopeKey, seq }));
      }
      case "replica_apply_batch":
        await store.applyBatch(batchFromDto(args.batch as LocalBatchDto));
        return null;
      case "replica_apply_batch_checked":
        return store.applyBatchChecked(
          batchFromDto(args.batch as LocalBatchDto),
          args.token as string,
        );
      case "replica_get_rows": {
        const { rows, token } = await store.getRows(args.keys as { table: string; id: string }[]);
        return { rows: rows.map((row) => (row === null ? null : rowToDto(row))), token };
      }
      case "replica_purge_scope":
        await store.purgeScope(args.scopeKey as string, args.rejectedAt as number);
        return null;
      case "replica_get_row": {
        const row = await store.getRow(args.table as string, args.id as string);
        return row === null ? null : rowToDto(row);
      }
      case "replica_list_rows": {
        const filter = args.filter as { scopeKey: string | null } | null;
        const rows = await store.listRows(
          args.table as string,
          filter?.scopeKey != null ? { scopeKey: filter.scopeKey } : undefined,
        );
        return rows.map(rowToDto);
      }
      case "replica_put_offline_draft":
        await store.putOfflineDraft(draftFromDto(args.draft as OfflineDraftDto));
        return null;
      case "replica_rebase_offline_draft":
        await store.rebaseOfflineDraft(
          args.docId as string,
          JSON.parse(args.baseContentJson as string),
        );
        return null;
      case "replica_get_offline_draft": {
        const draft = await store.getOfflineDraft(args.docId as string);
        return draft === null ? null : draftToDto(draft);
      }
      case "replica_list_offline_drafts": {
        const filter = args.filter as { scopeKey: string | null } | null;
        const drafts = await store.listOfflineDrafts(
          filter?.scopeKey != null ? { scopeKey: filter.scopeKey } : undefined,
        );
        return drafts.map(draftToDto);
      }
      case "replica_delete_offline_draft":
        await store.deleteOfflineDraft(args.docId as string);
        return null;
      case "replica_put_offline_note_draft":
        await store.putOfflineNoteDraft(noteDraftFromDto(args.draft as OfflineNoteDraftDto));
        return null;
      case "replica_rebase_offline_note_draft":
        await store.rebaseOfflineNoteDraft(
          args.noteId as string,
          JSON.parse(args.baseContentJson as string),
        );
        return null;
      case "replica_get_offline_note_draft": {
        const draft = await store.getOfflineNoteDraft(args.noteId as string);
        return draft === null ? null : noteDraftToDto(draft);
      }
      case "replica_list_offline_note_drafts": {
        const filter = args.filter as { scopeKey: string | null } | null;
        const drafts = await store.listOfflineNoteDrafts(
          filter?.scopeKey != null ? { scopeKey: filter.scopeKey } : undefined,
        );
        return drafts.map(noteDraftToDto);
      }
      case "replica_delete_offline_note_draft":
        await store.deleteOfflineNoteDraft(args.noteId as string);
        return null;
      case "replica_search_notes":
        return (await store.searchNotes(args.text as string)).map(rowToDto);
      case "replica_search_issues":
        return (await store.searchIssues(args.text as string)).map(rowToDto);
      case "replica_search_docs":
        return (await store.searchDocs(args.text as string)).map(rowToDto);
      case "replica_enqueue": {
        const optimistic = args.optimistic as LocalRowDto | null;
        await store.enqueue(
          itemFromDto(args.item as OutboxItemDto),
          optimistic === null ? undefined : rowFromDto(optimistic),
        );
        return null;
      }
      case "replica_list_outbox":
        return (await store.listOutbox()).map(itemToDto);
      case "replica_remove_outbox":
        await store.removeOutbox(args.operationId as string);
        return null;
      case "replica_bump_attempts":
        return store.bumpAttempts(args.operationId as string);
      case "replica_reject":
        await store.reject(
          itemFromDto(args.item as OutboxItemDto),
          args.code as string,
          args.messageText as string,
          args.rejectedAt as number,
        );
        return null;
      case "replica_list_rejected":
        return (await store.listRejected()).map(
          (item): RejectedItemDto => ({
            ...itemToDto(item),
            code: item.code,
            message: item.message,
            rejectedAt: item.rejectedAt,
          }),
        );
      case "replica_dismiss_rejected":
        await store.dismissRejected(args.operationId as string);
        return null;
      case "replica_count_queues": {
        const counts = await store.countQueues();
        return { outbox: counts.outbox, rejected: counts.rejected };
      }
      case "replica_list_bodies_to_prefetch":
        return store.listBodiesToPrefetch(args.limit as number);
      case "replica_list_pending_hydration":
        return store.listPendingHydration();
      case "replica_get_child_head":
        return store.getChildHead(args.rootId as string, args.child as "body" | "comments");
      default:
        throw new Error(`unexpected command: ${cmd}`);
    }
  });

  return { calls, open };
}

let profileCounter = 0;
const freshProfile = () => ({
  deploymentUrl: "https://test.convex.cloud",
  userId: `user-${++profileCounter}`,
  workspaceId: "ws-1",
});

let contractFake: ReturnType<typeof installFakeReplica> | null = null;

afterEach(() => {
  clearMocks();
  contractFake = null;
});

describe("TauriLocalStore", () => {
  // One fake per case, a new profile per `make()`: cases never share state, and a case that
  // opens two stores (a token of one against the other) keeps both reachable.
  runLocalStoreContract(async () => {
    contractFake ??= installFakeReplica();
    return TauriLocalStore.open(freshProfile());
  });

  it("opens the profile first and sends the key with every command", async () => {
    const core = installFakeReplica();
    const profile = freshProfile();
    const store = await TauriLocalStore.open(profile);

    expect(core.calls[0]).toEqual({ cmd: "replica_open", args: profile });
    await store.getCursors();
    expect(core.calls.at(-1)).toEqual({
      cmd: "replica_get_cursors",
      args: { profileKey: `${profile.deploymentUrl}|${profile.userId}|${profile.workspaceId}` },
    });
  });

  it("sends null for an absent optional argument and JSON text for documents", async () => {
    const core = installFakeReplica();
    const store = await TauriLocalStore.open(freshProfile());
    const row: LocalRow = {
      table: "issues",
      id: "i1",
      scopeKey: "ws",
      rev: 2,
      data: { title: "A" },
    };

    await store.listRows("issues");
    expect(core.calls.at(-1)?.args).toMatchObject({ table: "issues", filter: null });
    await store.listRows("issues", { scopeKey: "ws" });
    expect(core.calls.at(-1)?.args).toMatchObject({ filter: { scopeKey: "ws" } });

    await store.applyBatch({ upserts: [row], deletes: [] });
    const batch = core.calls.at(-1)?.args.batch as LocalBatchDto;
    expect(batch.cursor).toBeNull();
    expect(batch.upserts).toEqual([
      { table: "issues", id: "i1", scopeKey: "ws", rev: 2, dataJson: '{"title":"A"}' },
    ]);
    expect(batch.hydrate).toEqual([]);
    expect(batch.childHeadDeletes).toEqual([]);

    await store.enqueue({
      operationId: "o1",
      fn: "issues:update",
      args: { a: 1 },
      scopeKey: "ws",
      createdAt: 1,
      attempts: 0,
    });
    const enqueue = core.calls.at(-1)?.args;
    expect(enqueue?.optimistic).toBeNull();
    expect(enqueue?.item).toMatchObject({ fn: "issues:update", argsJson: '{"a":1}' });
  });

  it("forwards the item and the optimistic row in one enqueue call", async () => {
    const core = installFakeReplica();
    const store = await TauriLocalStore.open(freshProfile());
    const before = core.calls.length;

    await store.enqueue(
      {
        operationId: "o1",
        fn: "issues:create",
        args: {},
        scopeKey: "ws",
        createdAt: 1,
        attempts: 0,
      },
      { table: "issues", id: "i1", scopeKey: "ws", rev: 1, data: { title: "Draft" } },
    );

    expect(core.calls.slice(before).map((c) => c.cmd)).toEqual(["replica_enqueue"]);
  });

  it("clear empties the replica and keeps the profile open; close drops it", async () => {
    const core = installFakeReplica();
    const profile = freshProfile();
    const store = await TauriLocalStore.open(profile);
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });

    await store.clear();
    expect(await store.getAccessState()).toBeNull();
    expect(core.calls.some((c) => c.cmd === "replica_clear")).toBe(true);

    await store.close();
    expect(core.open.size).toBe(0);
    await expect(store.getAccessState()).rejects.toThrow("Replica is not open");
  });

  describe("change reports", () => {
    /** A scheduler the test fires by hand, standing in for the coalescer's timer. */
    function manualSchedule() {
      const queue = new Set<() => void>();
      return {
        schedule: (run: () => void) => {
          queue.add(run);
          return () => queue.delete(run);
        },
        pending: () => queue.size,
        fire: () => {
          for (const run of queue) {
            queue.delete(run);
            run();
          }
        },
      };
    }
    const row = (table: string, id: string): LocalRow => ({
      table,
      id,
      scopeKey: "team:A",
      rev: 1,
      data: { id },
    });
    const queued = (operationId: string): OutboxItem => ({
      operationId,
      fn: "issues:update",
      args: {},
      scopeKey: "team:A",
      createdAt: 1,
      attempts: 0,
    });

    async function open() {
      installFakeReplica();
      const timer = manualSchedule();
      const store = await TauriLocalStore.open(freshProfile(), undefined, {
        schedule: timer.schedule,
      });
      const seen: string[][] = [];
      const off = store.subscribeTables((tables) => seen.push([...tables].sort()));
      return { store, timer, seen, off };
    }

    it("names the tables each successful write changed, once per flush", async () => {
      const { store, timer, seen } = await open();
      await store.applyBatch({
        upserts: [row("issues", "i1"), row("statuses", "s1")],
        deletes: [{ table: "labels", id: "l1" }],
        cursor: { scopeKey: "team:A", seq: 2 },
      });
      await store.enqueue(queued("o1"), row("issues", "i2"));
      await store.setAccessState({ accessVersion: 1, scopes: ["team:A"] });
      expect(seen).toEqual([]);
      timer.fire();
      expect(seen).toEqual([["$access", "$cursors", "$outbox", "issues", "labels", "statuses"]]);
    });

    it("reports a checked batch only when it committed, with the tables of cursors", async () => {
      const { store, timer, seen } = await open();
      const { token } = await store.getRows([]);
      const batch = {
        upserts: [row("issues", "i1")],
        deletes: [],
        cursors: [{ scopeKey: "team:A", seq: 2 }],
      };
      expect(await store.applyBatchChecked(batch, token)).toEqual({ committed: true });
      timer.fire();
      expect(seen).toEqual([["$cursors", "issues"]]);
      seen.length = 0;

      // The same token is stale now: nothing was written, so nothing is reported.
      expect(await store.applyBatchChecked(batch, token)).toEqual({ committed: false });
      timer.fire();
      expect(seen).toEqual([]);
      expect(timer.pending()).toBe(0);
    });

    it("says nothing for a read, and nothing for a write that failed", async () => {
      const { store, timer, seen } = await open();
      await store.enqueue(queued("o1"));
      timer.fire();
      seen.length = 0;

      await store.getAccessState();
      await store.listRows("issues");
      await store.countQueues();
      await store.listBodiesToPrefetch(20);
      await store.getRows([{ table: "issues", id: "i1" }]);
      await expect(store.enqueue(queued("o1"))).rejects.toThrow();
      timer.fire();
      expect(seen).toEqual([]);
    });

    it("reports a purge and a clear as any table", async () => {
      const { store, timer, seen } = await open();
      await store.purgeScope("team:A", 1);
      timer.fire();
      await store.clear();
      timer.fire();
      expect(seen).toEqual([["*"], ["*"]]);
    });

    it("stops reporting to a listener that unsubscribed", async () => {
      const { store, timer, seen, off } = await open();
      off();
      await store.setAccessState({ accessVersion: 1, scopes: [] });
      timer.fire();
      expect(seen).toEqual([]);
    });

    it("closing the store cancels a pending notification", async () => {
      const { store, timer, seen } = await open();
      await store.setAccessState({ accessVersion: 1, scopes: [] });
      expect(timer.pending()).toBe(1);
      await store.close();
      expect(timer.pending()).toBe(0);
      timer.fire();
      expect(seen).toEqual([]);
    });
  });

  describe("a ReplicaReader over the desktop engine", () => {
    const SCOPE = "team:A";
    const transport: ISyncTransport = {
      pull: async () => ({
        kind: "ok",
        accessVersion: 1,
        scopes: [{ scopeKey: SCOPE, ops: [], hasMore: false }],
      }),
      bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
      fetchRoot: async () => ({ kind: "gone" }),
      query: async () => null,
      call: async () => null,
      isOnline: () => true,
      watchHeads: () => () => undefined,
    };
    const entity = (table: string, id: string): LocalRow => ({
      table,
      id,
      scopeKey: SCOPE,
      rev: 1,
      data: { id, scopeKey: SCOPE, title: id },
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    // The reader's own key names (`rowsKey`, `rowKey`), which the package does not export.
    const rowsKey = (table: string) => `rows|${table}|*`;
    const rowKey = (table: string, id: string) => `row|${table}|${id}`;

    /** A warm replica of one scope (no bootstrap, no backfill) and a reader that holds three keys. */
    async function held(withTables: boolean) {
      installFakeReplica();
      const queue = new Set<() => void>();
      const store = await TauriLocalStore.open(freshProfile(), undefined, {
        schedule: (run) => {
          queue.add(run);
          return () => queue.delete(run);
        },
      });
      await store.setAccessState({ accessVersion: 1, scopes: [SCOPE] });
      await store.applyBatch({
        upserts: [
          entity("issues", "i1"),
          entity("issues", "i2"),
          entity("statuses", "s1"),
          {
            table: SYNC_SCHEMA_TABLE,
            id: SCOPE,
            scopeKey: SCOPE,
            rev: 0,
            data: { tables: syncedTables() },
          },
        ],
        deletes: [],
        cursor: { scopeKey: SCOPE, seq: 0 },
      });
      const flush = () => {
        for (const run of queue) {
          queue.delete(run);
          run();
        }
      };
      // The reads of the held tables: the engine's own bookkeeping reads (`syncMeta`) are not the reader's.
      const reads: string[] = [];
      for (const method of ["listRows", "getRow"] as const) {
        const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
        (store as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
          if (args[0] === "issues" || args[0] === "statuses") {
            reads.push(`${method}:${String(args[0])}`);
          }
          return original(...args);
        };
      }
      const engine = createSyncEngine({ store, transport, now: () => 1 });
      const reader = new ReplicaReader(store, withTables ? readerEngineOf(engine, store) : engine);
      const releases = [
        reader.acquire(rowsKey("issues"), () => store.listRows("issues")),
        reader.acquire(rowsKey("statuses"), () => store.listRows("statuses")),
        reader.acquire(rowKey("issues", "i1"), () => store.getRow("issues", "i1")),
      ];
      flush();
      await settle();
      reads.length = 0;
      return { store, engine, reader, reads, flush, release: () => releases.forEach((r) => r()) };
    }

    it("re-reads no list in a round with nothing new", async () => {
      const x = await held(true);
      await x.engine.syncOnce();
      x.flush();
      await settle();
      expect(x.reads).toEqual([]);
      x.release();
    });

    it("re-reads only the keys that depend on the table a write changed", async () => {
      const x = await held(true);
      await x.store.applyBatch({ upserts: [entity("issues", "i3")], deletes: [] });
      x.flush();
      await settle();
      expect(x.reads.sort()).toEqual(["getRow:issues", "listRows:issues"]);
      expect(x.reader.get(rowsKey("issues"))).toHaveLength(3);

      x.reads.length = 0;
      await x.store.applyBatch({ upserts: [entity("statuses", "s2")], deletes: [] });
      x.flush();
      await settle();
      expect(x.reads).toEqual(["listRows:statuses"]);
      x.release();
    });

    it("a purge, which names any table, re-reads every held key", async () => {
      const x = await held(true);
      await x.store.purgeScope(SCOPE, 1);
      x.flush();
      await settle();
      expect(x.reads.sort()).toEqual(["getRow:issues", "listRows:issues", "listRows:statuses"]);
      expect(x.reader.get(rowsKey("issues"))).toEqual([]);
      x.release();
    });

    it("keeps the old behaviour for a store that reports nothing: every key after every event", async () => {
      const x = await held(false);
      await x.engine.syncOnce();
      await settle();
      expect(x.reads.filter((read) => read === "listRows:issues").length).toBeGreaterThan(0);
      expect(x.reads.filter((read) => read === "listRows:statuses").length).toBeGreaterThan(0);
      x.release();
    });
  });

  it("rejects a response with a missing number", async () => {
    clearMocks();
    mockIPC((cmd) => {
      if (cmd === "replica_open") return "k";
      return [{ table: "issues", id: "i1", scopeKey: "ws", rev: null, dataJson: "{}" }];
    });
    const store = await TauriLocalStore.open(freshProfile());

    await expect(store.listRows("issues")).rejects.toThrow("rev");
  });

  it("rejects with a ReplicaIpcError that carries the typed code of the rejected DTO", async () => {
    clearMocks();
    mockIPC((cmd) => {
      if (cmd === "replica_open") return "k";
      // Tauri rejects an invoke with the serialized DTO, a plain object and not an Error.
      return Promise.reject({ code: "BUSY", message: "database is locked" });
    });
    const store = await TauriLocalStore.open(freshProfile());

    const failure = await store.getCursors().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ReplicaIpcError);
    expect(failure).toMatchObject({
      name: "ReplicaIpcError",
      code: "BUSY",
      message: "database is locked",
    });
  });

  it("types an open failure too, and keeps any other error as it is", async () => {
    clearMocks();
    mockIPC(() => Promise.reject({ code: "NEWER_SCHEMA", message: "newer" }));
    await expect(TauriLocalStore.open(freshProfile())).rejects.toMatchObject({
      code: "NEWER_SCHEMA",
    });

    const plain = new Error("plain");
    expect(toReplicaIpcError(plain)).toBe(plain);
    expect(toReplicaIpcError("text")).toBe("text");
    expect(toReplicaIpcError({ message: "no code" })).toEqual({ message: "no code" });
  });
});
