import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { runLocalStoreContract } from "@rumik/infra-sync/testing";
import type {
  LocalRow,
  OfflineDocDraft,
  OfflineNoteDraft,
  OutboxItem,
} from "@rumik/domain/repositories";
import { afterEach, describe, expect, it } from "vitest";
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
      case "replica_apply_batch": {
        const batch = args.batch as LocalBatchDto;
        await store.applyBatch({
          upserts: (batch.upserts ?? []).map(rowFromDto),
          deletes: batch.deletes ?? [],
          ...(batch.cursor
            ? { cursor: { scopeKey: batch.cursor.scopeKey, seq: batch.cursor.seq as number } }
            : {}),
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
        return null;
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

afterEach(() => clearMocks());

describe("TauriLocalStore", () => {
  // Every `make()` installs a fresh fake over a new profile, so cases never share state.
  runLocalStoreContract(async () => {
    installFakeReplica();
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
