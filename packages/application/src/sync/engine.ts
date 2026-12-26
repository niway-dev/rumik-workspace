import { newLogicalId } from "@rumik/domain/scope";
import {
  TransportError,
  type AccessState,
  type ILocalStore,
  type ISyncTransport,
  type LocalBatch,
  type LocalRow,
  type OfflineDocDraft,
  type OfflineNoteDraft,
  type OutboxItem,
  type RowKey,
  type SyncPullResult,
} from "@rumik/domain/repositories";
import { applyPage, pageRowKeys, rowMapKey, type PageScope } from "./apply";
import { deriveTargets, type OutboxFn, type RootTarget } from "./outbox-targets";
import {
  createColdRuntime,
  type BodyValue,
  type ColdBodySource,
  type ColdRuntime,
  type FetchedBody,
  type OpenBodySessionHandlers,
} from "./cold-body-runtime";
import {
  CHILD_TABLES,
  DOC_MOVE_PENDING_ID,
  ENTITY_TABLES,
  LAST_SYNCED_ID,
  LEGACY_SYNCED_TABLES,
  SYNC_META_TABLE,
  SYNC_SCHEMA_TABLE,
  syncedTables,
} from "./entity-tables";

export type SyncStatus = {
  state: "idle" | "syncing" | "offline" | "error";
  /** Outbox length. */
  pending: number;
  /** Rejected list length. */
  rejected: number;
  /** Operations of an unknown entity kind skipped since `start()`. */
  skippedOps: number;
  lastSyncedAt: number | null;
  /** The TransportError code of the last error; cleared at the end of a round with no error. */
  errorCode?: string;
};

/** Most passes one round makes; a round that left work behind and moved a cursor is followed by another. */
const MAX_ROUNDS = 5;
/** Most bodies one pass prefetches. */
const PREFETCH_BODIES_PER_PASS = 20;
/**
 * `INTERNAL` push failures after which an item is rejected, so one poison item cannot block the
 * outbox. Attempts count only when spaced by the backoff (`countsAttempt`), so six of them span at
 * least 31 s however many rounds a burst of writes or head changes starts.
 */
const MAX_INTERNAL_ATTEMPTS = 6;
/**
 * Times a checked write is read and tried again after another write changed a row in between,
 * before the engine gives up on the batch. The read-to-write gap is a few milliseconds, so a
 * second refusal already means a busy writer.
 */
const MAX_CHECKED_ATTEMPTS = 5;
/** `ACCESS_LOST` push failures after which an item is rejected. */
const MAX_ACCESS_LOST_ATTEMPTS = 3;
/** Immediate retries after `ACCESS_LOST` in one drain; past it the engine reports the error. */
const MAX_ACCESS_RETRIES = 2;

/** First wait before retrying a recoverable failure; it doubles on each consecutive failure. */
const RETRY_BASE_MS = 1_000;
const RETRY_FACTOR = 2;
const RETRY_MAX_MS = 30_000;
/** The longest wait a server's own `retryAfterMs` may ask for. */
const RETRY_AFTER_CAP_MS = 60_000;

/**
 * Codes that say the request was fine and the server cannot take it right now. The work stays
 * (the outbox is never rejected for them, and no attempt is counted) and a round retries by itself.
 */
const RECOVERABLE_CODES: ReadonlySet<string> = new Set([
  "RATE_LIMITED",
  "MIGRATING",
  "SERVICE_UNAVAILABLE",
]);

/**
 * The wait before retry number `attempt` (0 is the first): exponential backoff, raised to the
 * server's own `retryAfterMs` when that is longer, so a zero or tiny hint never spins a tight loop.
 */
function retryDelay(attempt: number, retryAfterMs: number | undefined): number {
  const backoff = Math.min(RETRY_BASE_MS * RETRY_FACTOR ** attempt, RETRY_MAX_MS);
  if (retryAfterMs !== undefined) {
    return Math.min(Math.max(backoff, retryAfterMs), RETRY_AFTER_CAP_MS);
  }
  return backoff;
}

type RoundEndReason =
  | { kind: "offline" }
  | { kind: "error"; code: string; stop?: boolean; retry?: { retryAfterMs: number | undefined } }
  | { kind: "accessLost" };

/** Thrown inside a round to end it; `syncOnce` turns it into the final status. */
class RoundEnd extends Error {
  constructor(readonly reason: RoundEndReason) {
    super(reason.kind);
  }
}

/** A round that `detach()` cut off: it ends where it stands and reports nothing. */
class RoundAbandoned extends Error {}

function toTransportError(error: unknown): TransportError {
  // Not a failure of the request: it must not become a status or count an attempt.
  if (error instanceof RoundAbandoned) throw error;
  if (error instanceof TransportError) return error;
  return new TransportError("INTERNAL", error instanceof Error ? error.message : String(error));
}

/** How a failed pull, bootstrap, fetchRoot or push call ends the round. */
function endFor(error: unknown, during: "read" | "push"): RoundEnd {
  const { code, retryAfterMs } = toTransportError(error);
  if (RECOVERABLE_CODES.has(code))
    return new RoundEnd({ kind: "error", code, retry: { retryAfterMs } });
  switch (code) {
    case "OFFLINE":
      return new RoundEnd({ kind: "offline" });
    case "UNAUTHENTICATED":
      return new RoundEnd({ kind: "error", code, stop: true });
    case "ACCESS_LOST":
      return new RoundEnd({ kind: "accessLost" });
    case "MEMBER_REVOKED":
      return new RoundEnd({ kind: "error", code, stop: during === "push" });
    case "INTERNAL":
      // The transport turns any failure that is not a server code into `INTERNAL`, a transient one included.
      return new RoundEnd({ kind: "error", code, retry: { retryAfterMs } });
    default:
      return new RoundEnd({ kind: "error", code });
  }
}

export type SyncEngineDeps = {
  store: ILocalStore;
  /**
   * The same replica, for what a sync round reads and writes; `store` when absent. A host whose
   * `store` sends calls again to another replica gives one that stops at `detach()`.
   */
  roundStore?: ILocalStore;
  transport: ISyncTransport;
  now: () => number;
  /** Desktop only: after each pull, fetch the bodies of issues that have one and are not stored. */
  prefetchBodies?: boolean;
  /**
   * Called with every offline doc draft of a scope the member lost, just before the purge. A
   * draft is removed only after this resolves; without it, or when it rejects, the draft stays so
   * the member can still export or discard it. `purgeScope` itself never deletes a draft.
   */
  exportDraft?: (draft: OfflineDocDraft) => Promise<void>;
  /**
   * The same guard for offline note drafts (Quick Notes): a note draft of a lost scope is handed
   * to this exporter (a Markdown or JSON file) before the purge, and removed only after it resolves.
   */
  exportNoteDraft?: (draft: OfflineNoteDraft) => Promise<void>;
};

export function createSyncEngine(deps: SyncEngineDeps) {
  return buildSyncEngine(deps, createColdRuntime());
}

/**
 * The engine over a given runtime for its timed work. `createSyncEngine` is the public way in; this
 * one is internal (not exported from `index.ts`) so tests can drive the timers with a test clock.
 */
export function buildSyncEngine(deps: SyncEngineDeps, cold: ColdRuntime) {
  const { now, prefetchBodies = false, exportDraft, exportNoteDraft } = deps;
  /** Which rounds are alive: `detach()` moves it, and every round that began before is over. */
  let epoch = 0;

  /** `work`, unless `detach()` ran meanwhile: then the round that waits for it must not go on. */
  async function live<T>(work: Promise<T>): Promise<T> {
    const mine = epoch;
    try {
      const value = await work;
      if (mine === epoch) return value;
    } catch (error) {
      if (mine === epoch) throw error;
    }
    throw new RoundAbandoned();
  }

  /** `target` with every asynchronous method passed through {@link live}. */
  function bound<T extends object>(target: T): T {
    return new Proxy(target, {
      get(_, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]): unknown => {
          const result: unknown = value.apply(target, args);
          return result instanceof Promise ? live(result) : result;
        };
      },
    });
  }

  // A sync round uses `store` and `transport`, so `detach()` ends it wherever it waits. What a
  // screen asks for (a write, a body, the drafts) uses `replica` and `server` and is not cut off.
  const { store: replica, transport: server } = deps;
  const store = bound(deps.roundStore ?? replica);
  const transport = bound(server);

  let status: SyncStatus = {
    state: "idle",
    pending: 0,
    rejected: 0,
    skippedOps: 0,
    lastSyncedAt: null,
  };
  const listeners = new Set<() => void>();
  let unwatch: (() => void) | null = null;
  let started = false;
  let current: Promise<void> | null = null;
  let dirty = false;
  /** Counts `stop()` calls: a round that was interrupted by one must not be followed by a catch-up round. */
  let stops = 0;
  /** Counts `start()` calls: a round sent before one cannot say that the engine it started must stop. */
  let starts = 0;
  let accessRetries = 0;
  /** Consecutive rounds that ended in a recoverable failure; sets how long the next retry waits. */
  let retryAttempt = 0;
  let cancelRetry: (() => void) | null = null;
  /** The last `INTERNAL` push failure that counted an attempt. Only the head of the outbox can fail this way. */
  let lastCounted: { operationId: string; at: number } | null = null;

  /** False when the item's previous counted `INTERNAL` failure is more recent than its backoff step. */
  function countsAttempt(item: OutboxItem): boolean {
    if (lastCounted === null || lastCounted.operationId !== item.operationId) return true;
    const elapsed = now() - lastCounted.at;
    // A clock set back must not keep a poison item at the head of the outbox.
    return elapsed < 0 || elapsed >= retryDelay(item.attempts - 1, undefined);
  }

  function clearRetryTimer(): void {
    cancelRetry?.();
    cancelRetry = null;
  }

  /** Retries after a recoverable failure, with a bounded exponential backoff. Only while started. */
  function scheduleRetry(retryAfterMs: number | undefined): void {
    clearRetryTimer();
    if (!started) return;
    const delay = retryDelay(retryAttempt, retryAfterMs);
    retryAttempt += 1;
    cancelRetry = cold.schedule(delay, () => {
      cancelRetry = null;
      if (started) void syncOnce();
    });
  }

  function setStatus(patch: Partial<SyncStatus>): void {
    const next: SyncStatus = { ...status, ...patch };
    if (next.errorCode === undefined) delete next.errorCode;
    const changed = (Object.keys(next) as (keyof SyncStatus)[]).some(
      (key) => next[key] !== status[key],
    );
    if (!changed && Object.keys(status).length === Object.keys(next).length) return;
    status = next;
    notify();
  }

  function notify(): void {
    for (const listener of listeners) listener();
  }

  async function refreshCounts(source: ILocalStore = store): Promise<void> {
    const { outbox, rejected } = await source.countQueues();
    setStatus({ pending: outbox, rejected });
  }

  // ---- one pass -----------------------------------------------------------------------------

  async function pull(access: AccessState | null, cursors: Record<string, number>) {
    try {
      return await transport.pull({
        clientAccessVersion: access?.accessVersion ?? 0,
        cursors,
      });
    } catch (error) {
      throw endFor(error, "read");
    }
  }

  /** Purges every local scope the server no longer lists, then stores the new access state. */
  async function reconcile(
    access: AccessState | null,
    cursors: Record<string, number>,
    reply: Extract<SyncPullResult, { kind: "reconcile" }>,
  ): Promise<AccessState> {
    const known = new Set<string>(access?.scopes ?? []);
    for (const scopeKey of Object.keys(cursors)) known.add(scopeKey);
    // Rows without a cursor come from an interrupted bootstrap.
    for (const table of [...Object.values(ENTITY_TABLES), ...CHILD_TABLES, SYNC_SCHEMA_TABLE]) {
      for (const row of await store.listRows(table)) known.add(row.scopeKey);
    }
    const queued = await store.listOutbox();
    for (const item of queued) known.add(item.scopeKey);
    const lost = [...known].filter((scopeKey) => !reply.scopes.includes(scopeKey));
    // A queued move names its destination as its scope, so the purge rejects it without a push and
    // deletes the view, which the server still holds in the scope it came from. The hydration is
    // written first: once the purge has run, nothing names the view again.
    const moved = queued.flatMap((item) =>
      item.fn === "views:moveView" &&
      lost.includes(item.scopeKey) &&
      typeof item.args.viewId === "string"
        ? [item.args.viewId]
        : [],
    );
    // Any scope still held will do: the hydration only needs one that outlives it, and `hydrate`
    // writes the row where the server says it is, or nowhere when that scope is gone too.
    const anchor = reply.scopes.includes("ws") ? "ws" : reply.scopes[0];
    if (moved.length > 0 && anchor !== undefined) {
      await store.applyBatch({
        upserts: [],
        deletes: [],
        hydrate: moved.map((rootId) => ({ rootKind: "view", rootId, scopeKey: anchor })),
      });
    }
    for (const scopeKey of lost) {
      await exportDraftsOf(scopeKey);
      await store.purgeScope(scopeKey, now());
    }
    const next = { accessVersion: reply.accessVersion, scopes: reply.scopes };
    await store.setAccessState(next);
    return next;
  }

  /** Export-before-purge guard: a draft leaves the replica only once it was handed over. */
  async function exportDraftsOf(scopeKey: string): Promise<void> {
    if (exportDraft !== undefined) {
      for (const draft of await store.listOfflineDrafts({ scopeKey })) {
        try {
          await live(exportDraft(draft));
          await store.deleteOfflineDraft(draft.docId);
        } catch (error) {
          if (error instanceof RoundAbandoned) throw error;
          // Kept: the member can still export or discard it from the warning.
        }
      }
    }
    if (exportNoteDraft !== undefined) {
      for (const draft of await store.listOfflineNoteDrafts({ scopeKey })) {
        try {
          await live(exportNoteDraft(draft));
          await store.deleteOfflineNoteDraft(draft.noteId);
        } catch (error) {
          if (error instanceof RoundAbandoned) throw error;
          // Kept, like a doc draft: its text exists nowhere else.
        }
      }
    }
  }

  /**
   * Doc drafts with no doc to open them from: their text exists nowhere else. The member lost the
   * scope, or the doc itself is gone (purged) or was archived or deleted by someone else.
   */
  async function listOrphanedDrafts(): Promise<OfflineDocDraft[]> {
    // Before the first sync wrote the access state nothing is known, so nothing is orphaned yet.
    const access = await replica.getAccessState();
    if (access === null) return [];
    const held = new Set(access.scopes);
    const cursors = await replica.getCursors();
    // Read before the rows: a doc that is absent now may arrive in its new scope with the next page.
    const movePending = (await replica.getRow(SYNC_META_TABLE, DOC_MOVE_PENDING_ID)) !== null;
    const orphans: OfflineDocDraft[] = [];
    for (const draft of await replica.listOfflineDrafts()) {
      if (!held.has(draft.scopeKey)) {
        orphans.push(draft);
        continue;
      }
      // Until its first snapshot lands, a scope's missing doc proves nothing.
      if (cursors[draft.scopeKey] === undefined) continue;
      const doc = await replica.getRow("docs", draft.docId);
      const orphaned = doc === null ? !movePending : doc.data.archivedAt !== undefined;
      if (orphaned) orphans.push(draft);
    }
    return orphans;
  }

  /**
   * Note drafts with no note to open them from, for the same warning as the doc ones: the member
   * lost the scope, or the note itself is gone (the server refused its `createNote`).
   */
  async function listOrphanedNoteDrafts(): Promise<OfflineNoteDraft[]> {
    const access = await replica.getAccessState();
    if (access === null) return [];
    const held = new Set(access.scopes);
    const cursors = await replica.getCursors();
    const orphans: OfflineNoteDraft[] = [];
    for (const draft of await replica.listOfflineNoteDrafts()) {
      const lost = !held.has(draft.scopeKey);
      // Until its first snapshot lands, a scope's missing note proves nothing.
      const loaded = cursors[draft.scopeKey] !== undefined;
      if (lost || (loaded && (await replica.getRow("notes", draft.noteId)) === null)) {
        orphans.push(draft);
      }
    }
    return orphans;
  }

  /** The synced table set a scope is known to hold: written when a snapshot completes, or adopted or shrunk by `reconcileSchema`. */
  function schemaRecord(scopeKey: string, tables: string[]): LocalRow {
    return { table: SYNC_SCHEMA_TABLE, id: scopeKey, scopeKey, rev: 0, data: { tables } };
  }

  /**
   * Snapshots a scope. With `only`, it is a backfill of a scope that already has a cursor: just the
   * rows of those (new) tables are kept and the cursor stays, so the operations after it replay
   * over the snapshot and nothing already applied is touched. Without it, the scope is new: the
   * rows of every table this build syncs are kept (a server ahead of the build may send more, and
   * the record would claim they are not held) and the cursor becomes the snapshot's `startSeq`.
   * The replay is safe by the `rev` rule, which holds for root tables: a table added to the synced
   * set must be one (see the decision in `docs/features/scoped-sync.md`).
   */
  async function bootstrap(scopeKey: string, only?: ReadonlySet<string>): Promise<void> {
    const keep: ReadonlySet<string> = only ?? new Set(syncedTables());
    let startSeq: number | undefined;
    let page: { tableIndex: number; cursor: string | null } | undefined;
    for (;;) {
      let result;
      try {
        result = await transport.bootstrap(page === undefined ? { scopeKey } : { scopeKey, page });
      } catch (error) {
        throw endFor(error, "read");
      }
      startSeq ??= result.startSeq;
      const upserts: LocalRow[] = result.rows
        .filter(({ table }) => keep.has(table))
        .map(({ table, row }) => ({
          table,
          id: String(row.id),
          scopeKey: typeof row.scopeKey === "string" ? row.scopeKey : scopeKey,
          // Child entities (changesetOps) carry no rev.
          rev: typeof row.rev === "number" ? row.rev : 0,
          data: row,
        }));
      const last = result.next === null;
      // The record goes in the last batch: an interrupted snapshot is redone from page one.
      if (last) upserts.push(schemaRecord(scopeKey, syncedTables()));
      // A backfill page with nothing to keep is not worth a transaction.
      if (upserts.length > 0) {
        await store.applyBatch({
          upserts,
          deletes: [],
          ...(last && only === undefined ? { cursor: { scopeKey, seq: startSeq } } : {}),
        });
      }
      if (last) return;
      page = result.next ?? undefined;
    }
  }

  /**
   * Scopes whose client holds a cursor but whose recorded table set differs from this build's,
   * with the tables the build added. An older client skipped operations of kinds it did not know
   * and moved its cursor past them, so those tables can only be recovered with a snapshot. A set
   * that shrank (a downgrade) needs no snapshot, but the rows of the dropped tables are deleted
   * and the record is rewritten: this build would skip their operations, so the rows would go
   * stale and an upgrade's backfill (which only upserts) could not remove them. A scope with no
   * record, or an unreadable one, holds the set of the builds before the guard.
   */
  async function reconcileSchema(
    scopeKeys: string[],
    cursors: Record<string, number>,
  ): Promise<{ scopeKey: string; added: Set<string> }[]> {
    const current = syncedTables();
    const records = new Map<string, unknown>();
    for (const row of await store.listRows(SYNC_SCHEMA_TABLE)) records.set(row.id, row.data.tables);
    const stale: { scopeKey: string; added: Set<string> }[] = [];
    for (const scopeKey of scopeKeys) {
      if (cursors[scopeKey] === undefined) continue;
      const stored = records.get(scopeKey);
      const readable = Array.isArray(stored) && stored.every((t) => typeof t === "string");
      const held: readonly string[] = readable ? stored : LEGACY_SYNCED_TABLES;
      const added = new Set(current.filter((table) => !held.includes(table)));
      if (added.size > 0) {
        stale.push({ scopeKey, added });
        continue;
      }
      const dropped = held.filter((table) => !current.includes(table));
      if (readable && dropped.length === 0) continue;
      const deletes: { table: string; id: string }[] = [];
      for (const table of dropped) {
        for (const row of await store.listRows(table, { scopeKey })) {
          deletes.push({ table, id: row.id });
        }
      }
      await store.applyBatch({ upserts: [schemaRecord(scopeKey, current)], deletes });
    }
    return stale;
  }

  /**
   * Counts a failed read of an item's root like a failed push (`countsAttempt`, same cap), so a
   * root that can never be read does not hold the outbox. True once the item is at the cap.
   */
  async function internalCapReached(item: OutboxItem): Promise<boolean> {
    if (item.attempts >= MAX_INTERNAL_ATTEMPTS) return true;
    if (!countsAttempt(item)) return false;
    lastCounted = { operationId: item.operationId, at: now() };
    return (await store.bumpAttempts(item.operationId)) >= MAX_INTERNAL_ATTEMPTS;
  }

  /**
   * Undoes the optimistic rows of a refused item. A refusal moves the item out of the outbox but
   * leaves its rows, and nothing else repairs them: the server row did not change, so no pulled
   * operation or hydration brings it back. The item stays queued until this resolves, so a crash or
   * a lost connection in between makes the next round refuse it again and redo the whole step.
   * Throws `RoundEnd` when the item must stay queued; resolves when it may be rejected, repaired or
   * not.
   */
  async function undoWrite(item: OutboxItem): Promise<void> {
    const targets = deriveTargets(item);
    const local = targets.filter((target) => target.kind === "deleteLocal");
    const fetched: { target: RootTarget; row: Record<string, unknown> | null }[] = [];
    for (const target of targets) {
      if (target.kind !== "root") continue;
      try {
        const result = await transport.fetchRoot({ rootKind: target.rootKind, rootId: target.id });
        fetched.push({ target, row: result.kind === "gone" ? null : result.row });
      } catch (error) {
        const err = toTransportError(error);
        if (err.code === "INTERNAL") {
          // At the cap the item is rejected without reading more (an unreadable root must not hold
          // the outbox); the roots already read are still written.
          if (await internalCapReached(item)) break;
        } else if (err.code === "ACCESS_LOST") {
          // The same cap as a push that loses access, already reached when that is the refusal.
          const capped =
            item.attempts >= MAX_ACCESS_LOST_ATTEMPTS ||
            (await store.bumpAttempts(item.operationId)) >= MAX_ACCESS_LOST_ATTEMPTS;
          if (capped) break;
        } else if (
          !["OFFLINE", "UNAUTHENTICATED", "MEMBER_REVOKED"].includes(err.code) &&
          !RECOVERABLE_CODES.has(err.code)
        ) {
          // A code that is about this read and not about the member or the server (`VALIDATION`):
          // this root is skipped and the item is rejected, so the queue never blocks.
          continue;
        }
        await refreshCounts();
        // The repair is part of the push: a revoked member stops the engine, as a push would.
        throw endFor(err, "push");
      }
    }
    if (fetched.length === 0 && local.length === 0) return;
    const warm = new Set((await store.getAccessState())?.scopes ?? []);
    const keys = new Map<string, RowKey>();
    for (const { table, id } of [...fetched.map(({ target }) => target), ...local]) {
      keys.set(rowMapKey(table, id), { table, id });
    }
    const applied = await writeChecked([...keys.values()], (rows) => {
      const upserts: LocalRow[] = [];
      const deletes: { table: string; id: string }[] = [];
      const childHeadDeletes: string[] = [];
      for (const { target, row } of fetched) {
        const { table, id } = target;
        const scopeKey = typeof row?.scopeKey === "string" ? row.scopeKey : "";
        if (row !== null && warm.has(scopeKey)) {
          const existing = rows.get(rowMapKey(table, id)) ?? null;
          const rev = typeof row.rev === "number" ? row.rev : 0;
          // Equal revs are overwritten: no caller bumps `rev` on an optimistic write, so the row
          // the server holds at the same `rev` is the refused-free one. A newer local row stays.
          if (existing === null || existing.rev <= rev) {
            upserts.push({ table, id, scopeKey, rev, data: row });
          }
          continue;
        }
        // Gone, or in a scope this client does not hold: the optimistic row is a ghost.
        deletes.push({ table, id });
        if (table === "issues" || table === "docs") {
          deletes.push({ table: "bodies", id });
          childHeadDeletes.push(id);
        }
      }
      for (const { table, id } of local) {
        // Without the mark it is the server's own row: the write landed and only its answer was lost.
        const existing = rows.get(rowMapKey(table, id));
        if (existing?.data.pendingOperationId === item.operationId) deletes.push({ table, id });
      }
      return { upserts, deletes, ...(childHeadDeletes.length > 0 ? { childHeadDeletes } : {}) };
    });
    if (!applied) throw busyWriter();
  }

  async function rejectAfterUndo(item: OutboxItem, code: string, message: string): Promise<void> {
    await undoWrite(item);
    await store.reject(item, code, message, now());
  }

  async function push(): Promise<void> {
    for (const item of await store.listOutbox()) {
      try {
        await transport.call(item.fn, item.args);
      } catch (error) {
        const err = toTransportError(error);
        if (err.code === "INTERNAL" || err.code === "ACCESS_LOST") {
          if (err.code === "INTERNAL") {
            if (!countsAttempt(item)) {
              await refreshCounts();
              throw endFor(err, "push");
            }
            lastCounted = { operationId: item.operationId, at: now() };
          }
          // An item that keeps failing the same way must not hold the outbox for good.
          const attempts = await store.bumpAttempts(item.operationId);
          const cap = err.code === "INTERNAL" ? MAX_INTERNAL_ATTEMPTS : MAX_ACCESS_LOST_ATTEMPTS;
          if (attempts >= cap) {
            await rejectAfterUndo(
              { ...item, attempts },
              err.code === "INTERNAL" ? "INTERNAL" : "ACCESS_LOST",
              err.message,
            );
          }
          await refreshCounts();
          throw endFor(err, "push");
        }
        // A recoverable failure is the server's, not the item's: keep it queued, count no attempt.
        if (
          ["OFFLINE", "UNAUTHENTICATED", "MEMBER_REVOKED"].includes(err.code) ||
          RECOVERABLE_CODES.has(err.code)
        ) {
          await refreshCounts();
          throw endFor(err, "push");
        }
        await rejectAfterUndo(item, err.code, err.message);
        await refreshCounts();
        continue;
      }
      await store.removeOutbox(item.operationId);
      await refreshCounts();
    }
  }

  /** Access is in doubt: the next pull reconciles, so nothing pulled alongside may be applied. */
  function accessInDoubt(reason: RoundEndReason): boolean {
    return reason.kind === "accessLost" || (reason.kind === "error" && reason.stop === true);
  }

  /**
   * Reads `keys`, lets `build` turn the rows into a batch, and writes it only while no other write
   * changed a row since the read (`applyBatchChecked`); on a refusal it reads again. A decision made
   * from a stale row (a pulled update merged over it, a hydration that finds none) would otherwise
   * overwrite an optimistic edit a caller enqueued in between. False when `MAX_CHECKED_ATTEMPTS`
   * reads were all refused.
   */
  async function writeChecked(
    keys: RowKey[],
    build: (rows: ReadonlyMap<string, LocalRow | null>) => LocalBatch,
  ): Promise<boolean> {
    for (let attempt = 0; attempt < MAX_CHECKED_ATTEMPTS; attempt += 1) {
      const { rows, token } = await store.getRows(keys);
      const byKey = new Map(
        keys.map((key, index) => [rowMapKey(key.table, key.id), rows[index] ?? null]),
      );
      if ((await store.applyBatchChecked(build(byKey), token)).committed) return true;
    }
    return false;
  }

  /** A write that a busy writer kept refusing: the round ends and the next one retries from the stored cursors. */
  function busyWriter(): RoundEnd {
    return new RoundEnd({ kind: "error", code: "INTERNAL", retry: { retryAfterMs: undefined } });
  }

  /**
   * A moved doc leaves one scope and enters another, and the two operations can arrive in different
   * pages. The mark is stored, so a reload or another tab between them knows it too, and stays until
   * a pass ends with nothing left to pull.
   */
  async function markDocMovePending(result: Extract<SyncPullResult, { kind: "ok" }>) {
    const docLeaves = result.scopes.some((scope) =>
      scope.ops.some((op) => op.kind === "exit" && op.rootKind === "doc"),
    );
    if (!docLeaves) return;
    await store.applyBatch({
      upserts: [
        { table: SYNC_META_TABLE, id: DOC_MOVE_PENDING_ID, scopeKey: "ws", rev: 0, data: {} },
      ],
      deletes: [],
    });
  }

  async function clearDocMovePending(): Promise<void> {
    if ((await store.getRow(SYNC_META_TABLE, DOC_MOVE_PENDING_ID)) === null) return;
    await store.applyBatch({
      upserts: [],
      deletes: [{ table: SYNC_META_TABLE, id: DOC_MOVE_PENDING_ID }],
    });
  }

  async function applyPulled(
    result: Extract<SyncPullResult, { kind: "ok" }>,
    skipScopes: Set<string>,
  ): Promise<void> {
    await markDocMovePending(result);
    if (!result.scopes.some((scope) => !skipScopes.has(scope.scopeKey) && scope.ops.length > 0)) {
      return;
    }
    if (await applyScopes(result.scopes, skipScopes)) return;
    // Each operation as its own checked write, so a writer that keeps refusing the big batch still
    // lets the feed move.
    for (const { scopeKey, ops } of result.scopes) {
      if (skipScopes.has(scopeKey)) continue;
      for (const feedOp of [...ops].sort((a, b) => a.seq - b.seq)) {
        if (!(await applyScopes([{ scopeKey, ops: [feedOp] }], skipScopes))) throw busyWriter();
      }
    }
  }

  /** One read and one transaction for `scopes`: rows, cursors and hydration land together, or false. */
  async function applyScopes(
    scopes: readonly PageScope[],
    skipScopes: ReadonlySet<string>,
  ): Promise<boolean> {
    let skipped = 0;
    const applied = await writeChecked(pageRowKeys(scopes, skipScopes), (rows) => {
      const page = applyPage(scopes, skipScopes, rows);
      skipped = page.unknown;
      return page.batch;
    });
    if (applied && skipped > 0) setStatus({ skippedOps: status.skippedOps + skipped });
    return applied;
  }

  async function hydrate(): Promise<void> {
    const warm = new Set((await store.getAccessState())?.scopes ?? []);
    for (const { rootKind, rootId } of await store.listPendingHydration()) {
      let result;
      try {
        result = await transport.fetchRoot({ rootKind, rootId });
      } catch (error) {
        throw endFor(error, "read");
      }
      const table = ENTITY_TABLES[rootKind];
      const hydrated = [{ rootKind, rootId }];
      if (table === undefined) {
        await store.applyBatch({ upserts: [], deletes: [], hydrated });
      } else if (result.kind === "gone") {
        const deletes = [{ table, id: rootId }];
        // A purged issue or doc leaves no body behind on this device either.
        const hasBody = table === "issues" || table === "docs";
        if (hasBody) deletes.push({ table: "bodies", id: rootId });
        await store.applyBatch({
          upserts: [],
          deletes,
          hydrated,
          ...(hasBody ? { childHeadDeletes: [rootId] } : {}),
        });
      } else {
        const { row } = result;
        const rev = typeof row.rev === "number" ? row.rev : 0;
        // An admin's `fetchRoot` can read a root in a scope this client does not hold.
        const scopeKey = typeof row.scopeKey === "string" ? row.scopeKey : "";
        const applied = await writeChecked([{ table, id: rootId }], (rows) => {
          const existing = rows.get(rowMapKey(table, rootId)) ?? null;
          // A later operation may already have brought the row in at a newer rev.
          const upserts =
            (existing !== null && existing.rev >= rev) || !warm.has(scopeKey)
              ? []
              : [{ table, id: rootId, scopeKey, rev, data: row }];
          return { upserts, deletes: [], hydrated };
        });
        if (!applied) throw busyWriter();
      }
    }
  }

  /**
   * Fetches one body and keeps it when its scope is held. `isCurrent` is asked right before the
   * write: a request cannot be cancelled, so one that answers after `stop()` must not write.
   */
  async function fetchBody(
    rootId: string,
    isCurrent: () => boolean = () => true,
  ): Promise<FetchedBody> {
    const value = await server.query("bodies:getBody", { rootKind: "issue", rootId });
    if (value === null || typeof value !== "object")
      return { body: null, headRev: 0, stored: false };
    const body = value as {
      rev: number;
      headRev: number;
      schemaVersion: number;
      content: unknown;
      scopeKey: string;
    };
    const warm = (await replica.getAccessState())?.scopes ?? [];
    // A scope the client does not hold would never be purged: answer, but do not keep it.
    const keep = warm.includes(body.scopeKey) && isCurrent();
    if (keep) {
      await replica.applyBatch({
        upserts: [
          {
            table: "bodies",
            id: rootId,
            scopeKey: body.scopeKey,
            rev: body.rev,
            data: {
              rootId,
              rev: body.rev,
              headRev: body.headRev,
              schemaVersion: body.schemaVersion,
              content: body.content,
            },
          },
        ],
        deletes: [],
      });
    }
    return { body: { rev: body.rev, content: body.content }, headRev: body.headRev, stored: keep };
  }

  /** At most `PREFETCH_BODIES_PER_PASS` bodies of issues that have one and are not stored, newest first. */
  async function prefetch(): Promise<void> {
    for (const id of await store.listBodiesToPrefetch(PREFETCH_BODIES_PER_PASS)) {
      try {
        const mine = epoch;
        await live(fetchBody(id, () => mine === epoch));
      } catch (error) {
        throw endFor(error, "read");
      }
    }
  }

  async function pass(): Promise<{ repeat: boolean; hasMore: boolean }> {
    if (!transport.isOnline()) throw new RoundEnd({ kind: "offline" });
    const outboxAtStart = (await store.countQueues()).outbox;

    // 1. Pull, reconciling the access set first when the server says it changed.
    let access = await store.getAccessState();
    let cursors = await store.getCursors();
    let result = await pull(access, cursors);
    if (result.kind === "reconcile") {
      access = await reconcile(access, cursors, result);
      cursors = await store.getCursors();
      result = await pull(access, cursors);
      if (result.kind === "reconcile") {
        throw new RoundEnd({ kind: "error", code: "INTERNAL", retry: { retryAfterMs: undefined } });
      }
    }

    // 2. Bootstrap every scope that has no cursor yet, then backfill the ones a new build outgrew.
    const bootstrapped = new Set<string>();
    cursors = await store.getCursors();
    for (const scopeKey of access?.scopes ?? []) {
      if (cursors[scopeKey] !== undefined) continue;
      await bootstrap(scopeKey);
      bootstrapped.add(scopeKey);
    }
    // A build that synced more tables than the scope's last bootstrap backfills them once. Its
    // pulled operations still apply: the cursor did not move.
    for (const { scopeKey, added } of await reconcileSchema(access?.scopes ?? [], cursors)) {
      await bootstrap(scopeKey, added);
    }

    // 3. Push the outbox, 4. apply what was pulled, 5. hydrate unknown roots. A push that ends the
    // round for a reason of the server's (not of the member's access) still applies what was pulled,
    // so a queued write that keeps failing does not freeze the teammates' changes.
    try {
      await push();
    } catch (error) {
      if (error instanceof RoundEnd && !accessInDoubt(error.reason)) {
        await applyPulled(result, bootstrapped);
      }
      throw error;
    }
    await applyPulled(result, bootstrapped);
    await hydrate();
    if (prefetchBodies) await prefetch();

    const outboxAtEnd = (await store.countQueues()).outbox;
    const hasMore = result.scopes.some((scope) => scope.hasMore);
    if (!hasMore) await clearDocMovePending();
    return {
      hasMore,
      // A fresh bootstrap leaves ops between `startSeq` and now to a second pull.
      repeat: hasMore || outboxAtEnd < outboxAtStart || bootstrapped.size > 0,
    };
  }

  /** Seeds `lastSyncedAt` from the previous session. Never throws: a missing time is cosmetic. */
  async function load(): Promise<void> {
    try {
      const row = await replica.getRow(SYNC_META_TABLE, LAST_SYNCED_ID);
      const at = row?.data.at;
      if (typeof at === "number" && Number.isFinite(at) && status.lastSyncedAt === null) {
        setStatus({ lastSyncedAt: at });
      }
    } catch {
      // The replica is unreadable: the first round surfaces it.
    }
  }

  async function saveLastSynced(at: number): Promise<void> {
    try {
      await store.applyBatch({
        upserts: [
          { table: SYNC_META_TABLE, id: LAST_SYNCED_ID, scopeKey: "ws", rev: 0, data: { at } },
        ],
        deletes: [],
      });
    } catch {
      // Best effort: the in-memory status is already right.
    }
  }

  /** Whether a stored cursor is further along (or new) than it was in `before`. */
  async function cursorsAdvancedSince(before: Record<string, number>): Promise<boolean> {
    const after = await store.getCursors();
    return Object.entries(after).some(([scopeKey, seq]) => seq > (before[scopeKey] ?? -1));
  }

  /** Runs one round; resolves true when it left operations behind but moved a cursor, so another should follow. */
  async function runRound(): Promise<boolean> {
    // A round starting now (a retry, a head change, a manual sync) replaces any scheduled retry.
    clearRetryTimer();
    const startsBefore = starts;
    setStatus({ state: "syncing" });
    try {
      await live(load());
      // The queue may hold changes restored from a previous load: count them before the first pull.
      await refreshCounts();
      const cursorsBefore = await store.getCursors();
      let last = { repeat: false, hasMore: false };
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        last = await pass();
        if (!last.repeat) break;
      }
      await refreshCounts();
      if (last.hasMore) {
        // The rows applied by these passes changed although the status may not have: readers
        // re-read on every event. `drain` starts the next round from the stored cursors when this
        // one moved them; a server that keeps answering "more" with no progress ends here.
        retryAttempt = 0;
        setStatus({ errorCode: undefined });
        notify();
        return await cursorsAdvancedSince(cursorsBefore);
      }
      retryAttempt = 0;
      const at = now();
      setStatus({ state: "idle", lastSyncedAt: at, errorCode: undefined });
      await saveLastSynced(at);
    } catch (error) {
      if (error instanceof RoundAbandoned) throw error;
      await endRound(error, startsBefore);
    }
    return false;
  }

  async function endRound(error: unknown, startsBefore: number): Promise<void> {
    if (!(error instanceof RoundEnd)) {
      // A bug or a failing store: surface it without throwing out of a fire-and-forget round.
      setStatus({ state: "error", errorCode: "INTERNAL" });
      return;
    }
    const { reason } = error;
    if (reason.kind === "offline") {
      setStatus({ state: "offline", errorCode: undefined });
      // Coming back online after an offline stretch starts the backoff fresh.
      retryAttempt = 0;
    } else if (reason.kind === "error" && reason.stop && started && starts !== startsBefore) {
      // Sent before this start, with the identity the tab had then: ask again with today's.
      dirty = true;
    } else if (reason.kind === "error") {
      setStatus({ state: "error", errorCode: reason.code });
      if (reason.stop) stop();
      else if (reason.retry !== undefined) scheduleRetry(reason.retry.retryAfterMs);
    } else {
      // Forget the access version so the next pull reconciles, and run that pull now.
      const access = await store.getAccessState();
      await store.setAccessState({ accessVersion: 0, scopes: access?.scopes ?? [] });
      accessRetries += 1;
      if (accessRetries <= MAX_ACCESS_RETRIES) {
        dirty = true;
        setStatus({ errorCode: undefined });
      } else {
        setStatus({ state: "error", errorCode: "ACCESS_LOST" });
      }
    }
    await refreshCounts().catch(() => undefined);
  }

  async function drain(): Promise<void> {
    accessRetries = 0;
    const mine = epoch;
    let more: boolean;
    try {
      do {
        dirty = false;
        // `stop()` clears `dirty` while a round may still be running, so it is counted instead. It is
        // read per round: a `stop()` ends the catch-up it interrupts, not the one of a later `start()`.
        const stopsBefore = stops;
        more = (await runRound()) && stops === stopsBefore;
      } while (mine === epoch && (dirty || more));
    } catch (error) {
      if (!(error instanceof RoundAbandoned)) throw error;
    } finally {
      // Same tick as the last look at `dirty`; see "The drain releases the in-flight slot itself" in
      // docs/features/scoped-sync.md. After `detach()` the slot belongs to a later round.
      if (mine === epoch) current = null;
    }
  }

  // ---- public API ---------------------------------------------------------------------------

  function syncOnce(): Promise<void> {
    if (current !== null) {
      // One more round follows the one in flight, however many requests arrive meanwhile.
      dirty = true;
      return current;
    }
    current = drain();
    return current;
  }

  /** Resolves when no round is in flight: after `stop()`, the store is safe to clear. */
  function idle(): Promise<void> {
    return (current ?? Promise.resolve()).catch(() => undefined);
  }

  function start(): void {
    if (started) return;
    started = true;
    starts += 1;
    // Body subscribers still mounted when `stop()` ended their sessions pick up again.
    cold.resume();
    setStatus({ skippedOps: 0 });
    void load();
    unwatch = server.watchHeads(() => {
      void syncOnce();
    });
  }

  function stop(): void {
    started = false;
    dirty = false;
    stops += 1;
    unwatch?.();
    unwatch = null;
    retryAttempt = 0;
    // Interrupts every body fetch, freshness race, grace timer and retry timer at once; a request
    // that answers later is dropped before it writes or calls back.
    cancelRetry = null;
    cold.reset();
  }

  /**
   * This tab stops syncing the replica but keeps showing it: another tab runs the rounds from now
   * on. Beyond `stop()`, the round in flight is over (an answer that comes later writes nothing, so
   * it cannot put older rows over the other tab's, and a push that did land is replayed by its
   * `operationId`), and the open body sessions go on.
   */
  function detach(): void {
    stop();
    epoch += 1;
    current = null;
    cold.resume();
  }

  async function write(input: {
    fn: OutboxFn;
    args: Record<string, unknown>;
    scopeKey: string;
    /** The row the change shows right away. Stored with the item in one transaction. */
    optimistic?: LocalRow;
    /** The same for an item that changes several rows, used in place of `optimistic`. */
    optimisticRows?: readonly LocalRow[];
    /** A caller that retries one logical write passes the same id, so the server replays it. */
    operationId?: string;
  }): Promise<void> {
    const operationId = input.operationId ?? newLogicalId();
    await replica.enqueue(
      {
        operationId,
        fn: input.fn,
        args: { ...input.args, operationId },
        scopeKey: input.scopeKey,
        createdAt: now(),
        attempts: 0,
      },
      input.optimisticRows ?? input.optimistic,
    );
    await refreshCounts(replica);
    notify();
    if (started) void syncOnce();
  }

  /** The stored body of an issue and the server's head for it, from the replica alone. */
  async function readBody(rootId: string) {
    const local = await replica.getRow("bodies", rootId);
    const head = (await replica.getChildHead(rootId, "body")) ?? 0;
    const headRev = typeof local?.data.headRev === "number" ? local.data.headRev : 0;
    const stored =
      local === null ? null : { body: { rev: local.rev, content: local.data.content }, headRev };
    return { stored, head };
  }

  /**
   * The body of an issue: the stored one while its head has not moved, else a fetch. Offline it
   * answers from the stored row, stale or not, or `null` when there is none. A `stop()` while the
   * request is out keeps its answer from being written to the replica.
   */
  async function openBody(
    rootId: string,
    options: { force?: boolean } = {},
  ): Promise<BodyValue | null> {
    const { stored, head } = await readBody(rootId);
    const cached = stored?.body ?? null;
    const localHead = stored?.headRev ?? 0;
    // `force` asks the server whatever the stored head says, and never answers from the cache: a
    // caller that must not see a stale body (a conflict reload) gets an error instead.
    if (options.force !== true && cached !== null && localHead >= head) return cached;
    const generation = cold.generation();
    try {
      return (await fetchBody(rootId, () => cold.generation() === generation)).body;
    } catch (error) {
      const err = toTransportError(error);
      if (err.code === "OFFLINE" && options.force !== true) {
        // A known body that was never stored is not an empty one: say so, so no editor starts from
        // an empty document that a save would then write over the real one.
        if (cached === null && head > 0) throw err;
        return cached;
      }
      throw err;
    }
  }

  const bodySource: ColdBodySource = {
    read: readBody,
    fetch(rootId, signal) {
      const generation = cold.generation();
      return fetchBody(rootId, () => !signal.aborted && cold.generation() === generation);
    },
    isOnline: () => server.isOnline(),
  };

  /**
   * The body of an issue as a session, for a screen that paints from the stored copy and swaps in
   * the server's:
   *
   * - fresh stored body (its head has not moved): delivered at once, no request;
   * - stale stored body, offline: delivered at once, marked `stale`;
   * - stale stored body, online: the fetch gets 150 ms. If it answers in time the fresh body is
   *   delivered alone (no flash of the old one); if not, the stale body is delivered first and the
   *   fresh one follows when the fetch ends (the fetch is not cancelled by the wait);
   * - no stored body: fetched; offline with a known body (`head > 0`) it is an `OFFLINE` error,
   *   never an empty body.
   *
   * Subscribers of one issue share one session and one request; a close followed by a reopen within
   * 15 s reuses it. `stop()` ends every session: nothing is delivered or written after it.
   */
  function openBodySession(
    rootId: string,
    handlers: OpenBodySessionHandlers,
  ): { close: () => void } {
    return cold.openBodySession(bodySource, rootId, handlers);
  }

  async function dismissRejected(operationId: string): Promise<void> {
    await replica.dismissRejected(operationId);
    await refreshCounts(replica);
    notify();
  }

  return {
    syncOnce,
    load,
    idle,
    start,
    stop,
    detach,
    write,
    openBody,
    openBodySession,
    dismissRejected,
    listOrphanedDrafts,
    listOrphanedNoteDrafts,
    getStatus: (): SyncStatus => status,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type SyncEngine = ReturnType<typeof createSyncEngine>;
