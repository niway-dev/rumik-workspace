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
| 2   | Local SQLite and its migrations (`src-tauri/src/replica`, `infra-sync/web-sqlite`, `replica-v*.sql`) | Transactions, indexes, locks, web and desktop parity, an interrupted migration | In progress                                                                                                                                                                                                                                                          |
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
`fd0b8990`.

| Scenario                        | Store calls (before → after) | Commits (before → after) | Desktop ms (before → after) | Web ms (before → after)     |
| ------------------------------- | ---------------------------- | ------------------------ | --------------------------- | --------------------------- |
| A catch up 500 operations       | 1,033 → 38                   | 501 → 1                  | 415–1,079 → 16–23           | 1,353–2,222 → 19–39         |
| B push 100 queued writes        | 324 → 223                    | 101 → 101                | 69–117 → 60–104             | 229–397 → 198–354           |
| C idle round, body prefetch on  | 10,016 → 15                  | 1 → 1                    | 41–104 → 3                  | not used → not used         |
| C idle round, body prefetch off | 15 → 14                      | 1 → 1                    | 2 → 1–2                     | not measured → not measured |
| E catch up 1,500 operations     | not recorded → 98            | not recorded → 1         | not recorded → 36–87        | not run → not run           |

- Scenario D (issue list held, the 300 ms settle is inside its time): the reader makes 0 reads
  during the idle round after the initial acquire, against 2 before, because stores now report
  changed tables and the desktop wires them through `readerEngineOf`; total store calls are 14,
  commits 1, and time is 310–313 ms.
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
