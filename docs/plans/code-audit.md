# Code audit by module

Working document that tracks one audit of the whole repository, one module at a time. Fixes ship in
their own pull requests; the last one deletes this file, and lasting decisions move to the
`## Decisions` section of the feature doc that owns them.

Audited commit: `fd0b8990` (`main`, 2026-12-21). Module 1 re-measured on `9bb8c254` (`main`,
2026-12-22).

## Progress

| #   | Module                                                                                               | What to look at                                                                | Status                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Sync engine (`packages/application/src/sync`, `packages/sync-react`)                                 | Batching, re-reads, retries, lost or stale data                                | Done — shipped in [1a](https://github.com/niway-dev/rumik-workspace/pull/271), [1b](https://github.com/niway-dev/rumik-workspace/pull/275), [1c](https://github.com/niway-dev/rumik-workspace/pull/278), [1d](https://github.com/niway-dev/rumik-workspace/pull/281) |
| 2   | Local SQLite and its migrations (`src-tauri/src/replica`, `infra-sync/web-sqlite`, `replica-v*.sql`) | Transactions, indexes, locks, web and desktop parity, an interrupted migration | Fixes in review, one stack: [2a](https://github.com/niway-dev/rumik-workspace/pull/287), [2b](https://github.com/niway-dev/rumik-workspace/pull/288), [2c](https://github.com/niway-dev/rumik-workspace/pull/290)                                                    |
| 3   | Convex reads and authorization (`convex/lib/guard.ts`, `policy.ts`, `model/`)                        | Unbounded reads, indexes, write conflicts                                      | Not started                                                                                                                                                                                                                                                          |
| 4   | Convex schema, migrations and crons                                                                  | Existing data on deploy, retention, batched jobs                               | Not started                                                                                                                                                                                                                                                          |
| 5   | Rendering and bundle (web, desktop, `web-ui`)                                                        | Long lists, re-renders, first load                                             | Not started                                                                                                                                                                                                                                                          |
| 6   | Editor and documents (`sync-react/src/ot`, `markdown`, the `web-ui` editor)                          | Collaboration, text loss, large documents                                      | Not started                                                                                                                                                                                                                                                          |
| 7   | Rust: audio, speech to text, AI                                                                      | Threads, orphan processes, cancellation, `unsafe`                              | Not started                                                                                                                                                                                                                                                          |
| 8   | Auth, agents, GitHub, attachments                                                                    | Permissions, retries, idempotency, limits                                      | Not started                                                                                                                                                                                                                                                          |
| 9   | Web and desktop duplication                                                                          | Repeated logic, very large screens                                             | Not started                                                                                                                                                                                                                                                          |
| 10  | CLI, MCP, importer, metering, CI                                                                     | Contracts, errors, D1, `verify` time                                           | Not started                                                                                                                                                                                                                                                          |

Each module goes through the same steps: measure, audit, agree with the owner on what to fix, fix in
small pull requests, and measure again with the same script.

## Module 1: sync engine

**Result.** The apply rules, the purge order and the outbox idempotency were sound. All nine
findings are fixed: S2, S3 and S4 in
[1a](https://github.com/niway-dev/rumik-workspace/pull/271), S8, S7 and S9 in
[1b](https://github.com/niway-dev/rumik-workspace/pull/275), S6 and S5 in
[1c](https://github.com/niway-dev/rumik-workspace/pull/278), and S1 in
[1d](https://github.com/niway-dev/rumik-workspace/pull/281). The lasting decisions from the 1c/1d
design are in `docs/features/scoped-sync.md`; the design spec was removed after 1d merged, and
neither fix needed a local database migration.

"Reproduced" means a script drove the real engine into the case at the audited commit. "Read" means
it follows from the code and was not run. Each fix brings its reproduction as a test or extends the
suite. The benchmark is committed as
[`bench-sync-engine.ts`](../../packages/sync-react/scripts/bench-sync-engine.ts).

### Correctness (fixed)

- **S1. A rejected edit stays on screen as if it had been saved** (high, reproduced; fixed in
  [1d](https://github.com/niway-dev/rumik-workspace/pull/281)). `write()` stored the optimistic row
  and `push()` moved a refused item to rejected without restoring the row, so a refused edit stayed
  on screen and a refused create left a ghost draft. On rejection the root is now re-read and
  replaced even at the same `rev`, deleted when the answer is `gone`, and other queued edits of the
  same row are laid over it again. Each outbox item now names its root through `deriveTargets`.
- **S2. A failed push throws away the operations already pulled** (high, reproduced; fixed in
  [1a](https://github.com/niway-dev/rumik-workspace/pull/271)). A pull-push-apply pass skipped
  applying the pulled page when the push ended the round with a recoverable error, so one failing
  write stopped the member seeing teammates' changes. The pulled page is applied before the push
  error is reported; access errors still apply nothing.
- **S3. A client more than 1,000 operations behind stops half way** (high, reproduced; fixed in
  [1a](https://github.com/niway-dev/rumik-workspace/pull/271)). One `syncOnce` made at most five
  passes of 200 operations and waited for a trigger that never fires in a quiet workspace. A round
  that still has `hasMore` and moved a cursor now schedules the next round while the engine is
  started; `stop()` ends the catch-up.
- **S4. An `INTERNAL` error is never retried** (medium, reproduced; fixed in
  [1a](https://github.com/niway-dev/rumik-workspace/pull/271)). Failures that are not a
  `ConvexError` became `INTERNAL` and stayed in "Sync error" with the write queued. `INTERNAL` now
  retries with the same backoff; its per-item cap is six attempts, counted only when spaced by that
  backoff, so a burst during a short outage cannot reject a good write.
- **S5. An edit made while operations are applied can disappear from the screen** (medium,
  reproduced; fixed in [1c](https://github.com/niway-dev/rumik-workspace/pull/278)). `applyPulled`
  read and wrote a row in separate store calls, so an optimistic write between them was overwritten.
  Applying a page and its cursor in one checked transaction closes the window (see S6).

### Performance (fixed)

- **S6. One transaction per pulled operation** (high, reproduced; fixed in
  [1c](https://github.com/niway-dev/rumik-workspace/pull/278)). `applyPulled` made one `getRow` and
  one `applyBatch` per operation; a probe of one transaction per page took at most 29 ms desktop and
  42 ms web, 14 and 32 times less than the fastest full run. A page is now read with `getRows` and
  committed with `applyBatchChecked` only while its token is current, together with its cursor.
  Catching up 500 operations drops from 1,033 calls and 501 commits to 38 and 1.
- **S7. The body prefetch scans every issue on every pass** (high, reproduced; fixed in
  [1b](https://github.com/niway-dev/rumik-workspace/pull/275)). Desktop only (`prefetchBodies: true`):
  each pass read the child head and body of every issue, even with every body stored (10,001 of
  10,016 calls of an idle round). The store now answers `listBodiesToPrefetch(limit)` with the ids
  to fetch; the idle round with prefetch on drops from 10,016 calls to 15.
- **S8. The desktop re-reads everything on every engine event** (high, reproduced; fixed in
  [1b](https://github.com/niway-dev/rumik-workspace/pull/275)). The web engine told `ReplicaReader`
  which tables changed, but the desktop provider passed the bare engine, so every status change
  re-read every held key (with the issue list held, twice per idle round). The desktop store now
  reports changed tables with `tablesChangedBy` and `ChangeCoalescer`, and `DesktopSyncProvider`
  wires them into the reader with `readerEngineOf`. Status-only events no longer refresh held keys;
  scenario D's reader re-reads the issue list 0 times on an idle round (was 2).
- **S9. Counting the outbox reads all of it** (medium, reproduced; fixed in
  [1b](https://github.com/niway-dev/rumik-workspace/pull/275)). `refreshCounts` listed the whole
  outbox and rejected list after every pushed item, so push cost grew with the square of the queue.
  `countQueues()` now counts both in the store.

### Post-fix measurement

Re-ran the same script 3 times on `9bb8c254` (`main`, 2026-12-22): 5,000 issues, one NVMe disk, no
network. Store calls and commits were identical in all three runs; times are the range. Times are
this machine only and leave out Tauri IPC, `postMessage` and OPFS. Baseline figures are from
`fd0b8990`. Commit counts include `applyBatchChecked` alongside `applyBatch`.

| Scenario                        | Store calls (before → after) | Commits (before → after) | Desktop ms (before → after) | Web ms (before → after)     |
| ------------------------------- | ---------------------------- | ------------------------ | --------------------------- | --------------------------- |
| A catch up 500 operations       | 1,033 → 38                   | 501 → 4                  | 415–1,079 → 19–25           | 1,353–2,222 → 25–29         |
| B push 100 queued writes        | 324 → 223                    | 101 → 101                | 69–117 → 59–66              | 229–397 → 229–247           |
| C idle round, body prefetch on  | 10,016 → 15                  | 1 → 1                    | 41–104 → 3–4                | not used → not used         |
| C idle round, body prefetch off | 15 → 14                      | 1 → 1                    | 2 → 2                       | not measured → not measured |
| E catch up 1,500 operations     | not recorded → 98            | not recorded → 9         | not recorded → 39–42        | not run → not run           |

- Scenario D (issue list held, the 300 ms settle is inside its time): the reader makes 0 reads
  during the idle round after the initial acquire, against 2 before, because stores now report
  changed tables and the desktop wires them through `readerEngineOf`; total store calls are 14,
  commits 1, and time is 303–317 ms.
- Scenario E ends in state `idle` at operation 1,500 of 1,500. At `fd0b8990` it stopped at
  operation 1,000 of 1,500 in state `syncing`.

### Smaller points (deferred, low)

- **Reconcile reads the replica to learn its scopes** (read). It lists every row of every table only
  to collect `scopeKey`. A `SELECT DISTINCT scope_key` does it. Rare, so low.
- **A body the server answers as `null` is asked for again on every pass** (reproduced). Twenty such
  issues at the top of the list fill the whole prefetch quota. It needs a child head with no
  readable body, so low.
- **`JSON.stringify` decides whether a list changed** (read). About 4 to 5 ms per 5,000 issues. S8
  removes most of these comparisons, so revisit it later.

### Fixes, in order

| PR                                                          | Contents           | Result                                                          |
| ----------------------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| [1a](https://github.com/niway-dev/rumik-workspace/pull/271) | S2, S3, S4         | Recover from failed pushes, long backlogs and `INTERNAL` errors |
| [1b](https://github.com/niway-dev/rumik-workspace/pull/275) | S8, S7, S9         | Fewer desktop re-reads, missing-body query and SQL queue counts |
| [1c](https://github.com/niway-dev/rumik-workspace/pull/278) | S6 and S5 together | Batched apply with checked row versions, in web and Rust stores |
| [1d](https://github.com/niway-dev/rumik-workspace/pull/281) | S1                 | Undo a refused change on screen before rejecting it             |

### Not verified

- Times inside the real apps (Tauri IPC, the web worker, OPFS) and on macOS, whose `fsync` differs.
- Whether a request sent just before the connection drops leaves the engine in `syncing` until the
  socket returns. The transport checks the connection only before it sends.

### How to repeat the measurement

```sh
mkdir -p ~/.cache/rumik-bench
BENCH_DIR=~/.cache/rumik-bench bun packages/sync-react/scripts/bench-sync-engine.ts
```

`BENCH_DIR` must be on a real disk: `/tmp` is often in memory, where a commit costs nothing.

## Module 2: Local SQLite and its migrations

Audited on `9bb8c254` (`main`, 2026-12-22).

**Result.** Interrupted migration atomicity is sound in both SQLite adapters: a mid-step failure
rolls back both DDL and `PRAGMA user_version`, and reopening finishes migrating to v6 cleanly. The
real issues are around parity, lock/transaction safety, crash-recovery data loss, and avoidable
SQLite work: seven correctness/parity findings and two performance findings, all fixable with
**zero schema migration** (`user_version` stays 6).

### Correctness & parity

- **L1. Desktop `apply_batch` leaks a note's body into `issue_search` when a body arrives before its
  note in the same batch** (high, reproduced). `store.rs:254-256, 868-893` loops `batch.upserts` in
  input order, unlike web `sqlite-replica-core.ts:314-325` which writes non-body rows first. On
  `[body(n1, "xylophone"), note(n1)]`, `search_notes("xylophone")` returns 0 hits while
  `issue_search` and `issue_search_ids` receive `("n1", "user:m1", "", "xylophone")` — and deleting
  `("notes", "n1")` leaves the orphan in `issue_search`. Related bug (reproduced): `merge_search`
  (`store.rs:1084`) uses bare `INSERT INTO issue_search_ids` instead of `INSERT OR IGNORE`, so an
  orphan id row fails re-upsert with `UNIQUE constraint failed: issue_search_ids.id`.
  _Fix:_ upsert non-body rows before `bodies` in Rust `apply_now` (matching web) and use
  `INSERT OR IGNORE` in `merge_search`.
- **L2. Desktop transactions use `BEGIN DEFERRED`, bypassing `busy_timeout`, and `migrate` skips
  an inside-tx `user_version` check** (high, reproduced). `schema.rs:44-58` and all six write
  transactions in `store.rs` call `conn.transaction()` (`DEFERRED`). On a real WAL file with
  `busy_timeout(5000 ms)`, a `DEFERRED` read-then-write after a concurrent commit fails in
  `0.05 ms` with `SQLITE_BUSY_SNAPSHOT` (`database is locked`), ignoring the 5 s timeout;
  `TransactionBehavior::Immediate` waits (`232 ms`) and succeeds. Unlike web `migrations.ts:54-66`,
  Rust `migrate` never re-checks `user_version` inside the lock.
  _Fix:_ switch `schema::migrate` and all write transactions in `store.rs` to
  `TransactionBehavior::Immediate`, and re-check `user_version` inside each migration transaction.
- **L3. Web corrupt-DB reset and degraded fallback drop `offline_doc_drafts` and
  `offline_note_drafts`** (high, reproduced). `rescueQueue` / `restoreQueue` (`rescue.ts:56-113`),
  `sqlite-worker-host.ts:111-132` (`giveUp`), and `web-sqlite-coordinator.ts:831-842`
  (`migrateFallback`) only preserve `outbox` and `rejected_outbox`. On a corrupt-replica wipe or
  degraded-to-leader promotion, unsynced doc and note drafts are lost (0 restored in reproduction).
  _Fix:_ rescue, transfer, and restore `offline_doc_drafts` and `offline_note_drafts` best-effort
  alongside the queues in all three paths.
- **L4. `enqueueOnce` has a TOCTOU race and `restoreQueue` reads the entire outbox 3× per item**
  (high, reproduced). `protocol.ts:260-268` lists the whole outbox and then calls `store.enqueue`:
  two overlapping `enqueueOnce` calls for the same `operationId` fail the second with
  `UNIQUE constraint failed: outbox.operation_id`, every follower write on `LeaderEndpoint` does 2
  worker round-trips + a full outbox scan, and `restoreQueue` on 100 items makes 300 `listOutbox()`
  calls (`O(N²)`).
  _Fix:_ call `store.enqueue` directly in `enqueueOnce` and treat duplicate-`operationId` errors as
  already-committed success; preload existing ids once in `restoreQueue`.
- **L5. Desktop `replica_*` commands block Tokio async worker threads with `std::sync::Mutex`,
  SQLite disk I/O, and `std::thread::sleep`** (medium, read). All 29 `#[tauri::command] pub async fn`
  commands in `commands.rs` acquire `Replicas`'s `std::sync::Mutex` and execute blocking `rusqlite`
  I/O directly on Tokio worker threads (`replica_clear` and `replica_purge_scope` also invoke
  `std::thread::sleep(150ms)` in `cleanup::remove_audio_dir`).
  _Fix:_ run the blocking replica/cleanup closures via `tauri::async_runtime::spawn_blocking`.
- **L6. Web `dropBodies()` during `SQLITE_FULL` recovery rewrites `note_search` for every note
  with an empty body** (medium, reproduced). `sqlite-replica-core.ts:806-816, 948-963` runs `DELETE`
  and `INSERT` on `note_search` for every note in `rows` even when `body` is already `''`. With 500
  empty-body notes + 50 issue bodies, `dropCachedBodies()` executes 1,000 redundant FTS5 writes
  (1,500 `note_search` statements) in the middle of out-of-space recovery.
  _Fix:_ skip `note_search` rewrite when `body === ''` (or clear only notes whose `bodies` row
  actually existed).
- **L7. `purgeScope` parity divergence on `access_state.scopes`** (low–medium, reproduced). Rust
  `purge_scope` (`store.rs:342-356`) removes the purged scope from `access_state.scopes` inside the
  purge transaction (so a racing desktop mirror pass cannot write back); Web `SqliteReplicaCore` and
  `MemoryLocalStore` leave `access_state.scopes` unchanged until `setAccessState`.
  _Fix:_ align Web and Memory `purgeScope` to remove the purged scope from `access_state.scopes`
  atomically and assert it in the shared contract suite.

### Performance

Measured on real NVMe disk under `~/.cache/rumik-bench` (5,000 issues across 5 scopes `team:1..5`,
500 docs, 500 notes, 500 bodies of ~13.7 KB ProseMirror JSON each; 3 runs):

- **L8. Desktop `upsert_row` indexes unused `issue_search.body` (+4.93 MB bloat, 3.3–4.6× slower
  body writes) and prepares 5 uncached SQL statements per row** (high, reproduced).
  - 500 issue bodies (~13.7 KB each, Rust release): **161.9–213.8 ms** and **+12.09 MB** DB growth
    (4.22M chars in `issue_search.body`) vs **37.2–49.4 ms** and **+7.04 MB** without indexing
    `issue_search.body` (saving **4.93 MB / ~41%** and **3.3–4.6×** time; `search_issues` only ever
    queries `title:`).
  - 5,000 issues in 25 pages of 200 (Rust release): **223.1–272.8 ms** with uncached statements vs
    **118.1–129.1 ms** (~2× faster) with `prepare_cached` alone (and `upsert_row` also runs a
    redundant post-INSERT `SELECT json_type/json_extract` round-trip per issue/doc/note).
  - _Owner decision:_ confirm whether desktop should drop unused `issue_search.body` indexing to
    match web (recommended, since `search_issues` searches titles only).

- **L9. Desktop `list_rows` defeats `rows_scope` index and `ORDER BY rowid` forces a temp B-tree
  sort on both Desktop and Web** (medium, reproduced).
  - Desktop `WHERE tbl = ?1 AND (?2 IS NULL OR scope_key = ?2) ORDER BY rowid` never uses
    `rows_scope(scope_key, tbl)`: scoped read of 1,000/5,000 issues takes **2.48–3.71 ms**
    (`SCAN/SEARCH tbl` + `USE TEMP B-TREE FOR ORDER BY`), vs **0.53–0.56 ms** (~5× faster) with a
    split scoped query using `rows_scope` and no temp B-tree.
  - Unscoped `listRows("issues")` (5,000 rows) takes **5.74–6.97 ms** with `ORDER BY rowid`
    (`USE TEMP B-TREE FOR ORDER BY`) vs **2.86–4.85 ms** with `ORDER BY tbl, id` or without
    `ORDER BY rowid`. Verified: zero tests or callers depend on insertion (`rowid`) order.
  - _Fix:_ split scoped vs unscoped queries in Rust `list_rows` (matching web) and remove
    `ORDER BY rowid` (use index order) on both Rust and Web.

### Smaller points & trade-offs (deferred / owner decision)

- **Desktop WAL `synchronous = FULL` vs `NORMAL` (trade-off, measured).** 100 individual `enqueue`
  commits drop from **75.0–82.2 ms** (`FULL`) to **1.5–3.2 ms** (`NORMAL`); 500-op catch-up drops
  from **20.1–30.1 ms** to **10.8–21.6 ms** (macOS `F_FULLFSYNC` difference is larger). In WAL mode
  `NORMAL` is corruption-safe and app-crash safe, but an OS crash or sudden power loss before
  checkpoint can roll back the last un-checkpointed commits. Default recommendation: keep `FULL`
  unless owner accepts that trade-off.
- **`replica-v6.sql` backfill gaps on `recordingBlock` and custom `attrs.text` (low, reproduced).**
  A v5→v6 upgrade misses `recordingBlock` `attrs.title` and non-`me`/`them` speakers, glues adjacent
  lines (`soonroger`), and falsely indexes non-text `attrs.text`. Shipped migrations are immutable
  and `recordingBlock` landed after v6, so live writes index properly; defer unless a future v7
  migration rebuilds `note_search`.
- **`purge_scope` FTS scans & missing `scope_key` indexes (low, measured).** Adding 4 indexes +
  `rows_scope` join only improved `purge_scope("team:1")` from **68.2–82.5 ms** to **55.1–73.9 ms**
  on a 16 MB DB. Not worth a v7 migration.
- **`list_bodies_to_prefetch(20)` and `search_*` (healthy, measured).** `list_bodies_to_prefetch(20)`
  runs in **1.6–4.3 ms** on 5,000 issues; `search_issues`/`docs`/`notes` run in **13.6–14.5 ms** /
  **0.8–1.3 ms** / **0.9–1.4 ms**.

### Proposed fixes for Module 2, in order (zero schema migration)

| PR                                                          | Contents       | Why this order                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [2a](https://github.com/niway-dev/rumik-workspace/pull/287) | L1, L2, L5     | Rust desktop correctness, `BEGIN IMMEDIATE`, and `spawn_blocking` isolation. Implements the owner decision on desktop WAL durability: `synchronous = NORMAL` by default and `FULL` on vital offline writes (`enqueue`, `reject`, `put_offline_draft`, `put_offline_note_draft`, `insert_note_audio`, `finish_note_audio`) via an RAII guard, recorded in `docs/features/desktop-tauri.md`. |
| [2b](https://github.com/niway-dev/rumik-workspace/pull/288) | L3, L4, L6, L7 | Web SQLite draft rescue, race-free `enqueueOnce`, safe `dropBodies`, and `purgeScope` parity                                                                                                                                                                                                                                                                                               |
| [2c](https://github.com/niway-dev/rumik-workspace/pull/290) | L8, L9         | Desktop/Web read & write performance (`prepare_cached`, `list_rows` index + no temp B-tree, and the owner decision to drop unused `issue_search.body` indexing on desktop, recorded in `docs/features/desktop-tauri.md`)                                                                                                                                                                   |

### Post-fix measurement (Module 2c)

Release desktop benchmarks on the same 3 runs:

- 500 issue bodies (~13.7 KB): `84.9 / 86.3 / 83.2 ms` → `33.8 / 26.5 / 26.5 ms` (up to `3.26×` faster), DB delta `12.09 MB` → `7.04 MB` (`−41.8%`).
- 5,000 issues (25×200): `101.3–114.4 ms` (on 2a `NORMAL`) → `42.2–48.8 ms` (`~2.48×` faster; over `5×` faster than pre-2a `223–273 ms`).
- `list_rows` scoped (1,000/5,000): `0.935–1.218 ms` → `0.290–0.407 ms` using `rows_scope`, zero `TEMP B-TREE`; unscoped (5,000): `2.330–2.493 ms` → `1.867–2.092 ms`.
