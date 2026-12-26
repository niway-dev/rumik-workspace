import type {
  AccessState,
  ILocalStore,
  LocalBatch,
  LocalRow,
  OfflineDocDraft,
  OfflineNoteDraft,
  OptimisticRows,
  OutboxItem,
  RejectedItem,
  RowKey,
  RowToken,
} from "@rumik/domain/repositories";
import { optimisticRowList } from "@rumik/domain/repositories";
import { ChangeCoalescer, tablesChangedBy } from "@rumik/infra-sync/web-sqlite";
import {
  commands,
  type LocalBatchDto,
  type LocalRowDto,
  type OfflineDraftDto,
  type OfflineNoteDraftDto,
  type OutboxItemDto,
  type RejectedItemDto,
  type ReplicaErrorDto,
} from "../bindings";

/** The stable code of a failed replica command (`ReplicaErrorDto`'s `code`). */
export type ReplicaErrorCode = ReplicaErrorDto["code"];

/**
 * A replica command that failed. Tauri rejects an `invoke` with the serialized `ReplicaErrorDto`
 * (a plain object, not an `Error`), so the adapter converts it: callers get a real `Error` with a
 * `code` they can branch on (`NEWER_SCHEMA`, `BUSY`, `FULL`, `CORRUPT`, ...).
 */
export class ReplicaIpcError extends Error {
  override readonly name = "ReplicaIpcError";
  constructor(
    readonly code: ReplicaErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function isReplicaErrorDto(value: unknown): value is ReplicaErrorDto {
  if (typeof value !== "object" || value === null || value instanceof Error) return false;
  const { code, message } = value as { code?: unknown; message?: unknown };
  return typeof code === "string" && typeof message === "string";
}

/** A rejected `ReplicaErrorDto` becomes a `ReplicaIpcError`; anything else is returned as it is. */
export function toReplicaIpcError(error: unknown): unknown {
  return isReplicaErrorDto(error) ? new ReplicaIpcError(error.code, error.message) : error;
}

/** Every command of `native` rejects with a `ReplicaIpcError` instead of the raw DTO. */
function withTypedErrors(native: ReplicaCommands): ReplicaCommands {
  const wrapped: Record<string, unknown> = {};
  for (const [name, command] of Object.entries(native)) {
    wrapped[name] = async (...args: unknown[]) => {
      try {
        return await (command as (...a: unknown[]) => unknown)(...args);
      } catch (error) {
        throw toReplicaIpcError(error);
      }
    };
  }
  return wrapped as ReplicaCommands;
}

/** The subset of the generated bindings this adapter needs, injectable for tests. */
export type ReplicaCommands = Pick<
  typeof commands,
  | "replicaOpen"
  | "replicaClose"
  | "replicaClear"
  | "replicaGetAccessState"
  | "replicaSetAccessState"
  | "replicaGetCursors"
  | "replicaApplyBatch"
  | "replicaApplyBatchChecked"
  | "replicaPurgeScope"
  | "replicaGetRow"
  | "replicaGetRows"
  | "replicaListRows"
  | "replicaSearchIssues"
  | "replicaSearchDocs"
  | "replicaSearchNotes"
  | "replicaEnqueue"
  | "replicaListOutbox"
  | "replicaRemoveOutbox"
  | "replicaBumpAttempts"
  | "replicaReject"
  | "replicaListRejected"
  | "replicaCountQueues"
  | "replicaListBodiesToPrefetch"
  | "replicaDismissRejected"
  | "replicaListPendingHydration"
  | "replicaGetChildHead"
  | "replicaPutOfflineDraft"
  | "replicaRebaseOfflineDraft"
  | "replicaGetOfflineDraft"
  | "replicaListOfflineDrafts"
  | "replicaDeleteOfflineDraft"
  | "replicaPutOfflineNoteDraft"
  | "replicaRebaseOfflineNoteDraft"
  | "replicaGetOfflineNoteDraft"
  | "replicaListOfflineNoteDrafts"
  | "replicaDeleteOfflineNoteDraft"
>;

export type ReplicaProfile = { deploymentUrl: string; userId: string; workspaceId: string };

/**
 * specta types an `f64` as `number | null` (serde turns NaN into null). The core only
 * sends finite numbers, so a null here is a broken contract.
 */
function num(value: number | null, field: string): number {
  if (value === null) throw new Error(`replica ${field} is missing`);
  return value;
}

function toRow(dto: LocalRowDto): LocalRow {
  return {
    table: dto.table,
    id: dto.id,
    scopeKey: dto.scopeKey,
    rev: num(dto.rev, "rev"),
    data: JSON.parse(dto.dataJson) as Record<string, unknown>,
  };
}

function toRowDto(row: LocalRow): LocalRowDto {
  return {
    table: row.table,
    id: row.id,
    scopeKey: row.scopeKey,
    rev: row.rev,
    dataJson: JSON.stringify(row.data),
  };
}

function toItem(dto: OutboxItemDto): OutboxItem {
  return {
    operationId: dto.operationId,
    fn: dto.fn,
    args: JSON.parse(dto.argsJson) as Record<string, unknown>,
    scopeKey: dto.scopeKey,
    createdAt: num(dto.createdAt, "createdAt"),
    attempts: num(dto.attempts, "attempts"),
  };
}

function toItemDto(item: OutboxItem): OutboxItemDto {
  return {
    operationId: item.operationId,
    fn: item.fn,
    argsJson: JSON.stringify(item.args),
    scopeKey: item.scopeKey,
    createdAt: item.createdAt,
    attempts: item.attempts,
  };
}

function toRejected(dto: RejectedItemDto): RejectedItem {
  return {
    ...toItem(dto),
    code: dto.code,
    message: dto.message,
    rejectedAt: num(dto.rejectedAt, "rejectedAt"),
  };
}

function toDraft(dto: OfflineDraftDto): OfflineDocDraft {
  return {
    docId: dto.docId,
    scopeKey: dto.scopeKey,
    baseBodyRev: num(dto.baseBodyRev, "baseBodyRev"),
    baseContent: JSON.parse(dto.baseContentJson) as unknown,
    draftContent: JSON.parse(dto.draftContentJson) as unknown,
    updatedAt: num(dto.updatedAt, "updatedAt"),
  };
}

function toNoteDraft(dto: OfflineNoteDraftDto): OfflineNoteDraft {
  return {
    noteId: dto.noteId,
    scopeKey: dto.scopeKey,
    baseBodyRev: num(dto.baseBodyRev, "baseBodyRev"),
    baseContent: JSON.parse(dto.baseContentJson) as unknown,
    draftContent: JSON.parse(dto.draftContentJson) as unknown,
    updatedAt: num(dto.updatedAt, "updatedAt"),
  };
}

function toBatchDto(batch: LocalBatch): LocalBatchDto {
  return {
    upserts: batch.upserts.map(toRowDto),
    deletes: batch.deletes,
    cursor: batch.cursor ?? null,
    cursors: batch.cursors ?? [],
    hydrate: batch.hydrate ?? [],
    hydrated: batch.hydrated ?? [],
    childHeads: batch.childHeads ?? [],
    childHeadDeletes: batch.childHeadDeletes ?? [],
  };
}

/**
 * The desktop's `ILocalStore`: the sync engine runs in the webview and this adapter hands
 * every call to the Rust replica (`src-tauri/src/replica`), which owns one SQLite file per
 * profile. It owns no SQL: each method is one typed command, and the profile key the Rust
 * side returned from `replicaOpen` travels with every call.
 *
 * Every write that succeeded reports the tables it changed (`subscribeTables`), coalesced like
 * the web's leader store does, so `ReplicaReader` re-reads only the keys that depend on them.
 * The replica has one writer, this webview: the Rust commands of the mirror and the note audio
 * touch only their own tables, which no store method reads.
 */
export class TauriLocalStore implements ILocalStore {
  private readonly native: ReplicaCommands;
  private readonly listeners = new Set<(tables: readonly string[]) => void>();
  private readonly coalescer: ChangeCoalescer;
  private closed = false;

  private constructor(
    native: ReplicaCommands,
    /** The profile key the Rust core returned from `replicaOpen`; dictation names its audio by it. */
    readonly key: string,
    schedule?: (run: () => void) => () => void,
  ) {
    this.native = native;
    this.coalescer = new ChangeCoalescer((tables) => {
      // oxlint-disable-next-line unicorn/no-useless-spread -- the copy guards against a listener that unsubscribes while it runs
      for (const listener of [...this.listeners]) listener(tables);
    }, schedule);
  }

  /** Opens (creating if needed) the replica of one profile and returns its store. */
  static async open(
    profile: ReplicaProfile,
    native: ReplicaCommands = commands,
    options: { schedule?: (run: () => void) => () => void } = {},
  ): Promise<TauriLocalStore> {
    const typed = withTypedErrors(native);
    const key = await typed.replicaOpen(profile.deploymentUrl, profile.userId, profile.workspaceId);
    return new TauriLocalStore(typed, key, options.schedule);
  }

  /**
   * The tables the writes of this store changed, once per coalescing window (`"*"`: any table).
   * What `ReplicaReader` follows (`ReaderEngine.subscribeTables`). Not part of `ILocalStore`.
   */
  subscribeTables(listener: (tables: readonly string[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private changed(method: string, args: readonly unknown[], result?: unknown): void {
    if (!this.closed) this.coalescer.add(tablesChangedBy(method, args, result));
  }

  /** Drops the connection (not the file) and any notification still waiting. Not part of `ILocalStore`. */
  async close(): Promise<void> {
    this.closed = true;
    this.coalescer.dispose();
    this.listeners.clear();
    await this.native.replicaClose(this.key);
  }

  async clear(): Promise<void> {
    await this.native.replicaClear(this.key);
    this.changed("clear", []);
  }

  async getAccessState(): Promise<AccessState | null> {
    const state = await this.native.replicaGetAccessState(this.key);
    return state === null
      ? null
      : { accessVersion: num(state.accessVersion, "accessVersion"), scopes: state.scopes };
  }

  async setAccessState(state: AccessState): Promise<void> {
    await this.native.replicaSetAccessState(this.key, state);
    this.changed("setAccessState", [state]);
  }

  async getCursors(): Promise<Record<string, number>> {
    const cursors = await this.native.replicaGetCursors(this.key);
    return Object.fromEntries(cursors.map((c) => [c.scopeKey, num(c.seq, "seq")]));
  }

  async applyBatch(batch: LocalBatch): Promise<void> {
    await this.native.replicaApplyBatch(this.key, toBatchDto(batch));
    this.changed("applyBatch", [batch]);
  }

  async applyBatchChecked(batch: LocalBatch, token: RowToken): Promise<{ committed: boolean }> {
    const { committed } = await this.native.replicaApplyBatchChecked(
      this.key,
      toBatchDto(batch),
      token,
    );
    // A refused batch wrote nothing, so readers have nothing to re-read.
    this.changed("applyBatchChecked", [batch, token], { committed });
    return { committed };
  }

  async purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    await this.native.replicaPurgeScope(this.key, scopeKey, rejectedAt);
    this.changed("purgeScope", [scopeKey, rejectedAt]);
  }

  getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null> {
    return this.native.replicaGetChildHead(this.key, rootId, child);
  }

  async getRow(table: string, id: string): Promise<LocalRow | null> {
    const row = await this.native.replicaGetRow(this.key, table, id);
    return row === null ? null : toRow(row);
  }

  async getRows(keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }> {
    const { rows, token } = await this.native.replicaGetRows(this.key, keys);
    return { rows: rows.map((row) => (row === null ? null : toRow(row))), token };
  }

  listBodiesToPrefetch(limit: number): Promise<string[]> {
    return this.native.replicaListBodiesToPrefetch(this.key, limit);
  }

  async listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]> {
    const rows = await this.native.replicaListRows(
      this.key,
      table,
      filter === undefined ? null : { scopeKey: filter.scopeKey ?? null },
    );
    return rows.map(toRow);
  }

  async searchIssues(text: string): Promise<LocalRow[]> {
    return (await this.native.replicaSearchIssues(this.key, text)).map(toRow);
  }

  async searchDocs(text: string): Promise<LocalRow[]> {
    return (await this.native.replicaSearchDocs(this.key, text)).map(toRow);
  }

  async searchNotes(text: string): Promise<LocalRow[]> {
    return (await this.native.replicaSearchNotes(this.key, text)).map(toRow);
  }

  async enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void> {
    await this.native.replicaEnqueue(
      this.key,
      toItemDto(item),
      optimisticRowList(optimistic).map(toRowDto),
    );
    this.changed("enqueue", [item, optimistic]);
  }

  async listOutbox(): Promise<OutboxItem[]> {
    return (await this.native.replicaListOutbox(this.key)).map(toItem);
  }

  async removeOutbox(operationId: string): Promise<void> {
    await this.native.replicaRemoveOutbox(this.key, operationId);
    this.changed("removeOutbox", [operationId]);
  }

  async bumpAttempts(operationId: string): Promise<number> {
    const attempts = num(await this.native.replicaBumpAttempts(this.key, operationId), "attempts");
    this.changed("bumpAttempts", [operationId]);
    return attempts;
  }

  async reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void> {
    await this.native.replicaReject(this.key, toItemDto(item), code, message, rejectedAt);
    this.changed("reject", [item, code, message, rejectedAt]);
  }

  async listRejected(): Promise<RejectedItem[]> {
    return (await this.native.replicaListRejected(this.key)).map(toRejected);
  }

  async countQueues(): Promise<{ outbox: number; rejected: number }> {
    const counts = await this.native.replicaCountQueues(this.key);
    return { outbox: num(counts.outbox, "outbox"), rejected: num(counts.rejected, "rejected") };
  }

  async dismissRejected(operationId: string): Promise<void> {
    await this.native.replicaDismissRejected(this.key, operationId);
    this.changed("dismissRejected", [operationId]);
  }

  async putOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    await this.native.replicaPutOfflineDraft(this.key, {
      docId: draft.docId,
      scopeKey: draft.scopeKey,
      baseBodyRev: draft.baseBodyRev,
      baseContentJson: JSON.stringify(draft.baseContent),
      draftContentJson: JSON.stringify(draft.draftContent),
      updatedAt: draft.updatedAt,
    });
    this.changed("putOfflineDraft", [draft]);
  }

  async rebaseOfflineDraft(docId: string, baseContent: unknown): Promise<void> {
    await this.native.replicaRebaseOfflineDraft(this.key, docId, JSON.stringify(baseContent));
    this.changed("rebaseOfflineDraft", [docId, baseContent]);
  }

  async getOfflineDraft(docId: string): Promise<OfflineDocDraft | null> {
    const dto = await this.native.replicaGetOfflineDraft(this.key, docId);
    return dto === null ? null : toDraft(dto);
  }

  async listOfflineDrafts(filter?: { scopeKey?: string }): Promise<OfflineDocDraft[]> {
    const dtos = await this.native.replicaListOfflineDrafts(
      this.key,
      filter?.scopeKey === undefined ? null : { scopeKey: filter.scopeKey },
    );
    return dtos.map(toDraft);
  }

  async deleteOfflineDraft(docId: string): Promise<void> {
    await this.native.replicaDeleteOfflineDraft(this.key, docId);
    this.changed("deleteOfflineDraft", [docId]);
  }

  async putOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    await this.native.replicaPutOfflineNoteDraft(this.key, {
      noteId: draft.noteId,
      scopeKey: draft.scopeKey,
      baseBodyRev: draft.baseBodyRev,
      baseContentJson: JSON.stringify(draft.baseContent),
      draftContentJson: JSON.stringify(draft.draftContent),
      updatedAt: draft.updatedAt,
    });
    this.changed("putOfflineNoteDraft", [draft]);
  }

  async rebaseOfflineNoteDraft(noteId: string, baseContent: unknown): Promise<void> {
    await this.native.replicaRebaseOfflineNoteDraft(this.key, noteId, JSON.stringify(baseContent));
    this.changed("rebaseOfflineNoteDraft", [noteId, baseContent]);
  }

  async getOfflineNoteDraft(noteId: string): Promise<OfflineNoteDraft | null> {
    const dto = await this.native.replicaGetOfflineNoteDraft(this.key, noteId);
    return dto === null ? null : toNoteDraft(dto);
  }

  async listOfflineNoteDrafts(filter?: { scopeKey?: string }): Promise<OfflineNoteDraft[]> {
    const dtos = await this.native.replicaListOfflineNoteDrafts(
      this.key,
      filter?.scopeKey === undefined ? null : { scopeKey: filter.scopeKey },
    );
    return dtos.map(toNoteDraft);
  }

  async deleteOfflineNoteDraft(noteId: string): Promise<void> {
    await this.native.replicaDeleteOfflineNoteDraft(this.key, noteId);
    this.changed("deleteOfflineNoteDraft", [noteId]);
  }

  async listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]> {
    return this.native.replicaListPendingHydration(this.key);
  }
}
