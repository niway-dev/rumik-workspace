import { newLogicalId } from "@rumik/domain/scope";
import {
  TransportError,
  type AccessState,
  type ILocalStore,
  type ISyncTransport,
  type LocalRow,
  type SyncPullResult,
} from "@rumik/domain/repositories";
import { applyOp } from "./apply";
import {
  CHILD_TABLES,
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

/** Most passes one `syncOnce` makes before it hands over to the next trigger. */
const MAX_ROUNDS = 5;
/** Most bodies one pass prefetches. */
const PREFETCH_BODIES_PER_PASS = 20;
/** `INTERNAL` push failures after which an item is rejected, so one poison item cannot block the outbox. */
const MAX_INTERNAL_ATTEMPTS = 3;
/** Immediate retries after `ACCESS_LOST` in one drain; past it the engine reports the error. */
const MAX_ACCESS_RETRIES = 2;

type RoundEndReason =
  | { kind: "offline" }
  | { kind: "error"; code: string; stop?: boolean }
  | { kind: "accessLost" };

/** Thrown inside a round to end it; `syncOnce` turns it into the final status. */
class RoundEnd extends Error {
  constructor(readonly reason: RoundEndReason) {
    super(reason.kind);
  }
}

function toTransportError(error: unknown): TransportError {
  if (error instanceof TransportError) return error;
  return new TransportError("INTERNAL", error instanceof Error ? error.message : String(error));
}

/** How a failed pull, bootstrap, fetchRoot or push call ends the round. */
function endFor(error: unknown, during: "read" | "push"): RoundEnd {
  const { code } = toTransportError(error);
  switch (code) {
    case "OFFLINE":
      return new RoundEnd({ kind: "offline" });
    case "UNAUTHENTICATED":
      return new RoundEnd({ kind: "error", code, stop: true });
    case "ACCESS_LOST":
      return new RoundEnd({ kind: "accessLost" });
    case "MEMBER_REVOKED":
      return new RoundEnd({ kind: "error", code, stop: during === "push" });
    default:
      return new RoundEnd({ kind: "error", code });
  }
}

export function createSyncEngine(deps: {
  store: ILocalStore;
  transport: ISyncTransport;
  now: () => number;
  /** Desktop only: after each pull, fetch the bodies of issues that have one and are not stored. */
  prefetchBodies?: boolean;
}) {
  const { store, transport, now, prefetchBodies = false } = deps;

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
  let accessRetries = 0;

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

  async function refreshCounts(): Promise<void> {
    const [outbox, rejected] = await Promise.all([store.listOutbox(), store.listRejected()]);
    setStatus({ pending: outbox.length, rejected: rejected.length });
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
    for (const item of await store.listOutbox()) known.add(item.scopeKey);
    for (const scopeKey of known) {
      if (!reply.scopes.includes(scopeKey)) await store.purgeScope(scopeKey, now());
    }
    const next = { accessVersion: reply.accessVersion, scopes: reply.scopes };
    await store.setAccessState(next);
    return next;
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

  async function push(): Promise<void> {
    for (const item of await store.listOutbox()) {
      try {
        await transport.call(item.fn, item.args);
      } catch (error) {
        const err = toTransportError(error);
        if (err.code === "INTERNAL" || err.code === "ACCESS_LOST") {
          // An item that keeps failing the same way must not hold the outbox for good.
          const attempts = await store.bumpAttempts(item.operationId);
          if (attempts >= MAX_INTERNAL_ATTEMPTS) {
            await store.reject(
              { ...item, attempts },
              err.code === "INTERNAL" ? "INTERNAL" : "ACCESS_LOST",
              err.message,
              now(),
            );
          }
          await refreshCounts();
          throw endFor(err, "push");
        }
        if (["OFFLINE", "UNAUTHENTICATED", "MEMBER_REVOKED"].includes(err.code)) {
          await refreshCounts();
          throw endFor(err, "push");
        }
        await store.reject(item, err.code, err.message, now());
        await refreshCounts();
        continue;
      }
      await store.removeOutbox(item.operationId);
      await refreshCounts();
    }
  }

  async function applyPulled(
    result: Extract<SyncPullResult, { kind: "ok" }>,
    skipScopes: Set<string>,
  ): Promise<void> {
    let skipped = 0;
    for (const scope of result.scopes) {
      // A bootstrapped scope already holds the effect of these ops, and its cursor is `startSeq`.
      if (skipScopes.has(scope.scopeKey)) continue;
      for (const op of [...scope.ops].sort((a, b) => a.seq - b.seq)) {
        const table = ENTITY_TABLES[op.entityKind];
        const existing = table === undefined ? null : await store.getRow(table, op.entityId);
        const { batch, unknown } = applyOp(op, existing);
        await store.applyBatch(batch);
        if (unknown) skipped += 1;
      }
    }
    if (skipped > 0) setStatus({ skippedOps: status.skippedOps + skipped });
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
        await store.applyBatch({ upserts: [], deletes: [{ table, id: rootId }], hydrated });
      } else {
        const { row } = result;
        const rev = typeof row.rev === "number" ? row.rev : 0;
        const existing = await store.getRow(table, rootId);
        // A later operation may already have brought the row in at a newer rev.
        // An admin's `fetchRoot` can read a root in a scope this client does not hold.
        const scopeKey = typeof row.scopeKey === "string" ? row.scopeKey : "";
        const upserts =
          (existing !== null && existing.rev >= rev) || !warm.has(scopeKey)
            ? []
            : [
                {
                  table,
                  id: rootId,
                  scopeKey,
                  rev,
                  data: row,
                },
              ];
        await store.applyBatch({ upserts, deletes: [], hydrated });
      }
    }
  }

  /** Fetches one body and keeps it when its scope is held; `null` when the server has none. */
  async function fetchBody(rootId: string): Promise<{ rev: number; content: unknown } | null> {
    const value = await transport.query("bodies:getBody", { rootKind: "issue", rootId });
    if (value === null || typeof value !== "object") return null;
    const body = value as {
      rev: number;
      headRev: number;
      schemaVersion: number;
      content: unknown;
      scopeKey: string;
    };
    const warm = (await store.getAccessState())?.scopes ?? [];
    // A scope the client does not hold would never be purged: answer, but do not keep it.
    if (warm.includes(body.scopeKey)) {
      await store.applyBatch({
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
    return { rev: body.rev, content: body.content };
  }

  /** At most `PREFETCH_BODIES_PER_PASS` bodies of issues that have one and are not stored, newest first. */
  async function prefetch(): Promise<void> {
    const missing: { id: string; updatedAt: number }[] = [];
    for (const issue of await store.listRows("issues")) {
      if ((await store.getChildHead(issue.id, "body")) === null) continue;
      if ((await store.getRow("bodies", issue.id)) !== null) continue;
      const { updatedAt } = issue.data;
      missing.push({ id: issue.id, updatedAt: typeof updatedAt === "number" ? updatedAt : 0 });
    }
    missing.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
    for (const { id } of missing.slice(0, PREFETCH_BODIES_PER_PASS)) {
      try {
        await fetchBody(id);
      } catch (error) {
        throw endFor(error, "read");
      }
    }
  }

  async function pass(): Promise<{ repeat: boolean; hasMore: boolean }> {
    if (!transport.isOnline()) throw new RoundEnd({ kind: "offline" });
    const outboxAtStart = (await store.listOutbox()).length;

    // 1. Pull, reconciling the access set first when the server says it changed.
    let access = await store.getAccessState();
    let cursors = await store.getCursors();
    let result = await pull(access, cursors);
    if (result.kind === "reconcile") {
      access = await reconcile(access, cursors, result);
      cursors = await store.getCursors();
      result = await pull(access, cursors);
      if (result.kind === "reconcile") throw new RoundEnd({ kind: "error", code: "INTERNAL" });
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

    // 3. Push the outbox, 4. apply what was pulled, 5. hydrate unknown roots.
    await push();
    await applyPulled(result, bootstrapped);
    await hydrate();
    if (prefetchBodies) await prefetch();

    const outboxAtEnd = (await store.listOutbox()).length;
    const hasMore = result.scopes.some((scope) => scope.hasMore);
    return {
      hasMore,
      // A fresh bootstrap leaves ops between `startSeq` and now to a second pull.
      repeat: hasMore || outboxAtEnd < outboxAtStart || bootstrapped.size > 0,
    };
  }

  /** Seeds `lastSyncedAt` from the previous session. Never throws: a missing time is cosmetic. */
  async function load(): Promise<void> {
    try {
      const row = await store.getRow(SYNC_META_TABLE, LAST_SYNCED_ID);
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

  async function runRound(): Promise<void> {
    setStatus({ state: "syncing" });
    try {
      await load();
      // The queue may hold changes restored from a previous load: count them before the first pull.
      await refreshCounts();
      let last = { repeat: false, hasMore: false };
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        last = await pass();
        if (!last.repeat) break;
      }
      await refreshCounts();
      if (last.hasMore) {
        // The next trigger continues from the stored cursors. The status may not change, but the
        // rows applied by these passes did: readers re-read on every event.
        setStatus({ errorCode: undefined });
        notify();
        return;
      }
      const at = now();
      setStatus({ state: "idle", lastSyncedAt: at, errorCode: undefined });
      await saveLastSynced(at);
    } catch (error) {
      await endRound(error);
    }
  }

  async function endRound(error: unknown): Promise<void> {
    if (!(error instanceof RoundEnd)) {
      // A bug or a failing store: surface it without throwing out of a fire-and-forget round.
      setStatus({ state: "error", errorCode: "INTERNAL" });
      return;
    }
    const { reason } = error;
    if (reason.kind === "offline") {
      setStatus({ state: "offline", errorCode: undefined });
    } else if (reason.kind === "error") {
      setStatus({ state: "error", errorCode: reason.code });
      if (reason.stop) stop();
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
    do {
      dirty = false;
      await runRound();
    } while (dirty);
  }

  // ---- public API ---------------------------------------------------------------------------

  function syncOnce(): Promise<void> {
    if (current !== null) {
      // One more round follows the one in flight, however many requests arrive meanwhile.
      dirty = true;
      return current;
    }
    current = drain().finally(() => {
      current = null;
    });
    return current;
  }

  /** Resolves when no round is in flight: after `stop()`, the store is safe to clear. */
  function idle(): Promise<void> {
    return (current ?? Promise.resolve()).catch(() => undefined);
  }

  function start(): void {
    if (started) return;
    started = true;
    setStatus({ skippedOps: 0 });
    void load();
    unwatch = transport.watchHeads(() => {
      void syncOnce();
    });
  }

  function stop(): void {
    started = false;
    dirty = false;
    unwatch?.();
    unwatch = null;
  }

  async function write(input: {
    fn: string;
    args: Record<string, unknown>;
    scopeKey: string;
    optimistic?: LocalRow;
    /** A caller that retries one logical write passes the same id, so the server replays it. */
    operationId?: string;
  }): Promise<void> {
    const operationId = input.operationId ?? newLogicalId();
    await store.enqueue(
      {
        operationId,
        fn: input.fn,
        args: { ...input.args, operationId },
        scopeKey: input.scopeKey,
        createdAt: now(),
        attempts: 0,
      },
      input.optimistic,
    );
    await refreshCounts();
    notify();
    if (started) void syncOnce();
  }

  /**
   * The body of an issue: the stored one while its head has not moved, else a fetch. Offline it
   * answers from the stored row, stale or not, or `null` when there is none.
   */
  async function openBody(
    rootId: string,
    options: { force?: boolean } = {},
  ): Promise<{ rev: number; content: unknown } | null> {
    const local = await store.getRow("bodies", rootId);
    const head = (await store.getChildHead(rootId, "body")) ?? 0;
    const localHead = typeof local?.data.headRev === "number" ? local.data.headRev : 0;
    const cached = local === null ? null : { rev: local.rev, content: local.data.content };
    // `force` asks the server whatever the stored head says, and never answers from the cache: a
    // caller that must not see a stale body (a conflict reload) gets an error instead.
    if (options.force !== true && cached !== null && localHead >= head) return cached;
    try {
      return await fetchBody(rootId);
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

  async function dismissRejected(operationId: string): Promise<void> {
    await store.dismissRejected(operationId);
    await refreshCounts();
    notify();
  }

  return {
    syncOnce,
    load,
    idle,
    start,
    stop,
    write,
    openBody,
    dismissRejected,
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
