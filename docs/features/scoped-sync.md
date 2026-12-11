---
title: Scoped sync
description: The scoped feed - the server functions (heads, pull, bootstrap, fetchRoot, the issue move) and the client sync engine that follows them
lastVerified: 2026-12-10
paths:
  - packages/convex-api/convex/sync.ts
  - packages/convex-api/convex/model/sync.ts
  - packages/convex-api/convex/lib/rootKinds.ts
  - packages/convex-api/convex/lib/guard.ts
  - packages/domain/src/repositories/local-store.repository.ts
  - packages/domain/src/repositories/sync-transport.repository.ts
  - packages/application/src/sync/engine.ts
  - packages/application/src/sync/apply.ts
  - packages/infra-sync/src/memory-local-store.ts
  - packages/infra-sync/src/convex-transport.ts
---

# Scoped sync

Every write appends an operation to the log of one scope (`ws`, `user:<memberId>` or `team:<id>`). A client keeps a cursor per scope and asks the server for what is new. This page covers the server read functions and the one write that moves an issue between teams, and the client sync engine that follows them. The engine and its two adapters exist as packages, but no app uses them yet: the web screens (and the desktop replica) wire them in later layers.

## How it works

- **`syncHeads`** returns the caller's warm scopes with each scope's current `seq`. Warm means `ws`, the caller's own `user:<memberId>` and `team:<id>` for the teams the caller belongs to. An admin reads every team but is warm only in the teams they joined.
- **`syncPull`** takes the client's access version and a cursor per scope. If the access version is stale, or a cursor names a scope that is not warm, the answer is `reconcile` and no operation is returned. Otherwise it answers `ok` with at most 200 operations per scope, a `hasMore` flag per scope and `needsBootstrap` for warm scopes the client has no cursor for. A cursor ahead of the scope counts as current.
- **`bootstrapScope`** pages the rows of one warm scope table by table (`BOOTSTRAP_TABLES[kind]`), 200 rows per page, through the `by_ws_scope` index. Every page returns `startSeq`, the scope's `seq` when that page was read; the client keeps the first page's. `next` is null only after the last table. A scope that is not warm answers `ACCESS_LOST`; a bad `tableIndex` or cursor answers `VALIDATION`.
- **`fetchRoot`** answers `gone` when the row no longer exists in a scope the caller reads, or `ok` with the row and the scope's `asOfSeq`.
- **`changeRootScope`** moves an issue to another team: it writes an `exit` operation in the old scope and an `enter` operation in the new one, both with `fromScopeKey` and the same `rootRev`. It keeps what fits (status of the same category, assignee who is a member of the destination, labels in `ws` or the destination, project and parent in the destination) and clears the rest.
- **What never rides the feed**: `_id`, `_creationTime`, `lease.tokenHash`, and a member's `email` and `userId` (`toLogicalRow`). Every `create` operation logs the full logical row so a client can build the row from the log alone.

### The client engine

`createSyncEngine` (`@rumik/application/sync`) runs the same logic over two ports that live in `@rumik/domain/repositories`: `ILocalStore` (the replica: rows, cursors, outbox, rejected list, pending hydration) and `ISyncTransport` (the four feed calls, `call` for mutations, `isOnline`, `watchHeads`). `@rumik/infra-sync` implements them: `MemoryLocalStore` and `createConvexSyncTransport`. A round runs these steps in order:

1. **Pull** with the stored access version and cursors. On `reconcile`, every local scope the server no longer lists is purged (rows, cursor, pending hydration), and its queued writes move to the rejected list with `ACCESS_LOST` and their args, before anything is pushed. A pull that answers `ok` only moves cursors; the access state changes only through `reconcile`.
2. **Bootstrap** each listed scope that has no cursor, page by page, one atomic batch per page. The first page's `startSeq` becomes the cursor with the last page.
3. **Push** the outbox in order. A rejecting server code moves the item to the rejected list (its text survives); `OFFLINE`, `UNAUTHENTICATED` and `MEMBER_REVOKED` leave it queued; `INTERNAL` and `ACCESS_LOST` leave it queued too, but the third failure of the same item rejects it.
4. **Apply** the pulled operations per scope in `seq` order with the pure rules in `apply.ts`: a root row is only replaced by a higher `rev`, a `null` patch value clears a field (on `create` and `enter` it is left out), a root update also takes `rev` and `updatedAt` from the operation, because the server's patch carries neither, an `exit` deletes the row only if it is still in the old scope, an update for a row the client lacks queues a hydration (a child row, such as a changeset op, is also kept, without its root's `opCount`), and an unknown entity kind only advances the cursor.
5. **Hydrate** pending roots with `fetchRoot`: `gone` deletes the local row, `ok` upserts it unless a newer one arrived or its scope is not one the client holds (an admin's `fetchRoot` reads every team).

A `syncOnce` repeats up to five passes while a scope reports `hasMore`, the outbox shrank, or a scope was just bootstrapped. After the fifth pass with `hasMore` still true it returns in state `syncing` and the next trigger continues from the stored cursors.

## Decisions

- **Reconcile is answered before any operation**: a stale access version or a non-warm cursor returns `reconcile` and nothing else, and `ACCESS_LOST` never names the scope it hides. _Rejected:_ returning the allowed scopes' operations next to a reconcile flag (a client could apply ops it should have dropped). _Reopen when:_ reconcile becomes a measurable cost for large workspaces.
- **The client keeps the first page's `startSeq` and skips operations by `rootRev`**: a bootstrap spans several queries, so rows can change between pages; replaying the log from `startSeq` and skipping any operation whose `rootRev` the row already has converges without a snapshot. _Rejected:_ one read of the whole scope (exceeds the read limit). _Reopen when:_ a scope is small enough to read in one query.
- **`exit` is delivered in the old scope and `enter` in the new one, both with `fromScopeKey`**: each scope's log stays self-contained, and a reader of only one side still learns the row left or arrived. _Rejected:_ one `move` operation in a single scope (a reader of the other scope would never see it). _Reopen when:_ scopes stop being the unit of access.
- **An admin's non-member teams are readable but not warm**: warm scopes are the ones synced into the local database, and an admin who is in 40 teams should not download them all. _Rejected:_ every team warm for admins. _Reopen when:_ an admin screen needs offline access to a team the admin has not joined.
- **A member's `email` and `userId` never ride the feed**: the feed reaches every reader of a scope, and the identity link is private to the server. _Rejected:_ stripping on the client (the data would already have left). _Reopen when:_ a screen shows a teammate's email and the owner approves the exposure.
- **No log retention yet, so cursors never expire**: a client that was offline for months still pulls from its cursor. _Rejected:_ a retention window now (it needs a full-bootstrap fallback no client implements). _Reopen when:_ the operations table grows past what the owner wants to store.
- **`changeRootScope` checks write access on both scopes itself**: row-level rules would also refuse the patch, but only after the lookups, and with a generic message. _Rejected:_ relying on the guard alone (the error would not name the cause, and a later change to the rules would silently open the move). _Reopen when:_ the guard reports which rule refused.
- **A move clears a `ws` project and a parent outside the destination**: the plan's contract says a project or parent whose scope differs from the destination is cleared, so a `ws` project goes too, and `enter` carries `null` for it. _Rejected:_ keeping a `ws` project (issue writes allow one in any team, so this is arguable). _Reopen when:_ a user loses a workspace project by moving an issue and asks for it back.
- **The engine and the store ports sit in `domain`/`application`, the adapters in `infra-sync`**: web and desktop must run one sync logic over different storage, so the ports are pure types in `@rumik/domain/repositories` and `TransportError` replaces Convex errors at the edge, which keeps `convex` out of both inner layers. _Rejected:_ the engine inside each app (two copies would disagree on exactly the cases that lose data). _Reopen when:_ a client needs behavior the two ports cannot express.
- **Purge before push, decided by a `reconcile` reply**: the engine learns it lost a scope only from `reconcile`, so the purge set is every scope it can see locally (access state, cursors, rows, outbox) minus the reply, which also catches rows left by an interrupted bootstrap. _Rejected:_ purging on a failed push (the user's text would already have been sent or lost without being kept). _Reopen when:_ the server can tell a client which single scope it lost.
- **A fresh bootstrap triggers another pass**: operations between the bootstrap's `startSeq` and now would otherwise wait for the next head change. This extends the rule "repeat while `hasMore` or the outbox shrank". _Rejected:_ waiting for the next trigger (a new device would show stale data until something else changed). _Reopen when:_ bootstrap pages return the ops that followed them.
- **`MemoryLocalStore` repeats the title fold instead of importing it**: `infra-sync` may not import `application`, so the fold of `titleWords` is written twice, and the store contract suite checks the shared Latin cases on the store side. _Rejected:_ moving `titleWords` into `domain` (the plan places it in `application`). _Reopen when:_ a third store needs the fold.
- **The transport is built for one workspace**: `createConvexSyncTransport(client, workspaceId)` adds `workspaceId` to every feed query and to the heads watch, because every guarded function validates it, and a read on a closed socket fails with `OFFLINE` instead of waiting for a reconnect. _Rejected:_ taking the workspace per call (the engine and its ports would carry a server detail). _Reopen when:_ one engine has to serve two workspaces at once.
- **A changeset op arrives as an `update` and is kept as a row**: `appendChangesetOp` logs the new op row as `update` of the changeset, so `applyOp` upserts a child row it lacks (when the patch has an `id`), drops the root's `opCount` from it, and still hydrates the root for its new `rev` and counters. _Rejected:_ asking the server to log `create` (it changes a shipped feed that other clients read). _Reopen when:_ the server logs child rows as `create`.
- **`ACCESS_LOST` on push retries twice at once, then reports the error**: the failing item counts an attempt (rejected at the third, like `INTERNAL`), the access version goes to 0 so the next pull reconciles, and the engine runs that next round immediately, at most twice per `syncOnce`; after that it ends in `error` with `ACCESS_LOST` instead of staying `syncing`. _Rejected:_ waiting for a head change (an access change that was already seen would leave the engine stuck). _Reopen when:_ the server sends a signal that survives the retry window.
