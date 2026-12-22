# Sync rejections (S1) and batched atomic apply (S5 + S6)

- **Status:** proposed (2026-12-21). Audit: [`docs/plans/code-audit.md`](../plans/code-audit.md) (Module 1, PRs 1c and 1d).
- **Assumes landed first:** `fix/sync-engine-recovery` (S2 apply after push failure, S3 catch-up past 5 passes, S4 `INTERNAL` retries).
- **Risk:** medium — shared SQLite migrations (`replica-v7.sql`, `replica-v8.sql`), `ILocalStore` port, Rust commands, and web RPC `PROTOCOL_VERSION`.

## Summary (one minute)

Two correctness and performance gaps remain in the client sync engine after `fix/sync-engine-recovery`. First (**S1**), when the server rejects an outbox mutation, `push()` moves it to `rejected_outbox` without undoing its optimistic row (`packages/application/src/sync/engine.ts:381-401`); because the server row's `rev` did not change, neither `syncPull` nor `hydrate()` (`engine.ts:449-451`) ever repairs it, and refused creates leave ghost rows. Second (**S5 + S6**), `applyPulled()` runs one `getRow` and one `applyBatch` transaction per pulled op (`engine.ts:416-421`), taking 501 commits / 415–1,079 ms for 500 ops on desktop pragmas (`code-audit.md:98`), and any concurrent `engine.write` between read and write is overwritten on screen until pushed.

**Recommendation:** solve S1 and S5+S6 with two small, composable mechanisms rather than a client-side overlay database.
- **PR 1c (S1):** Add explicit `targets` JSON to `outbox`/`rejected_outbox` and `force` to `pending_hydration` (`replica-v7.sql`). Inside `store.reject`, atomically delete non-root child rows (`changesetOps`) and enqueue `force = 1` hydration for roots. `hydrate()` defers roots that still have another queued outbox item, then calls `fetchRoot` and replaces local rows even at equal `rev`, deleting on `gone` or a non-warm scope. Pre-v7 items fall back to a `fn`/`args` parser.
- **PR 1d (S5 + S6):** Add a monotonic `row_ver` column to `rows` (`replica-v8.sql`), `getRows(keys)`, and `applyBatchChecked(batch, expect)`. `applyPulled()` folds all ops of a pull reply in TypeScript (`applyPage`, keeping `apply.ts` as the single copy of the rules), commits rows and cursors in one transaction, and retries on `row_ver` mismatch — catching same-`rev` optimistic edits from both leader and follower tabs.

## Decisions

| # | Decision | Why | Reopen when | Lands in |
| --- | --- | --- | --- | --- |
| 1 | Store explicit `targets: OutboxTarget[]` on `outbox` and `rejected_outbox` (`replica-v7.sql`), auto-derived from `optimistic` in `engine.write`; fall back to `deriveTargets(item)` when `targets` is `null` (pre-v7 items). | `args` is sent verbatim to Convex (`engine.ts:374`), `memberPrefs:updateMemberPrefs` omits `memberId` from `args` (`member-prefs.ts:232-243`), `notifications:markAllRead` hits up to 100 rows (`inbox.ts:293-305`), and future mutations must not silently skip undo. | Never for explicit targets; drop `deriveTargets` once no pre-v7 replicas remain. | `docs/features/scoped-sync.md` |
| 2 | Undo rejected roots via persisted `pending_hydration.force = 1` + `fetchRoot` (deferring while another outbox item targets the same root), and delete rejected child rows (`changesetOps`) atomically inside `store.reject`. | Preserves "the server is the authority" (`docs/architecture.md:37-42`), avoids duplicating row state or client-side merge logic (`completedAt`, `gettingStarted`, `defaultViewsByTeam`), changes only 2 callers (`markAllRead`, `moveView`), and handles `changesetOp` (not a `rootKind`, `rootKinds.ts:15`). | Offline-after-reject delay or the "pulled op overwrites still-queued edit" gap causes real user reports; then layer `optimistic_bases` + patch overlay on top. | `docs/features/scoped-sync.md` |
| 3 | Keep `apply.ts` as the single copy of apply rules in TS; commit a pull reply in one SQLite transaction guarded by per-row `row_ver` CAS (`getRows` + `applyBatchChecked`, `replica-v8.sql`) instead of an engine mutex or store callback. | `row_ver` detects same-`rev` optimistic writes (`issue-rows.ts:111`), avoids JSON canonicalization bugs, works across Tauri IPC and Web Workers (callbacks cannot cross IPC), and guards against follower-tab RPC writes that bypass the leader's `SyncEngine` (`leader-endpoint.ts:138-141`). | Store moves entirely to one language or SQLite runs a shared apply engine. | `docs/features/scoped-sync.md` |
| 4 | Keep S1 and S5+S6 as two separate mechanisms (`v7` in 1c, `v8` in 1d) instead of a read-time overlay over a server-only `rows` table. | A read-time overlay would unify Q2+Q3 (disjoint tables), but breaks SQLite FTS5 search (`searchIssues`/`searchDocs`/`searchNotes`) on optimistic rows or forces merge rules into Rust (`store.rs:681,730`). Two steps keep each PR self-contained and match append-only migrations (`scoped-sync.md:136`). | Offline search stops indexing `rows` directly in SQLite FTS5. | `docs/features/scoped-sync.md` |
| 5 | Bump web RPC `PROTOCOL_VERSION` (`packages/infra-sync/src/web-sqlite/protocol.ts:5`) on each RPC-breaking deploy (`1 -> 2` in 1c, `2 -> 3` in 1d). | An old leader tab cannot handle `LocalRow[]` in `enqueue` or new RPC methods; existing `protocol-mismatch` handling (`web-sqlite-coordinator.ts:482-488`) cleanly degrades mismatched tabs to memory. | All tabs always run one bundle version. | `docs/features/scoped-sync.md` |

## Open questions

1. **Two schema steps (`v7` in 1c, `v8` in 1d) vs one combined `v7`?** *Recommended default:* two steps (`replica-v7.sql` in 1c, `replica-v8.sql` in 1d) so 1c ships no unused `row_ver` column and never edits a shipped step if 1c releases first. Merge into one `v7` only if both PRs ship in the same release.
2. **Pre-upgrade rows whose rejection was already dismissed:** they have no `rejected_outbox` record left. *Recommended default:* repair only items still present in `outbox` or `rejected_outbox` on upgrade (tracked by one `syncMeta/rejectedRepairedV1` row); leave already-dismissed pre-upgrade divergence to sign-out/re-sync or a future manual "Resync local data" button rather than forcing a full re-bootstrap for every user.
3. **`notifications:markAllRead` rejection (`<=100` ids):** *Recommended default:* let `hydrate()` issue `fetchRoot` per id (a `user:`-scope mutation rarely rejects outside auth/revocation); add a server `fetchRoots` batch query only if real usage shows it.

## Out of scope

- **Pulled op overwriting a still-queued optimistic edit on the same field ("related gap"):** temporary visual revert until the queued edit pushes (no data loss); fixing it requires server-base + field-patch overlay across all 18 update callers.
- **Caller-side read-before-write TOCTOU** (a tab reads `rev: 5`, another apply lands `rev: 6`, then the tab calls `enqueue` with a `rev: 5` optimistic row): pre-existing and self-heals when the queued edit pushes.
- **Offline note body drafts (`offline_note_drafts`):** if `notes:createNote` (`notes.ts:311-343`) is rejected, `fetchRoot -> gone` removes the ghost `notes` row while keeping `offline_note_drafts` so typed prose is never destroyed.
- **Server `fetchRoots` batch query** and **re-bootstrapping already-dismissed pre-upgrade rows**.
- **Work owned by `fix/sync-engine-recovery`** (S2, S3, S4) and **PR 1b** (S7, S8, S9).

## Layers

| PR | Goal | Acceptance criteria |
| --- | --- | --- |
| 1c | **S1 — Undo rejected writes** (`replica-v7.sql`, `targets`, `pending_hydration.force`, atomic `reject` repair, `hydrate` force-replace & `gone`/non-warm delete, atomic `markAllRead` `optimistic[]`, `moveView` cross-scope purge recovery, legacy `deriveTargets` + one-time `rejected_outbox` repair) | **AC1:** Refused update (`FORBIDDEN`/`VALIDATION`) restores the server row even at equal `rev` and stays reverted after dismiss + sync. **AC2:** Refused create (`issues`, `views`, `notes`, `changesets`) deletes the ghost row via `gone`; refused `changesetOps` deletes locally inside `store.reject` with 0 `fetchRoot` calls. **AC3:** With two queued edits on one row, refusing edit 1 while edit 2 succeeds converges to server state (edit 2 kept, edit 1 gone); if edit 2 stays queued, repair defers until it drains. **AC4:** Going offline right after `reject` persists `force = 1` and repairs on next online round. **AC5:** `fetchRoot` returning `gone` or a non-warm `scopeKey` deletes the local row (and `bodies`/`child_heads` for `issues`/`docs`). **AC6:** Pre-v7 `outbox`/`rejected_outbox` rows (`targets IS NULL`) repair via `deriveTargets`; `views:moveView` rejected by `purgeScope` repairs in its still-warm source scope. **AC7:** Web + Rust v7 migration, `rescue.ts` pre-v7/v7 compatibility, and `bun run verify` pass. |
| 1d | **S5 + S6 — Atomic batched page apply** (`replica-v8.sql` `rows.row_ver`, `getRows`, `applyBatchChecked`, multi-scope `LocalBatch.cursors`, pure `applyPage` in `apply.ts`, `hydrate` CAS guard, committed-only `tablesChangedBy`) | **AC1:** 500 pulled ops across 3 pages commit in 3 transactions (<=35 ms desktop / <=50 ms web on `bench-sync-engine.ts`). **AC2:** Concurrent `enqueue` (same-`rev` update or `rev: 0` create, leader or follower RPC) between `getRows` and `applyBatchChecked` triggers CAS retry and is not overwritten. **AC3:** `applyPage` matches sequential `applyOp` on same-row multi-op sequences, `exit`/`enter` in either scope order, `enter`+`pointer` vs `pointer`+`exit` child-head ordering, missing-row `hydrate` without downgrading `force = 1`, and unknown kinds. **AC4:** Mid-page error rolls back all rows and cursors atomically. **AC5:** `applyBatchChecked` returning `committed: false` emits no `store-changed`. **AC6:** `hydrate()` uses `row_ver` CAS so a concurrent `enqueue` during `fetchRoot` is never overwritten. **AC7:** Contract tests pass across `MemoryLocalStore`, `SqliteReplicaCore`, and Rust `ReplicaStore`; `bun run verify` passes. |

## Detail

### 1. Outbox targets and legacy items (Q1)

Across all 23 production `engine.write` sites (`team-issues-screen.tsx:607,699,842`, `team-issues.tsx:360,372,383`, `views.ts:219,291,353,367,382`, `notes.ts:311,405,420`, `member-prefs.ts:232`, `branch-copy.ts:186`, `getting-started.ts:46`, `inbox.ts:238,253,268,293`, `replica-draft.ts:134,149`), every caller passes `optimistic: LocalRow` except `notifications:markAllRead` (`inbox.ts:293-305`), which passes no `optimistic` and follows with a separate `store.applyBatch`. Accepting `optimistic?: LocalRow | LocalRow[]` in `engine.write` and `store.enqueue` closes `markAllRead`'s crash window and lets `engine.write` derive `targets` automatically for every caller:
- `OutboxTarget = { table: string; id: string; rootKind?: string; sourceScopeKey?: string }`. `rootKind` comes from reversing `ENTITY_TABLES` (`entity-tables.ts:6-27`), omitting `"changesetOps"` (a child table, not in `ROOT_KINDS`, `rootKinds.ts:15`).
- `views:moveView` (`views.ts:367-372`) sets `sourceScopeKey: row.scopeKey` so `reconcile` (`engine.ts:227-232`) detects a cross-scope move whose destination scope is purged and queues `force = 1` hydration under the still-warm source scope.
- **Why `replica-v7.sql` is needed:** `item.args` goes verbatim to Convex (`engine.ts:374`), so client fields cannot ride in `args`; storing metadata in `rows` would be wiped per scope by `purgeScope` (`sqlite-replica-core.ts:317`, `store.rs:212`).
- **Pre-v7 items (`targets IS NULL`):** a pure `deriveTargets(item)` maps all 15 shipped `fn`s: `issues:*` -> `args.issueId`, `views:*` -> `args.viewId`, `notes:*` -> `args.noteId`, `memberPrefs:updateMemberPrefs` -> `scopeKey.slice("user:".length)`, `notifications:markRead/Unread/archiveNotification` -> `args.notificationId`, `notifications:markAllRead` -> `args.notificationIds`, `changesets:createChangeset` -> `args.changesetId`, `changesets:appendChangesetOp` -> `{ table: "changesetOps", id: item.operationId }` (no `rootKind`). On the first round after upgrade, if `syncMeta/rejectedRepairedV1` is absent, the engine repairs all existing `rejected_outbox` items via `deriveTargets` and writes the marker.

### 2. Rejection undo comparison and edge cases (Q2)

| Dimension | Chosen: `fetchRoot` + persisted `force` repair | Alternative: `optimistic_bases` + patch overlay |
| --- | --- | --- |
| **Correctness** | Exact server truth for creates (`gone`), updates (`rev <=`), multi-edit chains once the root's outbox drains, `gone`, and non-warm scopes; `changesetOps` deleted locally. Defers repair while offline-after-reject or while a sibling edit stays queued; leaves the "related gap" open. | Instant offline undo, keeps sibling edit visible during outage, and closes the "related gap". Still needs `fetchRoot` for pre-v7 items and `NOT_FOUND`; shallow patches transiently leak nested `memberPrefs` merges (`defaultViewsByTeam`, `gettingStarted`). |
| **Storage** | Nullable `targets` JSON on `outbox`/`rejected_outbox` + 1-byte `force` int on `pending_hydration`. | Same + `optimistic_bases` table (0 rows when outbox is empty) + per-op `patch` JSON. |
| **Migration & code cost** | 3 `ALTER TABLE`s in `replica-v7.sql`, 2 caller edits (`markAllRead`, `moveView`), no dual row state. | Extra table, overlay + fold-on-`removeOutbox` state machine across 6 engine paths, edits to all 18 update call sites. |

**Edge cases:**
- **Create / update:** `store.reject(..., effects)` atomically moves `item` to `rejected_outbox` and upserts `pending_hydration(rootKind, rootId, scopeKey, force = 1)` using `ON CONFLICT(root_kind, root_id) DO UPDATE SET scope_key = excluded.scope_key, force = MAX(pending_hydration.force, excluded.force)` (preventing normal `applyOp` hydration from downgrading `force = 1`, unlike today's `INSERT OR REPLACE` at `sqlite-replica-core.ts:291` and `store.rs:181`).
- **Multiple queued edits on one row:** `hydrate()` reads `listOutbox()` once and skips any root still targeted by a pending outbox item. When edit 1 is refused and edit 2 runs next in `push()` and succeeds, `hydrate()` runs immediately after in the same pass and fetches the authoritative row (edit 2 kept, edit 1 gone); if edit 2 stays queued (`OFFLINE`/`RATE_LIMITED`), `force = 1` stays pending until edit 2 drains.
- **Private drafts:** `changesets:appendChangesetOp` has no `rootKind` -> `effects.deletes` deletes `("changesetOps", operationId)` inside `store.reject` immediately (offline-safe). `changesets:createChangeset` deletes via `fetchRoot -> gone`; while offline, `openChangesetOf` (`replica-draft.ts:57-74`) already hides it, and `useRejected().dismiss` (`hooks.ts:138-147`) keeps its `pendingOperationId` delete as an offline-dismiss fallback.
- **Offline right after reject / `gone` / non-warm scope:** `force = 1` survives offline/crash and heals on reconnect. `fetchRoot` returning `gone` or `!warm.has(row.scopeKey)` deletes `(table, rootId)` plus `("bodies", rootId)` and `child_heads` for `issues`/`docs` (fixing `engine.ts:448-451`, which previously left non-warm rows behind). On `ok` in a warm scope, `force` replaces when `existing === null || existing.rev <= rev` (normal hydration keeps `existing.rev < rev`).

### 3. Atomic batched apply comparison and invariants (Q3 & Q4)

- **Engine-level mutex (rejected):** Follower tabs send `enqueue` over `BroadcastChannel` directly to `LeaderEndpoint.serve` -> `enqueueOnce(this.store, ...)` (`leader-endpoint.ts:138-141`), bypassing the leader's `SyncEngine` completely.
- **Read-compute-write callback (rejected):** Closures cannot cross Tauri IPC (`commands.rs:117-125`) or Worker `postMessage` (`worker-sqlite-local-store.ts:86`), and holding `BEGIN IMMEDIATE` (`sql-db.ts:63-77`) across async IPC deadlocks.
- **Chosen — per-row `row_ver` CAS (`getRows` + `applyBatchChecked`):** Checking `rev` alone misses same-`rev` optimistic updates (`issue-rows.ts:111`, `views.ts:295`, `notes.ts:409`). Instead, each store keeps an in-memory `nextRowVer` seeded on open from `SELECT COALESCE(MAX(row_ver), 0) FROM rows` (preventing delete+reinsert ABA). Every `upsertRow` sets `row_ver = ++nextRowVer`. `applyPulled()` reads all unique `(table, id)` keys in one `getRows(keys)` call (pure read: never touches `body_lru`), folds all ops via pure `applyPage` in `apply.ts` (reusing `applyOp` once), and commits via `applyBatchChecked(batch, expect)`. Inside one transaction, the store checks every key's `row_ver` (`null` if absent); on mismatch it rolls back and returns `{ committed: false, changed }` with fresh rows+`rowVer`, and the engine patches its initial map and recomputes in TS (up to 5 retries; on exhaustion falls back to per-op `applyBatchChecked` so continuous writes never livelock). `hydrate()` uses the same `row_ver` CAS in 1d so a concurrent `enqueue` during `fetchRoot` is never overwritten.
- **Invariants preserved by `applyPage`:** (1) *Same-row multi-op:* `working` map passes intermediate rows to later ops; `upserts` and `deletes` cancel in op order. (2) *`exit`/`enter` moves:* Both scopes fold into one batch with `batch.cursors`, matching `apply.ts:80-94` in either scope order. (3) *Body & child-head deletes:* An `exit`/`enter` body drop adds `{ table: "bodies", id }` to `deletes`, adds `id` to `childHeadDeletes`, and removes any earlier `childHeads` for `id` in the accumulator; a later `pointer` re-inserts into `childHeads`, and all three stores already run `childHeadDeletes` before `childHeads` (`memory-local-store.ts:70-79`, `sqlite-replica-core.ts:278-288`, `store.rs:167-178`). (4) *Hydration, cursors, crash:* `hydrate` deduplicates by `(rootKind, rootId)` without downgrading `force = 1`; all scope cursors commit in the same `BEGIN IMMEDIATE` transaction, so a mid-page crash rolls back everything.

### 4. Exact port, SQL, Rust, and RPC changes

**`@rumik/domain/repositories` (`local-store.repository.ts`):**
```ts
export type OutboxTarget = { table: string; id: string; rootKind?: string; sourceScopeKey?: string };
export type RowKey = { table: string; id: string };
export type VersionedRow = { table: string; id: string; row: LocalRow | null; rowVer: number | null };
export type RowExpectation = { table: string; id: string; rowVer: number | null };
export type ApplyCheckResult = { committed: true } | { committed: false; changed: VersionedRow[] };
export type RejectEffects = {
  deletes?: RowKey[];
  hydrate?: { rootKind: string; rootId: string; scopeKey: string; force?: boolean }[];
};
// OutboxItem += targets?: OutboxTarget[]; (1c)
// LocalBatch.hydrate elements += force?: boolean; (1c) | LocalBatch += cursors?: { scopeKey: string; seq: number }[]; (1d)
// ILocalStore (1c):
//   enqueue(item: OutboxItem, optimistic?: LocalRow | LocalRow[]): Promise<void>;
//   reject(item: OutboxItem, code: string, message: string, rejectedAt: number, effects?: RejectEffects): Promise<void>;
//   listPendingHydration(): Promise<{ rootKind: string; rootId: string; force: boolean }[]>;
// ILocalStore (1d):
//   getRows(keys: RowKey[]): Promise<VersionedRow[]>;
//   applyBatchChecked(batch: LocalBatch, expect: RowExpectation[]): Promise<ApplyCheckResult>;
```

**Shared SQL (`packages/domain/src/sync/`, wired into `migrations.ts:18-25` and `schema.rs:12-30`):**
```sql
-- replica-v7.sql (PR 1c)
ALTER TABLE outbox ADD COLUMN targets TEXT;
ALTER TABLE rejected_outbox ADD COLUMN targets TEXT;
ALTER TABLE pending_hydration ADD COLUMN force INTEGER NOT NULL DEFAULT 0;

-- replica-v8.sql (PR 1d)
ALTER TABLE rows ADD COLUMN row_ver INTEGER NOT NULL DEFAULT 0;
```

**Rust (`apps/desktop-tauri/src-tauri/src/replica/` + `tauri-local-store.ts`):**
- **1c:** Add `targets_json: Option<String>` on `OutboxItemDto`/`RejectedItemDto` (`dto.rs:83-108`), `#[serde(default)] force: bool` on `RootRefDto`/`RootKeyDto`, `RejectEffectsDto`, `optimistic: Vec<LocalRowDto>` on `replica_enqueue` (`commands.rs:227`), and `effects: Option<RejectEffectsDto>` on `replica_reject` (`commands.rs:276`). Copy `targets` in `purge_scope`'s `INSERT ... SELECT` (`store.rs:204-207`, and `sqlite-replica-core.ts:309-312`).
- **1d:** Add `#[serde(default)] cursors: Vec<CursorDto>` on `LocalBatchDto` (`dto.rs:64`), `VersionedRowDto`, `RowExpectationDto`, `ApplyCheckResultDto`, and commands `replica_get_rows` and `replica_apply_batch_checked`. `ReplicaStore` holds `next_row_ver: i64` (seeded from `MAX(row_ver)` in `open()`), incremented in `upsert_row`.

**Web RPC (`packages/infra-sync/src/web-sqlite/` & `web-sqlite-coordinator.ts`):**
- `protocol.ts`: bump `PROTOCOL_VERSION` (`1 -> 2` in 1c, `2 -> 3` in 1d); add `"getRows"` and `"applyBatchChecked"` to `RPC_METHODS` (`protocol.ts:18-46`); update `enqueueOnce` (`protocol.ts:239`) and `FallbackStore.optimistic` (`web-sqlite-coordinator.ts:117`) for `LocalRow | LocalRow[]`.
- `tablesChangedBy(method, args, result?)` (`protocol.ts:76-119`, called at `worker-sqlite-local-store.ts:48`): return `[]` for `applyBatchChecked` when `!result.committed`; emit `$cursors` for `batch.cursors`; emit all optimistic tables for `enqueue`; emit `effects.deletes` tables and `$hydration` for `reject`.
- `rescue.ts:19,56-114`: check `PRAGMA table_info(outbox)` so corrupt pre-v7 and v7+ replicas both rescue without error, preserving `targets` in `restoreQueue`.

### 5. Failures, compatibility, and test plan

- **Failures guarded:** crash between `reject` and `fetchRoot` (persisted `force = 1`); crash mid-page apply (single SQLite tx); `SQLITE_FULL` in `applyBatchChecked` (runs inside `writeWithBodyRelief`, `sqlite-replica-core.ts:700-708`); concurrent `enqueue` during `applyPulled` or `fetchRoot` (`row_ver` CAS); non-warm `fetchRoot` leak (deleted); `force = 1` overwritten by `force = 0` (`MAX()` upsert).
- **Compatibility:** Older web/desktop builds refuse v7/v8 files via `refuseNewer` (`migrations.ts:46-51`, `schema.rs:35-41`). Older web tabs degrade cleanly on `protocol-mismatch` (`web-sqlite-coordinator.ts:482-488`). No recorded decision in `docs/features/scoped-sync.md` or `docs/architecture.md` is contradicted; descriptive prose at `scoped-sync.md:74,88` will be updated in place.
- **Test plan:**
  1. Pure unit tests: `deriveTargets` over all 15 `fn`s; `applyPage` vs sequential `applyOp` equivalence (multi-op same row, both `exit`/`enter` orders, `pointer` before/after `exit`/`enter`, unknown kinds, missing-row `hydrate`).
  2. Engine tests: S1 (refused update at equal `rev`, refused create `gone`, 2 queued edits with edit 1 refused / edit 2 succeeding or pending, offline right after reject, non-warm admin `fetchRoot`, `changesetOps` offline delete, `markAllRead`, `moveView` destination purged, pre-v7 `outbox` and `rejected_outbox`); S5 (`enqueue` racing `applyPulled` and `hydrate` at same `rev`, follower-tab RPC race, retry-cap fallback).
  3. Store contract tests (`testing.ts`, Rust `tests.rs`, web SQLite, `rescue.test.ts` on v6 fixture) for v7/v8 migrations, `row_ver` monotonicity, `applyBatchChecked`, and `tablesChangedBy`.
  4. Re-run `bench-sync-engine.ts` on disk before and after 1d.
- **Not verified:** Real-app Tauri IPC / OPFS / macOS `fsync` timings (`code-audit.md:162`); exact diff on sibling branch `fix/sync-engine-recovery` (not checked out here).
