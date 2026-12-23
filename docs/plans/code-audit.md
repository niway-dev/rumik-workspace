# Code audit by module

Working document that tracks one audit of the whole repository, one module at a time. Fixes ship in
their own pull requests; the last one deletes this file, and lasting decisions move to the
`## Decisions` section of the feature doc that owns them.

Audited commit: `fd0b8990` (`main`, 2026-12-21). Module 1 re-measured on `9bb8c254` (`main`,
2026-12-22). Modules 3–10 audited on `ac602ee5` (`main`, 2026-12-23).

## Progress

| #   | Module                                                                                               | What to look at                                                                | Status                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Sync engine (`packages/application/src/sync`, `packages/sync-react`)                                 | Batching, re-reads, retries, lost or stale data                                | Done — shipped in [1a](https://github.com/niway-dev/rumik-workspace/pull/271), [1b](https://github.com/niway-dev/rumik-workspace/pull/275), [1c](https://github.com/niway-dev/rumik-workspace/pull/278), [1d](https://github.com/niway-dev/rumik-workspace/pull/281) |
| 2   | Local SQLite and its migrations (`src-tauri/src/replica`, `infra-sync/web-sqlite`, `replica-v*.sql`) | Transactions, indexes, locks, web and desktop parity, an interrupted migration | Done — shipped in [2a](https://github.com/niway-dev/rumik-workspace/pull/287), [2b](https://github.com/niway-dev/rumik-workspace/pull/288), [2c](https://github.com/niway-dev/rumik-workspace/pull/290)                                                              |
| 3   | Convex reads and authorization (`convex/lib/guard.ts`, `policy.ts`, `model/`)                        | Unbounded reads, indexes, write conflicts                                      | Done — shipped in [3a](https://github.com/niway-dev/rumik-workspace/pull/296), [3b](https://github.com/niway-dev/rumik-workspace/pull/292), [3c](https://github.com/niway-dev/rumik-workspace/pull/293)                                                              |
| 4   | Convex schema, migrations and crons                                                                  | Existing data on deploy, retention, batched jobs                               | Done — shipped in [4a](https://github.com/niway-dev/rumik-workspace/pull/294)                                                                                                                                                                                        |
| 5   | Rendering and bundle (web, desktop, `web-ui`)                                                        | Long lists, re-renders, first load                                             | Done — shipped in [5a](https://github.com/niway-dev/rumik-workspace/pull/295), [5b](https://github.com/niway-dev/rumik-workspace/pull/298), [5c](https://github.com/niway-dev/rumik-workspace/pull/299)                                                              |
| 6   | Editor and documents (`sync-react/src/ot`, `markdown`, the `web-ui` editor)                          | Collaboration, text loss, large documents                                      | Done — shipped in [6a](https://github.com/niway-dev/rumik-workspace/pull/304), [6b](https://github.com/niway-dev/rumik-workspace/pull/301)                                                                                                                           |
| 7   | Rust: audio, speech to text, AI                                                                      | Threads, orphan processes, cancellation, `unsafe`                              | Done — shipped in [7a](https://github.com/niway-dev/rumik-workspace/pull/300), [7b](https://github.com/niway-dev/rumik-workspace/pull/302)                                                                                                                           |
| 8   | Auth, agents, GitHub, attachments                                                                    | Permissions, retries, idempotency, limits                                      | Done — shipped in [8a](https://github.com/niway-dev/rumik-workspace/pull/306), [8b](https://github.com/niway-dev/rumik-workspace/pull/305)                                                                                                                           |
| 9   | Web and desktop duplication                                                                          | Repeated logic, very large screens                                             | Done — shipped in [9a](https://github.com/niway-dev/rumik-workspace/pull/310), [9b](https://github.com/niway-dev/rumik-workspace/pull/307)                                                                                                                           |
| 10  | CLI, MCP, importer, metering, CI                                                                     | Contracts, errors, D1, `verify` time                                           | Done — shipped in [10a](https://github.com/niway-dev/rumik-workspace/pull/308), [10b](https://github.com/niway-dev/rumik-workspace/pull/309)                                                                                                                         |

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

---

## Module 3: Convex reads and authorization

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** Core authz guards (`guard.ts`, `policy.ts`) are sound overall; found 2 Medium authz gaps (0 Critical/High) and 2 High + 5 Medium + several Low read/write scaling issues. Shipped in 3 independent PRs:

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                                                    | Measured before → after (`convex-test` doc/byte instrumentation)                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [3a](https://github.com/niway-dev/rumik-workspace/pull/296) | `C-AUTH-1` (personal `User` GitHub install `user.id === installation.account.id` safe-int check) + `C-PERF-2` (950 KB op cap, 3 MB changeset cap, 14 MB body-byte publish budget & 25-doc ceiling, 8 MiB `getChangeset`, 4 MiB `syncPull` byte budget, 8-row `changesetOps` bootstrap, early-exit `requireOwnChangeset`)                                                                                                 | First pull `18.02 → 4.20 MB` (`33 → 6` ops, drains in 5 pulls); bootstrap `20 rows / 12.01 MB → 8 rows / 4.81 MB`; oversized append `38 docs / 21.02 MB (accepted) → 10 docs / 3.51 MB (rejected)`; agent append `19 docs / 4.01 MB → 15 docs / 2.01 MB`                                                                                                                                                                                                                                                    |
| [3b](https://github.com/niway-dev/rumik-workspace/pull/292) | `C-PERF-3` (diff-based synchronous `rebuildDocLinks` + per-call target lookup cache), `C-PERF-6` (read-only query Promise cache for `child`-mode tables; mutations stay uncached), `C-PERF-16` (`archiveDocFolder` `for await` short-circuit)                                                                                                                                                                            | 205 unchanged `docLinks`: `205+205 → 0+0` writes (1 label change `3+3 → 1+1`); 200 issue comments: `202 → 3` DB queries; 200 granted-doc comments: `403 → 5`; folder scan: `101 → 1` live docs, `52 → 2` subfolders                                                                                                                                                                                                                                                                                         |
| [3c](https://github.com/niway-dev/rumik-workspace/pull/293) | Additive indexes & bounded queries for `C-PERF-1/4/5/7/8/9/11/12/14/16`: live issues index + tie-safe cursor, cursor-indexed `listDocsForAgent` scopes/grants/creator-indexed drafts, 4-kind bounded `listIssueActivity`, versioned `automationRules`/`ruleEvaluationState` + batched `pruneStaleRuleState`, indexed unread notifications / top-500 notes / pending invitations + team cache / `by_status` installations | `listTeamIssues` `515 → 15`; `issues.list` `602 → 12` (120 tied `sortKey`s `100 → 120`); `listIssueActivity` `532 → 31`; `listDocs` `1,006 (0/5) → 11 (5/5)`; `docs.list` `1,500 → 101` direct, `4,301 → 405` granted (`1,050/1,050` returned vs `1,000`), direct-team grants `305 → 5`, granted source `313 → 13`, drafts `653 → 3`; `updateRule` `501 → 1` writes (`1,509 → 9` reads); `listNotes` `606 → 6` (1,100 ties `1,103 → 503`); `listInvitations` `319 → 11`; `listActiveInstallations` `62 → 2` |

### Not verified (Module 3)

- Real Convex cloud 16 MiB transaction limit, index backfill duration on large production tables, and OCC write-conflict retries under concurrency (`convex-test` runs `.filter()` in memory and does not simulate OCC).

### Pending owner decisions (Module 3)

- **`C-AUTH-2`:** Pending invitations survive inviter removal/suspension/demotion — recommend rejecting or revoking at least `admin` invitations when the inviter is no longer an active owner.
- **`C-PERF-1` (web board):** Paginating web `team-issues.tsx` vs moving the web board onto the synced local replica.
- **`C-PERF-2` (retention & limits):** Retention policy for published/discarded `changesetOps`; confirm the 950 KB combined `contentJson + baseContentJson` op cap (~470 KB body + base) and 25-doc publish ceiling.
- **`C-PERF-6` (API contract):** Paginating `listComments` (breaks existing unpaginated contract).
- **`C-PERF-13`:** Moving `agentKeys.lastUsedAt` off rows observed by `agentDirectory` to prevent reactive fan-out.
- **Org-wide GitHub installs:** Whether PR titles from unlinked repositories inside an org-wide installation should continue attaching onto mentioned issues.

---

## Module 4: Convex schema, migrations and crons

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** 0 Critical, 0 High, 1 Medium, 5 Low. All schema additions are non-breaking additive indexes.

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Measured before → after (`convex-test`)                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [4a](https://github.com/niway-dev/rumik-workspace/pull/294) | `C-M4-1` (`sweepStuckEvents` recovers stale `pending` + overdue `failed` with `.gt("nextRetryAt", undefined).lt(...)` and fair per-status caps; `pruneOldRecords` deletes terminal statuses only, preserving tested `pending` contract), `C-M4-2` (bounded 10-entry offline presence cleanup on authorized `heartbeat`, keeping token-only `leave` safe), `C-M4-3` (daily `pruneExpiredBuckets` cron for 4 IP-hashed auth rate limits + refill-window invariant test) | Sweeper recovered 1 stale `pending` + 2 overdue `failed` past 25 permanent failures; pruning removed 3 terminal rows while keeping 200 old `pending`; presence offline rows `12 → 2 → 0` across heartbeats; auth buckets `202 → 200` (expired removed, active/partial preserved) |

### Not verified (Module 4)

- Real Convex cron scheduling intervals and production table index backfills.

### Pending owner decisions (Module 4)

- **`C-M4-4` / `C-M8-8`:** Persisting a continuation cursor for the 500-PR daily GitHub refresh cap.
- **`C-M4-5`:** Daily attachment GC full table walk vs high-water mark / lookback window.
- **`C-M4-6`:** Paginating operator-only `workspaceStorage.usage` (changes CLI contract) and adding a concurrency-fenced paginated `workspaceStorage.recount`.
- **OT materializer watchdog:** Trade-off between patching `materializeJobId` every 5 s tick (adds `getDoc` invalidations) vs separate server-only bookkeeping.
- **`teamRosterMigration`:** Documenting the manual `v0.1.0` upgrade step in `docs/features/production-deploy.md`.

---

## Module 5: Rendering and bundle

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** 2 Critical, 3 High, 5 Medium, 2 Low. Shipped in 3 independent PRs:

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                              | Measured before → after (production builds, benchmark & React Profiler)                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [5a](https://github.com/niway-dev/rumik-workspace/pull/295) | `C-M5-1` (`preserveModules: true` in `packages/web-ui/vite.config.ts`), `C-M5-2` (remove duplicate `./styles.css` barrel import, declare `@layer reset;` in `stylex.css`), `C-M5-9` (explicit 14 `highlight.js` grammars instead of 37)                                                                                                                                                            | Web `main` JS `2,460 KB (756.9 KB gz) → 616 KB (194.4 KB gz)` (`−74.3%`); web `main` CSS `720 KB (513.5 KB gz) → 50.6 KB (15.9 KB gz)` (`−96.9%`); desktop CSS `802 KB (536.8 KB gz) → 134.9 KB (39.4 KB gz)` (`−92.7%`); `data:font` in `web-ui/dist` `19 → 0`; grammars `37 → 14`                                                       |
| [5b](https://github.com/niway-dev/rumik-workspace/pull/298) | `C-M5-7` (`Map` lookups in `draft-overlay.ts:buildBoard`), `C-M5-3` (`EMPTY_OPS`, memoized `useViewEvalContext` & web views, `useSyncStatusSelector`, unconditional `useCanReachServer` hook fix), `C-M5-6` (isolated `CommentComposer` + `React.memo(CommentMarkdown)` + stable `people`), `C-M5-4` (`React.memo` on `BoardCard`/`IssueRow`, ref-driven drag ghost, target-equality drag updates) | `buildBoard` median (30 runs, identical digests `6eac70eb`/`93f7673a`): 1k issues `9.55 → 1.20 ms` (`~8.0×`), 5k issues `28.85 → 4.67 ms` (`~6.2×`); 50 same-slot drag `pointermove` `50 → 0` board commits; 10 composer keystrokes (20 comments) `220 → 0` `CommentMarkdown` renders; `syncing↔idle` + search `2 → 0` `buildBoard` calls |
| [5c](https://github.com/niway-dev/rumik-workspace/pull/299) | `C-M5-5` (split dictation actions vs snapshot context, `useRecordAction` reads `controller.getSnapshot()`, 1 s timer leaf, memoized `recordingBlock`), `C-M5-8` (`ReplicaReader`-safe derived projections: batched `getRows(keys)` tab titles, `HomePanelSource` counts/pins, `KeepReplicaWarm`, web/desktop docs linked issues)                                                                   | Profiler commits: 10 dictation partials → Issues `11 → 0`, tab bar `10 → 0`; unrelated & assigned issue rename → Notes `1 → 0`, Docs `1 → 0`, desktop tab bar `1 → 0`, web shell `1 → 0`                                                                                                                                                  |

### Not verified (Module 5)

- Visual screenshot / Lighthouse / real Tauri webview runtime profiling (verified via production Vite builds, local SSR `/auth/login` + `/privacy` HTTP 200 smoke check, deterministic overlay benchmark, and React Profiler unit suites).

### Pending owner decisions (Module 5)

- **`C-M5-4` / `C-M5-12`:** Virtualizing long issue lists, boards, notes, and inbox (impacts browser find-in-page, keyboard focus, and drag-and-drop).
- **`C-M5-10`:** `React.lazy` route splitting for desktop screens (measure webview first-paint first).
- **`C-M5-11`:** Replacing `JSON.stringify` equality checks in `replica-reader.ts`.

---

## Module 6: Editor and documents

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** 1 Critical, 5 High, 3 Medium, 2 Low. Shipped in 2 independent PRs:

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                       | Measured before → after (unit & regression tests)                                                                                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [6a](https://github.com/niway-dev/rumik-workspace/pull/304) | `C-M6-1/4/7/9/10`: Myers per-region top-level block diff in `docDiffTransform`; UTF-8 byte bounds & immediate terminal refusal latch (stopping sends & remote pulls, preserving offline recovery draft, resuming deferred pulls on settle); confirmed baseline tracking across own acks; serialized initial-attach/epoch/`OT_INACTIVE` session recovery; isolated presence failure handling | Distant edits in 500 / 2,000 / 5,000 blocks: single step of `150,948` / `378,948` bytes (exceeding 64 KiB server cap) → two steps of `≤ 141` bytes in `0.6 / 3.7 / 14.9 ms`; `@rumik/markdown` 243/243, `@rumik/sync-react` 574/574                          |
| [6b](https://github.com/niway-dev/rumik-workspace/pull/301) | `C-M6-3` (preserve raw un-neutralized ProseMirror snapshots in `docOtSessions.snapshotJson` with 900 KB size guard while keeping `docBodies`/`docRevisions`/links/exports neutralized), `C-M6-8` (structural ProseMirror `sameBody` mirror adoption before dedup, guarded empty-manifest fallback against `importError`/semantic mismatches, concurrent rename cleanup)                     | Post-mention compaction: `@member abcde!` corrupted to `@member abcd!e` → preserved verbatim; compaction near 1 MiB (`1,123,522` bytes) rolled back → skips compaction cleanly; 10 mirror adoption/rename/fallback regressions fail on `main` and pass after |

### Not verified (Module 6)

- Live multi-client browser/Tauri collaborative editing session and external Markdown editor run against desktop mirror.

### Pending owner decisions (Module 6)

- **`C-M6-2`:** UI review/publish surface for `source: "file"` mirror changesets (currently orphaned — neither the merge screen nor the app draft view displays them).
- **`C-M6-5`:** Solo editor autosave cadence vs 50-revision cap (`docs/features/desktop-tauri.md:268`).
- **`C-M6-6`:** User-facing warning and recovery UX for the 512 KiB live-session body limit (currently `materializeOt` silently skips persisting).
- **`C-M6-8` (frontmatter):** Whether mirrored `.md` frontmatter (`title`/`tags`/`status`) should be editable from disk.
- **`C-M6-11`:** Narrow offline-detach race pairing a body rev with unpulled content (static code note, not yet reproduced).

---

## Module 7: Rust audio, speech to text and AI

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** 0 Critical, 0 High, 3 Medium, 5 Low. Shipped in 1 two-PR stack (`7a` → `7b`, merge `7a` first):

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Verification & before → after                                                                                                                                                                                                              |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [7a](https://github.com/niway-dev/rumik-workspace/pull/300) | `C-M7-1/5` (`AdeStore::shutdown()` wired into `RunEvent::Exit`, Linux `PR_SET_PDEATHSIG`, shared 500 ms 3-pipe deadline, Unix `waitid` reap fix), `C-M7-2` (mirror doc-path jail across write/remove/quarantine/retire/put + hidden skip in `walk`), `C-M7-4` (partials error latch), `C-M7-6` (`spawn_blocking` `dictation_set_settings` + async `rumik-audio` protocol), `C-M7-7` (orphan keychain isolation + unbound marker), `C-M7-8` (bounded single-`String` SSE line/event buffer) | `bun run verify:rust` (788 Rust tests, clippy clean), `bun run bindings` synced, desktop mirror 20/20, `bun run verify` exit 0                                                                                                             |
| [7b](https://github.com/niway-dev/rumik-workspace/pull/302) | `C-M7-3` (streaming `decode_stream` Ogg Opus decoder + per-channel streaming `Segmenter` phrase re-transcription; replaces `chunks_exact(2)` with `as_chunks::<2>()` and removes PR 7a's temporary clippy allows) — **stacked on 7a**                                                                                                                                                                                                                                                      | First phrase transcribed after **6,752 of 133,997 bytes** (was all 133,997); longest buffered phrase **16,640 of 768,000 samples/channel**; `bun run verify:rust` (802 Rust tests, 136 audio tests, clippy clean), `bun run verify` exit 0 |

### Not verified (Module 7)

- macOS execution/signing, real 4-hour audio peak RSS profiling, and live Tauri desktop UI manual run.

### Pending owner decisions (Module 7)

- **`C-M7-2` (UX):** Replacing typed mirror root path input with a native OS folder picker.
- **`C-M7-3` (product):** Supporting >4-hour audio parts and user-cancellable re-transcription.
- **`C-M7-4` (architecture):** Splitting dictation audio capture and STT inference onto separate OS threads.
- **Release `panic = "abort"`:** Prevents `catch_unwind` recovery in the dictation worker and model installer.

---

## Module 8: Auth, agents, GitHub and attachments

Audited on `ac602ee5` (`main`, 2026-12-23).

**Result.** 0 Critical, 1 High, 3 Medium, 4 Low. Shipped in 2 independent PRs:

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Verification & before → after                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [8a](https://github.com/niway-dev/rumik-workspace/pull/306) | `C-M8-1` (64-bit GitHub delivery ID precision via pre-parse quoting, `BigInt` comparison, monotonic non-regressing cursor, widened schema), `C-M8-2` (`revokeSessionsOnPasswordReset: true`), `C-M8-4` (classify secondary rate-limit 403s as retryable without degrading installation), `C-M8-5` (separate 12-attempt `rateLimitAttempts` with 5–30 s jitter, reset on webhook redelivery), `C-M8-6` (inline repo sync + truncation deletion guard >1,000 repos), `C-M8-7` (per-installation quota in daily PR refresh) | Red→Green: 14 failing tests → 102/102 passing + redelivery budget reset test; `@rumik/convex-api` 98 files / 1,532 tests, `bun run verify` exit 0                                                                                      |
| [8b](https://github.com/niway-dev/rumik-workspace/pull/305) | `C-M8-3`: return mention-neutralized merged `content` from `docs.update` (gated on `read` scope); prefer validated caller `baseContent` and compare mention labels neutrally in `mergeIntoOtSession` while restoring live labels on unchanged blocks; adopt merged body in `rumik docs push` (preserving sent `baseBodyRev`) and guard metadata-only pushes during live OT sessions                                                                                                                                      | Red→Green: live-merge stale overwrite, false `MERGE_CONFLICT`, 3 mention-asymmetry tests, and 2 metadata-only live-push tests all failed on `main` and pass after; `@rumik/convex-api` 1,526, `rumik-cli` 228, `bun run verify` exit 0 |

### Not verified (Module 8)

- Live GitHub App webhook delivery, live Resend password-reset email delivery, and live Convex deployment CLI `docs push` against an open browser editor.

### Pending owner decisions (Module 8)

- **`desktopOrigins.ts`:** Whether `http://localhost:1420` should remain a trusted origin on production deployments.
- **`C-M8-6` (>1,000 repos):** Raising/paginating the 10-page installation repository cap or validating removed repos live at `linkRepo` time (currently truncated sync keeps unseen cached rows to avoid dropping valid repos past page 10).

---

## Module 9: Web and desktop duplication

Audited on `ac602ee5` (`main`, 2026-12-23). Size inventory: web 161 files / 20,743 lines (`team-issues.tsx` 1,267, `docs-screen.tsx` 1,173); desktop 146 files / 24,898 lines (`docs-screen.tsx` 1,449, `server-session-provider.tsx` 1,417, `team-issues-screen.tsx` 1,367).

**Result.** 0 Critical, 2 High, 8 Medium, 8 Low. Shipped surgical drift fixes in 2 PRs (`9a` stacked on `5b`, `9b` independent):

| PR                                                          | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Verification & before → after                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [9a](https://github.com/niway-dev/rumik-workspace/pull/310) | `C-M9-2` (desktop `replica-view.ts` `parentIssueId` & `estimate` for parent chip and sub-issue progress), `C-M9-3` & `C-M9-18` (shared `@rumik/domain/sync` `compareSortKeys` fixing base62 `Zz < a0` / `aZ < aa` in desktop sub-issues & doc folders), `C-M9-4` (web offline guards for comments, sprints, calendar, directory/member mutations, archive/move while keeping local "Copy link" working offline), `C-M9-6` (web unsynced draft edit guard + fresh store `baseRev`), `C-M9-11` (desktop inactive comment authors show `displayName` while `@mention` & assignee pickers stay active-only) — **stacked on 5b (#298)** | Red→Green: 19 drift tests + offline "Copy link" test failed before and pass after; `bun run verify` exit 0 (`fullstack-fn-and-convex` 673, `desktop-tauri` 1,325, `@rumik/domain` 591); both app production builds exit 0                   |
| [9b](https://github.com/niway-dev/rumik-workspace/pull/307) | `C-M9-1`: 3-store issue identifier prefix search (`<issuePrefix>-<number>`) across Rust SQLite, Web SQLite, and `MemoryLocalStore` with zero schema migration and zero IPC change, plus `useReplicaRows("workspaces")` reactivity in desktop `issue-search.tsx`                                                                                                                                                                                                                                                                                                                                                                    | Red→Green: 15 parity tests (6 `infra-sync`, 6 desktop, 3 Rust) + 1 late-workspace-row UI test failed before and pass after; `cargo test` 768 lib + 3 integration (`replica` 110/110), `bun run verify` exit 0, `bun run bindings` zero diff |

### Not verified (Module 9)

- Live browser / Tauri desktop manual run; PR 9b's `cargo clippy` is clean in `replica/` while 5 pre-existing Rust 1.100 clippy lints in untouched `dictation/` files remain on `origin/main` (fixed in PRs #300/#302).

### Pending owner decisions & deferred refactors (Module 9)

- **`C-M9-5`:** Shared status picker ordering — category-first (desktop) vs pure `position` (board columns).
- **`C-M9-7`:** Adding `estimate` and activity list parity to desktop `IssuePeek`, or documenting them as web-only.
- **`C-M9-8` (post-6a follow-up):** Wiring `useDocAudience` / "Who can see this" into desktop `ShareHost` (`docs-screen.tsx`, deferred to avoid conflicting with PR 6a).
- **`C-M9-9 / 10 / 13 / 14`:** Extracting shared issue write builders, docs/notes screen model hooks, and transport hook factories into `@rumik/sync-react` after PRs 5b/5c/6a/6b merge.
- **`C-M9-15 / 16 / 17`:** Web description unload/`onLeave` rescue, minor command-menu/copy-link parity, and offline feedback copy parity.

---

## Module 10: CLI, MCP, importer, metering and CI

Audited on `ac602ee5` (`main`, 2026-12-23). Packages present: `packages/cli`, `packages/mcp`, `packages/agent-sdk`, `packages/linear-importer`, `ee/metering-worker`, `scripts/`, `.github/workflows/`.

**Result.** 0 Critical, 0 High, 8 Medium, 12 Low. Shipped in 2 independent PRs:

| PR                                                           | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Verification & before → after                                                                                                                                                                                             |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [10a](https://github.com/niway-dev/rumik-workspace/pull/308) | `C-M10-1` (MCP empty page preserves `nextCursor`), `C-M10-5` (fail-fast Linear bundle `--out` directory guard), `C-M10-9` (safe dash-leading CLI string flag normalization rejecting mistyped long `--flags`), `C-M10-11` (`agent-sdk` per-attempt Node 20.0+-compatible `AbortController` timeout), `C-M10-12/13` (`issues update` snapshot refresh tolerance & `history --since-snapshot` `activityFrom ?? rev`), `C-M10-14` (accurate MCP/CLI issue-list wording), `C-M10-16` (Linear network retry, validated timeout, full `labels`/`teams` pagination), `C-M10-17` (strict `POST /v1/invoices` `dry_run` query validation) | Red→Green: 36 + 5 new tests failed before and pass after; `rumik-cli` 229, `@rumik/linear-importer` 87, `@rumik/agent-sdk` 58, `rumik-mcp` 26, `metering-worker` 53; `bun run verify` exit 0                              |
| [10b](https://github.com/niway-dev/rumik-workspace/pull/309) | `C-M10-10` (point `rumik-cli`/`rumik-mcp` `exports` directly at `./dist/*`, drop `tsdown` `devExports: true`, pack with `npm pack` + isolated ESM `import()` check in `scripts/check-npm-pack.ts`), `C-M10-20` (split `verify` out of `id-token: write` job in `publish-npm.yml`, pin `npm@11.19.0`, check `npm view` stdout, validate `DIST_TAG`)                                                                                                                                                                                                                                                                               | Red→Green: `check-npm-pack` exited `1` on `./src` exports → exits `0` on both packages (including clean export), `check-npm-pack.test.ts` 7/9 → 9/9; `test:scripts` 238/238, `bun run verify` exit 0, `actionlint` exit 0 |

### Not verified (Module 10)

- Live Linear API workspace, live Cloudflare Worker D1 deployment, and live GitHub Actions `publish-npm.yml` run.

### Pending owner decisions (Module 10)

- **`C-M10-2` (post-8b follow-up):** Tracking `doc.rev` in the CLI checkout manifest and `operationId` seed to prevent `A → B → A → B` metadata-toggle replay (deferred to avoid overlapping PR 8b's `push.ts`).
- **`C-M10-3`:** Precedence between `RUMIK_URL`/`RUMIK_API_KEY` env vars and explicit `--profile` / `RUMIK_PROFILE`, plus rejecting mixed env/profile credentials.
- **`C-M10-4`:** Passing `includeArchived: true` on Linear import under `--include-closed` (requires live Linear API verification & product call).
- **`C-M10-6 / C-M10-7`:** Warming the Turbo cache on `main` pushes and sharding/tuning `verify` concurrency (observed 468 s `verify` with 394 s in tests and occasional `syncProvider.test.tsx` 4-vCPU contention timeouts).
- **`C-M10-8`:** Moving `ee/metering-worker` pricing weights and reconciliation thresholds to a private repo (or revising the decision in `docs/features/usage-metering.md`).
- **`C-M10-15 / 18 / 19`:** Paginating CLI/MCP comments (contract change), adding `notes`/`noteBodies`/`changesets`/`changesetOps` to the two-sided storage census, and deciding D1 metering retention/paging past 4,000–5,000 rows.
