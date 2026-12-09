# 15 — Sync engine and adapters

Priority `P0` · Depends on `14` · Branch `feat/sync-engine` · Spec layer 3b

## Problem

Web and desktop must run the same sync logic over different storage (spec §4: purge lost scopes
first, bootstrap new ones, push the outbox, apply ops in order, hydrate unknown roots). Writing it
twice would let the clients disagree on exactly the cases that lose data.

Verified on `92f921b` plus issue 14:

- Ports live in `@rumik/domain` (`packages/domain/src/repositories/index.ts:1`); `@rumik/application`
  exports only `./src/todos/index.ts` (`packages/application/package.json:20-29`, entry `todos`), and
  `@rumik/domain` is a devDependency there (`:43`; type-only imports today).
- Issue 14: `syncHeads`, `syncPull`, `bootstrapScope`, `fetchRoot`, `FeedOp`, `rootRev`; create and
  enter ops carry the full logical row in `patch`.

## Scope

In scope: the `ILocalStore` and `ISyncTransport` ports, `createSyncEngine`, the new package
`@rumik/infra-sync` (`MemoryLocalStore`, `createConvexSyncTransport`), tests.

Out of scope: wiring the web (17) or desktop (18–19); child pointers and bodies (16 extends the
port); web IndexedDB; conflict merge UI.

## Design

| Action | Path                                                                                                                                                                                    | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/domain/src/repositories/local-store.repository.ts`                                                                                                                            | `ILocalStore` and its types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Create | `packages/domain/src/repositories/sync-transport.repository.ts`                                                                                                                         | `ISyncTransport`, `TransportError` and the result types (contract below). A port, so it lives in `domain` next to `ILocalStore`: `@rumik/infra-sync` implements it and imports only `@rumik/domain` (outcome N7)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `packages/domain/src/repositories/index.ts`                                                                                                                                             | Export both files                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Create | `packages/application/src/sync/{engine,apply,entity-tables,title-words,index}.ts`                                                                                                       | Engine. `index.ts` re-exports the transport types from `@rumik/domain` (below) for convenience, plus `createSyncEngine`, `SyncEngine`, `SyncStatus` and `titleWords`. `title-words.ts` exports `titleWords(text: string): string[]` (the fold below; re-exported from `index.ts`, so issue 18's parity fixture reuses its expected outputs). `entity-tables.ts` exports `ENTITY_TABLES: Record<string, string>` with exactly these entries: `workspace: "workspaces"`, `member: "members"`, `team: "teams"`, `teamMember: "teamMembers"`, `externalIdentity: "externalIdentities"`, `status: "statuses"`, `label: "labels"`, `project: "projects"`, `issue: "issues"`, `changeset: "changesets"` (one per `ROOT_KINDS` entry, issue 14) and `changesetOp: "changesetOps"`                                                                                                                                                                                           |
| Modify | `packages/application/package.json`, `tsdown.config.ts`                                                                                                                                 | Export `./sync`. tsdown names a lone entry `.`, but with two entries it names each `./<entry>`: keep the bare `@rumik/application` import (desktop, web) working by renaming the entry `todos` to `index`: `entry: { index: "src/todos/index.ts", sync: "src/sync/index.ts" }`. Move `@rumik/domain` from `devDependencies` to `dependencies` (`workspace:*`): the engine imports `newLogicalId` from `@rumik/domain/scope` at runtime, and a devDependency would be bundled into `dist`. `packages/application` already has a `vitest.config.ts` (`ls` confirms), so it needs none. The only reference to `dist/todos` in the repo (grep, excluding `node_modules`, `dist`, `docs/plans`) is `packages/application/package.json:17-19,26` itself, which this change rewrites; no other importer. Expected `package.json` result below; a difference (compared as JSON, key order ignored) is a Stop                                                                |
| Create | `packages/application/src/sync/__tests__/{syncEngine.test.ts,exitEnterOrder.test.ts,titleWords.test.ts,titleWords.fixture.json}`                                                        | Tests. `titleWords.fixture.json` is the shared fixture issue 18 reuses; `titleWords.test.ts` asserts `titleWords` against it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create | `packages/infra-sync/` (`package.json` name `@rumik/infra-sync`, `tsdown.config.ts`, `tsconfig.json`, `vitest.config.ts`, `src/{memory-local-store,convex-transport,testing,index}.ts`) | Adapters. Copy the shape of `application`'s `package.json`, `tsdown.config.ts`, `tsconfig.json` and `vitest.config.ts`. Exports `.` and `./testing`; tsdown entry `{ index: "src/index.ts", testing: "src/testing.ts" }`. The `exports: { devExports: true }` option (`packages/application/tsdown.config.ts:6-8`) rewrites `exports` on build: run the build and commit what it writes; the JSON below is the expected result (compared as JSON, key order ignored; a difference is a Stop). Dependencies: `convex` (`catalog:`) and `@rumik/domain`. Its only workspace dependency is `@rumik/domain`, never `@rumik/application` (outcome N7: the ports it implements live in `domain`); third-party packages are allowed (issue 17 adds `fractional-indexing`); devDependencies as `application` plus `vitest` (`testing.ts` imports it). Not `@rumik/convex-api`: the transport builds references with `makeFunctionReference`, so it needs no generated `api` |
| Modify | `packages/convex-api/package.json`                                                                                                                                                      | devDependency `@rumik/application: workspace:*` (for the test below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/convex-api/tests/entityTables.test.ts`                                                                                                                                        | `entityTables matches ROOT_KINDS`: imports `ENTITY_TABLES` from `@rumik/application/sync` and `ROOT_KINDS` from `../convex/lib/rootKinds`; every `ROOT_KINDS` key maps to the same `table`; the only extra key is `changesetOp`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Create | `packages/infra-sync/src/__tests__/memoryLocalStore.test.ts`                                                                                                                            | Store contract suite: `runLocalStoreContract(make: () => Promise<ILocalStore>)` lives in `packages/infra-sync/src/testing.ts` (exported from `./testing`, i.e. `@rumik/infra-sync/testing`; issue 18 reuses it); it calls `make()` once per test for a fresh store. The test passes `async () => new MemoryLocalStore()` (no constructor arguments)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

`packages/infra-sync/package.json` entry points:

```json
"main": "./dist/index.mjs", "module": "./dist/index.mjs", "types": "./dist/index.d.mts",
"exports": { ".": "./src/index.ts", "./testing": "./src/testing.ts", "./package.json": "./package.json" },
"publishConfig": { "exports": { ".": "./dist/index.mjs", "./testing": "./dist/testing.mjs", "./package.json": "./package.json" } }
```

`packages/application/package.json` after the build (`main`, `module`, `types` become `./dist/index.mjs`, `./dist/index.mjs`, `./dist/index.d.mts`):

```json
"exports": { ".": "./src/todos/index.ts", "./sync": "./src/sync/index.ts", "./package.json": "./package.json" },
"publishConfig": { "exports": { ".": "./dist/index.mjs", "./sync": "./dist/sync.mjs", "./package.json": "./package.json" } }
```

```ts
// domain: local-store.repository.ts
export type LocalRow = { table: string; id: string; scopeKey: string; rev: number; data: Record<string, unknown> };
export type OutboxItem = { operationId: string; fn: string; args: Record<string, unknown>; scopeKey: string; createdAt: number; attempts: number };  // `write` builds the item with `attempts: 0`; the store saves it as given
export type RejectedItem = OutboxItem & { code: string; message: string; rejectedAt: number };
export type AccessState = { accessVersion: number; scopes: string[] };
export type LocalBatch = { upserts: LocalRow[]; deletes: { table: string; id: string }[];
  cursor?: { scopeKey: string; seq: number }; hydrate?: { rootKind: string; rootId: string; scopeKey: string }[];
  hydrated?: { rootKind: string; rootId: string }[] };
export interface ILocalStore {
  getAccessState(): Promise<AccessState | null>;
  setAccessState(state: AccessState): Promise<void>;
  getCursors(): Promise<Record<string, number>>;
  applyBatch(batch: LocalBatch): Promise<void>;                 // atomic
  purgeScope(scopeKey: string, rejectedAt: number): Promise<void>; // atomic: rows, cursor, pending hydration and child heads (issue 16) of the scope deleted, outbox items of the scope moved to rejected with code ACCESS_LOST and message "You lost access to this scope."
  getRow(table: string, id: string): Promise<LocalRow | null>;   // null for a missing row
  listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]>;   // no filter: every row of the table
  searchIssues(text: string): Promise<LocalRow[]>;                // query words are prefixes of `data.title` words; archived excluded; `updatedAt` DESC, `id` ASC; max 50
  enqueue(item: OutboxItem, optimistic?: LocalRow): Promise<void>; // atomic: outbox insert and optimistic row upsert in one transaction, both or neither; the optimistic row is written to `optimistic.table`
  listOutbox(): Promise<OutboxItem[]>;                            // createdAt order
  removeOutbox(operationId: string): Promise<void>;
  bumpAttempts(operationId: string): Promise<number>;             // adds 1 to `attempts` of the item, returns the new count
  reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void>;
  listRejected(): Promise<RejectedItem[]>;
  dismissRejected(operationId: string): Promise<void>;
  listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]>;
  clear(): Promise<void>;                                         // sign-out: empties everything, outbox and rejected included
}

// domain/repositories/sync-transport.repository.ts — result types copy the issue 14 contract (`Actor`, `OperationKind` from @rumik/domain/scope, issue 01)
export type FeedOp = { seq: number; operationId: string; kind: OperationKind; scopeKey: string;
  fromScopeKey?: string; rootKind: string; rootId: string; entityKind: string; entityId: string;
  patch: Record<string, unknown>; rootRev: number;   // issue 14: root ops carry the root's new rev, child ops its current rev
  actor: Actor; createdAt: number };
export type SyncPullResult =
  | { kind: "reconcile"; accessVersion: number; scopes: string[] }
  | { kind: "ok"; accessVersion: number;
      scopes: { scopeKey: string; ops: FeedOp[]; hasMore: boolean; needsBootstrap?: true }[] };
export type SyncHeadsResult = { accessVersion: number; heads: Record<string, number> };   // issue 14 `syncHeads`
export type BootstrapPage = { tableIndex: number; cursor: string | null };
export type BootstrapResult = { startSeq: number; rows: { table: string; row: Record<string, unknown> }[]; next: BootstrapPage | null };
export type FetchRootResult = { kind: "gone" } | { kind: "ok"; asOfSeq: number; row: Record<string, unknown> };
// Every transport call throws TransportError, so neither `domain` nor `application` imports convex.
export class TransportError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "TransportError"; }
}
export interface ISyncTransport {
  pull(args: { clientAccessVersion: number; cursors: Record<string, number> }): Promise<SyncPullResult>;
  bootstrap(args: { scopeKey: string; page?: BootstrapPage }): Promise<BootstrapResult>;
  fetchRoot(args: { rootKind: string; rootId: string }): Promise<FetchRootResult>;
  call(fn: string, args: Record<string, unknown>): Promise<unknown>;   // the mutation's value
  isOnline(): boolean;
  watchHeads(onChange: () => void): () => void;
}

// application/sync/engine.ts
export type SyncStatus = { state: "idle" | "syncing" | "offline" | "error"; pending: number; rejected: number; skippedOps: number; lastSyncedAt: number | null;
  errorCode?: string };  // set whenever state becomes `error`, cleared (`undefined`) at the end of a round with no error: the TransportError code (UNAUTHENTICATED, INTERNAL, ...); `ErrorCode` lives in convex-api, which `application` cannot import
export function createSyncEngine(deps: { store: ILocalStore; transport: ISyncTransport; now: () => number }): {
  syncOnce(): Promise<void>;
  start(): void;           // calls `transport.watchHeads` (it fires once at start only when a heads result is already cached; otherwise the first server update is the first fire) and keeps its unsubscribe; each fire -> syncOnce; one round in flight, a request during a round schedules exactly one more
  stop(): void;            // calls that unsubscribe
  write(input: { fn: string; args: Record<string, unknown>; scopeKey: string; optimistic?: LocalRow }): Promise<void>;
  dismissRejected(operationId: string): Promise<void>;   // `store.dismissRejected`, then refresh `rejected` and notify subscribers
  getStatus(): SyncStatus;
  subscribe(listener: () => void): () => void;   // fires after every store mutation made through the engine and after every status change; direct store calls from tests do not fire it
};
export type SyncEngine = ReturnType<typeof createSyncEngine>;   // exported from `index.ts`
```

`pending` is the outbox count and `rejected` the rejected count, each read from the store after every push and every `enqueue`; `skippedOps` is cumulative since `start()`.

`syncOnce` runs one round at a time (a call during a run marks it dirty and returns; one more round
follows). State goes `idle` → `syncing` → `idle` (all steps finished; `lastSyncedAt = now()`),
`offline` or `error`. A round starts with `transport.isOnline()`: false → `offline`, nothing else
runs. The engine classifies a thrown `TransportError` by `code`, for `pull`, `bootstrap`,
`fetchRoot` and `call` alike (the transport makes the codes, below):

| Code                                          | Engine                                                                                                                                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OFFLINE`                                     | State `offline`, the round ends (mid-push: the item stays, later items untried)                                                                                                                                                  |
| `UNAUTHENTICATED`                             | State `error` with `errorCode`, `stop()`; issue 19 shows sign-in. Push: the item stays                                                                                                                                           |
| `ACCESS_LOST`                                 | Access version set to 0 and the round ends, so the next round reconciles (step 1). Push: the item stays                                                                                                                          |
| `INTERNAL`                                    | State `error` with `errorCode`, the round ends, retried next round. Push: the item stays and `bumpAttempts` runs; when it returns 3 the item is `reject`ed (code `INTERNAL`), so one poison item cannot block the outbox forever |
| `MEMBER_REVOKED`                              | Push: the item stays, state `error` with `errorCode: "MEMBER_REVOKED"`, the engine stops (`stop()`). Other calls: as "any other code"                                                                                            |
| any other code (not `MEMBER_REVOKED` on push) | Push: `reject` the item. Pull, bootstrap, fetchRoot: state `error` with `errorCode`, round ends                                                                                                                                  |

It repeats while any scope reported `hasMore` OR the outbox shrank during the round (its length at round end is below its length at round start; plain
disjunction), capped at 5 rounds. When round 5 still has `hasMore`, `syncOnce` returns with
state `syncing` (not `idle`, `lastSyncedAt` unchanged) and the next trigger (head change, `write`,
`syncOnce`) continues from the stored cursors. Steps in order:

1. **Pull.** `transport.pull` with the stored access version (0 when none) and cursors. A scope
   returned with `needsBootstrap` has no ops and is handled by step 2. On `ok` the engine applies the ops and stores the returned cursors only, never the AccessState: any access change (join, leave, role) bumps `accessVersion` (issues 07/08), so the server answers `reconcile` instead. On `reconcile`: the purge set
   is the union of the stored `AccessState.scopes`, the cursor keys, the scope keys of every row in
   `Object.values(ENTITY_TABLES)` (through `listRows`) and of every outbox item (this catches an
   interrupted bootstrap, which leaves rows without a cursor). Issue 16 adds a separate `CHILD_TABLES = ["bodies"]` constant to this scan; `ENTITY_TABLES` stays unchanged, so the `entityTables matches ROOT_KINDS` test stays valid. Every member of the set missing from
   the reply's `scopes` → `purgeScope(scopeKey, now())`; then `setAccessState`; pull again. A second
   `reconcile` in one round ends the round with state `error`, `errorCode: "INTERNAL"`.
2. **Bootstrap** each scope in `AccessState.scopes` without a cursor: page until `next` is `null`,
   one `applyBatch` per page. `startSeq` from the first page is kept in memory across pages; the
   last page's batch sets `cursor = {scopeKey, seq: startSeq}`. Each `{table, row}` becomes a
   `LocalRow` (`id = row.id`, `scopeKey = row.scopeKey`, `data = row`, `rev = row.rev`, or `0` when
   the row has none: `changesetOps` rows are child entities, no rev check; child entities carry no `rev`, issue 12).
3. **Push** the outbox in order. A `call` that resolves → `removeOutbox`; a rejecting code →
   `reject` (the item keeps its `args`, so typed text survives); other codes per the table.
4. **Apply** the pulled ops per scope in `seq` order, one `applyBatch` per op (rules below), except
   ops of a scope bootstrapped in step 2 of the same round: they are skipped, because the bootstrap
   already holds their effect and its cursor (`startSeq`) makes the next pull continue from there.
5. **Hydrate** (runs every round) each root from `listPendingHydration` with `fetchRoot`: `gone` →
   delete the local row; `ok` → upsert with the row's `rev`; both mark it `hydrated`.

Apply rules (`apply.ts`, pure: `(op, existing: LocalRow | null) => { batch: LocalBatch; unknown: boolean }`,
`unknown` true for the unknown-kind row, which the engine counts in `skippedOps`; the table comes
from `ENTITY_TABLES[op.entityKind]`). A **root entity** op has `entityKind === rootKind && entityId
=== rootId`; only root entities carry `rev`, so a non-root op (a `changesetOp`) merges without a rev
check. Rows are tried top to bottom, the first match wins:

| Op                                                                                                                | Existing local row                 | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pointer`                                                                                                         | —                                  | Skip, advance cursor, not counted (issue 16 replaces this row; checked before the `ENTITY_TABLES` lookup because pointer `entityKind`s are not in it; its `rootRev` is never checked)                                                                                                                                                                                                                                                                                                 |
| any, `entityKind` not in `ENTITY_TABLES`                                                                          | —                                  | Skip, advance cursor, `unknown: true` (+1 `skippedOps`)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| create, enter, update, archive (root entity)                                                                      | `rev ≥ rootRev`                    | Skip; cursor still advances                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| create, enter                                                                                                     | none, or root with `rev < rootRev` | Upsert `data = patch`, `scopeKey = op.scopeKey`, `rev = rootRev` (`0` for a non-root entity)                                                                                                                                                                                                                                                                                                                                                                                          |
| create, enter (non-root)                                                                                          | present                            | Upsert `data = patch`, keep `rev`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| update, archive                                                                                                   | present                            | Merge `patch` into `data` (a patch value `null` means the field was cleared: delete the key from `data`, the server wrote `undefined`), set `rev = rootRev` (non-root: keep `rev`). A changeset `update` op carries the new `opCount` in its patch, so the merge applies it to the changeset row (issue 12; the child `changesetOp` rows arrive as `create` ops). Archive keeps the row with `archivedAt` set (synced roots are never deleted, issue 07); clients filter it in the UI |
| update, archive                                                                                                   | none                               | Add `{rootKind, rootId, scopeKey: op.scopeKey}` to `hydrate`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| exit (`scopeKey = fromScopeKey` = the old scope; an `enter` has `scopeKey` = new, `fromScopeKey` = old, issue 14) | row `scopeKey === op.fromScopeKey` | Delete                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| exit                                                                                                              | other scope, or none               | Skip                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| every row above                                                                                                   | —                                  | `cursor = {op.scopeKey, op.seq}` in the same batch                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`write`: one `store.enqueue(item, optimistic)` call with a new `operationId` (`newLogicalId()` from
`@rumik/domain/scope`, set as `args.operationId`) and `createdAt = now()`; the optimistic row goes
in the same transaction as the outbox item; then, if `start()` was called, request a `syncOnce`
(coalesced with any round already in flight or scheduled, so `start()` while a `write` is pending
does not double-run). When not started, `write` only enqueues; the next `start()` syncs.

Title words (both stores, and the desktop FTS5 query of issue 18): fold with
`normalize("NFD").replace(/\p{M}/gu, "")`, lowercase, split into maximal runs of `\p{L}\p{N}`; the
query is folded and split the same way (`titleWords` does both). A row matches when every query word is a prefix of some
title word (issue 18's Rust `fold_title` does the same, and a shared fixture checks both). `titleWords.fixture.json` is
`{ "inputs": ["Café", "Cáfe", "Año", "naïve-test 2"], "expected": [["cafe"], ["cafe"], ["ano"], ["naive", "test", "2"]] }`.
Parity between the two stores is asserted only on this Latin fixture; non-Latin scripts are out of scope (issue 18).

`createConvexSyncTransport(client: ConvexReactClient)` (`convex` 1.51: `query` at
`react/client.d.ts:273`, `mutation` at `:250`, `watchQuery` at `:224`; `makeFunctionReference` at
`server/api.d.ts:204` from `convex/server`; `ConvexError` from `convex/values`). References are
built once: `makeFunctionReference<"query", Record<string, unknown>, SyncPullResult>("sync:syncPull")`,
the same shape for `sync:bootstrapScope` (`BootstrapResult`), `sync:fetchRoot` (`FetchRootResult`)
and `sync:syncHeads` (`SyncHeadsResult`, `{}` args). A private `wrap(fn)` runs every call and
converts what it throws: a `ConvexError` → `new TransportError(error.data.code,
error.data.message)` (`INTERNAL` when `data` has no string `code`); any other throw →
`TransportError("OFFLINE", …)` when `!isOnline()`, else `"INTERNAL"`. `pull`, `bootstrap`,
`fetchRoot` are `client.query(ref, args)`; `call(fn, args)` is `client.mutation(makeFunctionReference<"mutation">(fn),
args)` and throws `OFFLINE` without calling when `isOnline()` is false. `isOnline()` is
`client.connectionState().isWebSocketConnected` (`browser/sync/client.d.ts:118`). `watchHeads(cb)`:
`const w = client.watchQuery(headsRef, {}); const off = w.onUpdate(cb)` (`react/client.d.ts:83`:
no callback arguments, returns the unsubscribe), then `cb()` once when `w.localQueryResult() !==
undefined` (`:94`, in a `try`: it throws on a server error), because `onUpdate` does not fire for an
already subscribed query; return `off`.

| Edge case                                                          | Expected behavior                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exit before enter for the same row (either pull order)             | Row ends in the new scope (test both orders)                                                                                                                                                                                                                                     |
| Member loses team B with two queued writes for B                   | Both in `listRejected` with `ACCESS_LOST` and their args; no server call                                                                                                                                                                                                         |
| Pulled update with an older `rootRev` than the local row           | Skipped; the local optimistic row stays                                                                                                                                                                                                                                          |
| Offline at start, or push hits `OFFLINE` after two items succeeded | `isOnline()` false or pull `OFFLINE`: state `offline`, outbox intact. Mid-push: succeeded items removed, the rest stay, the round stops                                                                                                                                          |
| A pulled op for a scope that bootstrapped in the same round        | Skipped; the next pull continues from the bootstrap's `startSeq`                                                                                                                                                                                                                 |
| Bootstrap interrupted mid-paging                                   | No cursor stored: the next round restarts from page 1 (idempotent upserts). A later `reconcile` purges the rows if the scope is no longer warm. Limit: a restart only upserts, so a row the server deleted or moved out during the gap stays until the next `reconcile` or purge |
| Sign-out                                                           | `clear()` drops the outbox too: pending edits are lost. The sign-out UI warns when `getStatus().pending > 0` (issues 17, 19)                                                                                                                                                     |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC4: a member removed from team B with two writes for B queued ends
      with no row or cursor of B, both writes rejected with their text, and no `transport.call` for them
      — test `syncEngine purges a lost scope before pushing` in `syncEngine.test.ts` (fake transport,
      `MemoryLocalStore`).
- [ ] **AC2** (judgment) Exit/enter in both orders keeps the row in the new scope; an exit with a
      non-matching `fromScopeKey` is ignored — tests `exitEnterOrder exit then enter` and `exitEnterOrder
enter then exit`.
- [ ] **AC3** (judgment) Each rule row of the apply table has a test — `syncEngine apply rules` in
      `syncEngine.test.ts` (table-driven over `apply.ts`; fixtures `existing` → op → expected): pointer,
      `entityKind: "body"` → cursor only; `entityKind: "mystery"` → cursor only, `unknown: true`;
      issue `rev: 5`, update with `rootRev: 5` and again `rootRev: 4` → cursor only; create, none,
      `rootRev: 1` → upsert `rev: 1`, `scopeKey = op.scopeKey`; enter, existing `rev: 3`, `rootRev: 4` →
      upsert `rev: 4`; `changesetOp` create, existing `rev: 0` → upsert, `rev: 0`; update, existing `rev: 2`,
      `rootRev: 3`, patch `{ title: "B" }` → merged, `rev: 3`; archive, existing → `archivedAt` set,
      `rev = rootRev`; update, none → `hydrate` entry, no upsert; exit, existing in `team:A`,
      `fromScopeKey: "team:A"` → delete; exit, existing in `team:B`, `fromScopeKey: "team:A"` → no delete;
      exit, none → no delete; update with patch `{ dueDate: null }` removes `dueDate`; changeset update
      `{ opCount: 3 }` sets `opCount`. Each also asserts the cursor (the exit's is the old scope's). Fixtures build a `FeedOp` with every field: `seq`, `operationId`, `kind`, `scopeKey`, `fromScopeKey` (exit/enter), `rootKind`, `rootId`, `entityKind`, `entityId`, `patch`, `rootRev`, `actor` (`{ kind: "member", id: "m1" }`, issue 01 `Actor`) and `createdAt` (`1`). Issue 16 changes the `pointer` case to expect the cursor plus a `childHeads` entry.
- [ ] **AC4** (judgment) Offline, rejected, bootstrap restart, hydrate `gone`, the 5-round limit and
      the error codes of the table behave as specified — tests `syncEngine offline keeps the outbox`,
      `syncEngine rejected keeps the text`, `syncEngine bootstrap restarts`, `syncEngine hydrate gone
deletes`, `syncEngine error codes`, `syncEngine poison item` (3 x `INTERNAL` rejects; `MEMBER_REVOKED` keeps, errors, stops).
- [ ] **AC5** (judgment) `MemoryLocalStore` passes `runLocalStoreContract`, which covers atomic
      `applyBatch`, `purgeScope` moving outbox items and dropping pending hydration, `searchIssues`
      (word-prefix, case and diacritics folded, archived excluded, limit 50, `updatedAt` DESC then `id` ASC) and `clear` —
      `memoryLocalStore.test.ts`.
- [ ] **AC6** (mechanical) Both packages build with tsdown, `entityTables matches ROOT_KINDS`
      passes, nothing in `apps/` imports either yet — `bun run verify`, then `grep -rlE
"@rumik/(infra-sync|application/sync)" apps --include=package.json --include='*.ts'
--include='*.tsx' --exclude-dir=node_modules` prints nothing, and `grep -c convex-api
packages/infra-sync/package.json` prints `0`.

## Verification

```sh
bun install
bun run --cwd packages/application test -- syncEngine exitEnterOrder
bun run --cwd packages/infra-sync test
bun run --cwd packages/convex-api test -- entityTables
bun run format
bun run verify
```

`@rumik/application/sync` resolves to `src` through `exports`, so tests need no build.

## Stop and escalate if

- `@rumik/application` or `@rumik/domain` would need `convex` as a dependency (the transport is an interface in
  `domain`; only `@rumik/infra-sync` imports Convex), or an `@rumik/infra-sync` file needs an import from
  `@rumik/application` (outcome N7).
- Issue 14's create or enter operations do not carry the full row, so a create cannot be applied
  without a `fetchRoot`.
- The tsdown build rewrites `packages/infra-sync/package.json` or `packages/application/package.json`
  `exports` to something other than the JSON above.
- The built `packages/application/dist/sync.mjs` bundles `@rumik/domain` instead of importing it
  (`grep -c "@rumik/domain" packages/application/dist/sync.mjs` must be above 0).
