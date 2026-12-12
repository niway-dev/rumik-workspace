# Plan: persistent web outbox (parity layer 5, standalone PR)

Working document. The PR links it; the PR's last commit deletes it. Tracker: NIW2-958.
Source: layer 5 and decisions 3 and 4 of the web/desktop parity spec (it lives on
`feat/parity-1-remove-todo-starter`, not on `main`, and layer 4 of that stack deletes it).

## Goal

A web reload (with network) keeps the queued edits: the outbox, the rejected list and the
optimistic rows of queued writes survive in IndexedDB. The web stays reliable but **not offline**:
rows bootstrap again on load, and opening the web without network is out of scope (no service
worker). A full offline replica is issue 43.

## Changes to the spec's layer 5

- **AC22** becomes: after a reload with network, queued edits are restored, counted by the footer
  and pushed; edits queued offline survive closing the tab and come back on the next load with
  network.
- **AC26** also records "web reliable, not offline" with issue 43 as the reopen path.
- **AC27** does not apply: the spec file is not on `main`.

## Design

`IndexedDbLocalStore extends MemoryLocalStore` in `@rumik/infra-sync` (rows stay in memory):

- One IndexedDB record per tab, keyed `[deploymentUrl, userId, workspaceId, tabId]`, holding
  `{ outbox, rejected, optimistic }` (`optimistic` maps an `operationId` to its row). Each mutating
  call writes the whole record in one transaction; an empty record is deleted.
- The tab holds a Web Lock named after its key for its lifetime (`close()` releases it).
- `adoptOrphans()` lists the records of the same profile, and for each one whose lock is free
  (`ifAvailable`) merges it into this tab's record and deletes it in one transaction. It runs at
  `open()` and again on `online` / `visibilitychange` (a reloaded tab's old lock may release late).
  Merge dedupes by `operationId`; the server's `operationId` replay covers a re-push.
- An item that leaves the outbox (`removeOutbox`, `reject`, `purgeScope`) drops its stored
  optimistic row. Restored optimistic rows are applied oldest item first, then bootstrap
  overwrites them as the server answers.
- `clear()` (sign-out) deletes every record of the deployment and user, all workspaces and tabs.
- A failing IndexedDB write is reported through `onPersistError` and the in-memory store keeps
  working (the tab then behaves as before this PR). Missing IndexedDB or Web Locks: the provider
  falls back to `MemoryLocalStore`.
- Ports `indexedDB` and `locks` are injectable so tests run two "tabs" over one fake IndexedDB.

Wiring: `SyncProvider` opens the store (needs the session user id and `VITE_CONVEX_URL`), renders
the engine once it is ready, adopts again on `online` / `visibilitychange` then calls `syncOnce`,
and closes the store on unmount. The sign-out warning stays (sign-out deletes the queue); only its
comment changes.

## Steps (test first)

1. `fake-indexeddb` dev dependency in `@rumik/infra-sync`; adapter tests: `runLocalStoreContract`,
   persistence across a reopen, adoption, two tabs never push one item, key isolation (AC24),
   optimistic-row cleanup (AC25), sign-out delete, persistence failure degrades.
2. The adapter, until green.
3. `SyncProvider` wiring and its test; update the footer warning copy and its test.
4. Docs: `docs/features/scoped-sync.md` (AC26) and the `web` bullets that say "in memory".
5. `bun run verify`, one verifier review (Neon, high), fix, open the PR, link and watch it.
