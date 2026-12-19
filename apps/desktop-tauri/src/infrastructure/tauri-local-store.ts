import type {
  AccessState,
  ILocalStore,
  LocalBatch,
  LocalRow,
  OfflineDocDraft,
  OfflineNoteDraft,
  OutboxItem,
  RejectedItem,
} from "@rumik/domain/repositories";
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
  | "replicaPurgeScope"
  | "replicaGetRow"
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
  | "replicaDismissRejected"
  | "replicaListPendingHydration"
  | "replicaGetChildHead"
  | "replicaPutOfflineDraft"
  | "replicaGetOfflineDraft"
  | "replicaListOfflineDrafts"
  | "replicaDeleteOfflineDraft"
  | "replicaPutOfflineNoteDraft"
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
 */
export class TauriLocalStore implements ILocalStore {
  private readonly native: ReplicaCommands;

  private constructor(
    native: ReplicaCommands,
    /** The profile key the Rust core returned from `replicaOpen`; dictation names its audio by it. */
    readonly key: string,
  ) {
    this.native = native;
  }

  /** Opens (creating if needed) the replica of one profile and returns its store. */
  static async open(
    profile: ReplicaProfile,
    native: ReplicaCommands = commands,
  ): Promise<TauriLocalStore> {
    const typed = withTypedErrors(native);
    const key = await typed.replicaOpen(profile.deploymentUrl, profile.userId, profile.workspaceId);
    return new TauriLocalStore(typed, key);
  }

  /** Drops the connection (not the file). Not part of `ILocalStore`. */
  async close(): Promise<void> {
    await this.native.replicaClose(this.key);
  }

  async clear(): Promise<void> {
    await this.native.replicaClear(this.key);
  }

  async getAccessState(): Promise<AccessState | null> {
    const state = await this.native.replicaGetAccessState(this.key);
    return state === null
      ? null
      : { accessVersion: num(state.accessVersion, "accessVersion"), scopes: state.scopes };
  }

  async setAccessState(state: AccessState): Promise<void> {
    await this.native.replicaSetAccessState(this.key, state);
  }

  async getCursors(): Promise<Record<string, number>> {
    const cursors = await this.native.replicaGetCursors(this.key);
    return Object.fromEntries(cursors.map((c) => [c.scopeKey, num(c.seq, "seq")]));
  }

  async applyBatch(batch: LocalBatch): Promise<void> {
    await this.native.replicaApplyBatch(this.key, toBatchDto(batch));
  }

  async purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    await this.native.replicaPurgeScope(this.key, scopeKey, rejectedAt);
  }

  getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null> {
    return this.native.replicaGetChildHead(this.key, rootId, child);
  }

  async getRow(table: string, id: string): Promise<LocalRow | null> {
    const row = await this.native.replicaGetRow(this.key, table, id);
    return row === null ? null : toRow(row);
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

  async enqueue(item: OutboxItem, optimistic?: LocalRow): Promise<void> {
    await this.native.replicaEnqueue(
      this.key,
      toItemDto(item),
      optimistic === undefined ? null : toRowDto(optimistic),
    );
  }

  async listOutbox(): Promise<OutboxItem[]> {
    return (await this.native.replicaListOutbox(this.key)).map(toItem);
  }

  async removeOutbox(operationId: string): Promise<void> {
    await this.native.replicaRemoveOutbox(this.key, operationId);
  }

  async bumpAttempts(operationId: string): Promise<number> {
    return num(await this.native.replicaBumpAttempts(this.key, operationId), "attempts");
  }

  async reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void> {
    await this.native.replicaReject(this.key, toItemDto(item), code, message, rejectedAt);
  }

  async listRejected(): Promise<RejectedItem[]> {
    return (await this.native.replicaListRejected(this.key)).map(toRejected);
  }

  async dismissRejected(operationId: string): Promise<void> {
    await this.native.replicaDismissRejected(this.key, operationId);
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
  }

  async listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]> {
    return this.native.replicaListPendingHydration(this.key);
  }
}
