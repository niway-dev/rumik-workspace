# Code audit by module

Working document that tracks one audit of the whole repository, one module at a time. Fixes ship in
their own pull requests; the last one deletes this file, and lasting decisions move to the
`## Decisions` section of the feature doc that owns them.

Audited commit: `fd0b8990` (`main`, 2026-12-21).

## Progress

| #   | Module                                                                                               | What to look at                                                                | Status                                                                                                                                                                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Sync engine (`packages/application/src/sync`, `packages/sync-react`)                                 | Batching, re-reads, retries, lost or stale data                                | Fixes in review, one stack: [1a](https://github.com/niway-dev/rumik-workspace/pull/271), [1b](https://github.com/niway-dev/rumik-workspace/pull/275), [1c](https://github.com/niway-dev/rumik-workspace/pull/278), [1d](https://github.com/niway-dev/rumik-workspace/pull/281) |
| 2   | Local SQLite and its migrations (`src-tauri/src/replica`, `infra-sync/web-sqlite`, `replica-v*.sql`) | Transactions, indexes, locks, web and desktop parity, an interrupted migration | Not started                                                                                                                                                                                                                                                                    |
| 3   | Convex reads and authorization (`convex/lib/guard.ts`, `policy.ts`, `model/`)                        | Unbounded reads, indexes, write conflicts                                      | Not started                                                                                                                                                                                                                                                                    |
| 4   | Convex schema, migrations and crons                                                                  | Existing data on deploy, retention, batched jobs                               | Not started                                                                                                                                                                                                                                                                    |
| 5   | Rendering and bundle (web, desktop, `web-ui`)                                                        | Long lists, re-renders, first load                                             | Not started                                                                                                                                                                                                                                                                    |
| 6   | Editor and documents (`sync-react/src/ot`, `markdown`, the `web-ui` editor)                          | Collaboration, text loss, large documents                                      | Not started                                                                                                                                                                                                                                                                    |
| 7   | Rust: audio, speech to text, AI                                                                      | Threads, orphan processes, cancellation, `unsafe`                              | Not started                                                                                                                                                                                                                                                                    |
| 8   | Auth, agents, GitHub, attachments                                                                    | Permissions, retries, idempotency, limits                                      | Waits for the open workspaces work                                                                                                                                                                                                                                             |
| 9   | Web and desktop duplication                                                                          | Repeated logic, very large screens                                             | Not started                                                                                                                                                                                                                                                                    |
| 10  | CLI, MCP, importer, metering, CI                                                                     | Contracts, errors, D1, `verify` time                                           | Not started                                                                                                                                                                                                                                                                    |

Each module goes through the same steps: measure, audit, agree with the owner on what to fix, fix in
small pull requests, and measure again with the same script.

## Module 1: sync engine

**Result.** The apply rules, the purge order and the outbox idempotency are sound and well tested. The
problems are around them: five ways the screen can show wrong or old data, and four costs that grow
with the size of the workspace.

"Reproduced" means a script drove the real engine into the case at the audited commit. "Read" means it
follows from the code and was not run. Only the benchmark is committed: each fix brings its
reproduction as a failing test first.

### Correctness

#### S1. A rejected edit stays on screen as if it had been saved (high, reproduced)

`write()` stores the optimistic row, and `push()` moves a refused item to the rejected list, but
nothing restores the row (`engine.ts`, `push`). Title "server", edited to "mine", refused with
`FORBIDDEN`: after dismissing the rejection and syncing again the replica still says "mine", and no
`fetchRoot` is made. The feed never repairs it, because the server's row did not change. A refused
create leaves a ghost `DRAFT` row in the same way. `useRejected` only cleans private drafts
(`changesets`, `changesetOps`).

_Fix:_ on reject, re-read the root from the server and replace the local row even at the same `rev`;
delete it when the answer is `gone`. Other queued edits of the same row must be laid over it again, and
an outbox item needs to name its root, which today it does only inside `args`.

#### S2. A failed push throws away the operations already pulled (high, reproduced)

A pass pulls, pushes, then applies. When the push ends the round (`RATE_LIMITED`, `INTERNAL`, ...),
`applyPulled` never runs. While one queued write keeps failing, the member stops seeing their
teammates' changes, and every retry downloads the same page again.

_Fix:_ apply what was pulled, then report the push error. The purge still happens before the push, so
the recorded "purge before push" decision holds.

#### S3. A client more than 1,000 operations behind stops half way (high, reproduced)

One `syncOnce` makes at most 5 passes of 200 operations per scope, then waits for "the next trigger".
The heads query only fires on a new change, so in a quiet workspace there is none. With 1,500 pending
operations the engine stops at 1,000 in state `syncing`.

_Fix:_ schedule the next round while `hasMore` is true. This changes behaviour that
`docs/features/scoped-sync.md` describes and the test "stops after five rounds with state syncing"
fixes in place.

#### S4. An `INTERNAL` error is never retried (medium, reproduced)

Only `RATE_LIMITED`, `MIGRATING` and `SERVICE_UNAVAILABLE` schedule a retry. The transport turns any
error that is not a `ConvexError` into `INTERNAL`, a transient server failure included. The engine then
stays in "Sync error" with the write queued until some other event happens: 1 pull in 3.5 s, against 3
for `SERVICE_UNAVAILABLE`.

_Fix:_ retry `INTERNAL` with the same backoff. The cap of three attempts per item must then not reject
a good write during a short outage.

#### S5. An edit made while operations are applied can disappear from the screen (medium, reproduced)

`applyPulled` reads the row, computes, then writes it, in separate store calls. An optimistic write
between the read and the write is overwritten. The edit is safe in the outbox and returns once it is
pushed, so this is a visible revert, not a loss. **It constrains S6:** a naive batch reads 200 rows
first and makes this window 200 times wider.

### Performance

Measured by [`bench-sync-engine.ts`](../../packages/sync-react/scripts/bench-sync-engine.ts): 5,000
issues, an NVMe disk on Linux, no network. The call counts are exact. The times leave out Tauri IPC,
`postMessage` and OPFS, so they are a floor
for the apps. They are the range of three runs (two for the probe) and vary by up to 2.6 times:
compare counts first, and times only within one run.

| Scenario                                    | Store calls | Commits | Desktop pragmas | Web pragmas       |
| ------------------------------------------- | ----------- | ------- | --------------- | ----------------- |
| Catch up 500 operations                     | 1,033       | 501     | 415 to 1,079 ms | 1,353 to 2,222 ms |
| The same, one transaction per page (probe)  | not counted | 3       | 25 to 29 ms     | 33 to 42 ms       |
| Push 100 queued writes                      | 324         | 101     | 69 to 117 ms    | 229 to 397 ms     |
| Round with nothing to do, body prefetch on  | 10,016      | 1       | 41 to 104 ms    | not used          |
| Round with nothing to do, body prefetch off | 15          | 1       | 2 ms            | not measured      |

#### S6. One transaction per pulled operation (high, reproduced)

`applyPulled` makes one `getRow` and one `applyBatch` per operation, and each commit waits for the
disk. A probe that ran the same rules with one transaction per page took at most 29 ms on the desktop
pragmas and 42 ms on the web ones, at least 14 and 32 times less than the fastest full run.

_Fix:_ a store method that applies a page of operations and its cursor atomically, reading the current
rows inside the transaction, which also closes S5. The rules in `apply.ts` are TypeScript and the
desktop store is Rust, so the pure rules must not be written twice. One option is for the engine to
send each row's expected value and recompute the rows that changed.

#### S7. The body prefetch scans every issue on every pass (high, reproduced)

Desktop only (`prefetchBodies: true`). For each issue it asks for the child head and then the body, even
when every body is stored: 10,001 of the 10,016 calls of an idle round. `getRow("bodies")` also loads
the whole body only to see whether it exists.

_Fix:_ one store query that returns the 20 newest issues with a missing body.

#### S8. The desktop re-reads everything on every engine event (high, reproduced)

The web engine tells `ReplicaReader` which tables changed (`subscribeTables`, from its coordinator). The
desktop provider passes the bare engine, so every status change re-reads every held key. With the issue
list held, a round with nothing new reads it twice, and pushing 100 writes reads it about 100 times.
One read of 5,000 issues is 2 MB of JSON and about 20 ms before IPC, and the desktop shell, the tabs
provider and the open screen hold lists of their own.

_Fix:_ report changed tables from the desktop store, reusing `tablesChangedBy` and `ChangeCoalescer`.
This is the smallest change with the widest effect.

#### S9. Counting the outbox reads all of it (medium, reproduced)

`refreshCounts` lists the whole outbox and the rejected list, arguments included, after every pushed
item, so the work of a push grows with the square of the queue.

_Fix:_ count in SQL, or keep the count in the engine.

### Smaller points

- **Reconcile reads the replica to learn its scopes** (read). It lists every row of every table only to
  collect `scopeKey`. A `SELECT DISTINCT scope_key` does it. Rare, so low.
- **A body the server answers as `null` is asked for again on every pass** (reproduced). Twenty such
  issues at the top of the list fill the whole prefetch quota. It needs a child head with no readable
  body, so low.
- **`JSON.stringify` decides whether a list changed** (read). About 4 to 5 ms per 5,000 issues. S8
  removes most of these comparisons, so revisit it after that.

### Proposed fixes, in order

| PR  | Contents           | Why this order                                                             |
| --- | ------------------ | -------------------------------------------------------------------------- |
| 1a  | S2, S3, S4         | Small changes inside `engine.ts` that stop old data from staying on screen |
| 1b  | S8, S7, S9         | Largest gain on the desktop for the least risk                             |
| 1c  | S6 and S5 together | Changes the store contract in web and Rust; 1d writes through it           |
| 1d  | S1                 | TypeScript only once 1c is in                                              |

1c and 1d are designed in
[sync rejections and batched apply](../specs/2026-12-21-sync-rejections-and-batches-design.md). Neither
needs a local database migration.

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
