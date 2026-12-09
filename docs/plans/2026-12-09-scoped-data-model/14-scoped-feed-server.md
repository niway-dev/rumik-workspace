# 14 — Scoped feed on the server

Priority `P0` · Depends on `13` · Branch `feat/scoped-feed-server` · Spec layer 3b

## Problem

Clients need a feed per scope so they hold only what they may read, learn about access changes
before applying anything, and keep a moved row whatever order its exit and enter arrive in (spec
§4). Operations are already written with a per-scope `seq` (issue 07), but nothing serves them.

Verified on `92f921b` plus issues 07–12:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:376-405` (§4 points 1–9) and `:407-411`
  (warm scopes; an admin's non-member team is read into memory only).
- Issue 07: `operations` table and `by_ws_scope_seq`, `appendOperation`, `Access.readableScopes`,
  `accessVersion`; `workspaces` is a root like the others (`scopeKey: "ws"`, `rev`, `createdBy`,
  and `workspaceId` equal to its own logical id). Issues 08–12 write one operation per changed
  root, per mutation, including the `changeset` and `changesetOp` operations of issue 12's table.
- Operation kinds are `OPERATION_KINDS` of issue 01 (`create`, `update`, `archive`, `exit`,
  `enter`, `pointer`; `OperationEnvelope["kind"]`, exported from `@rumik/domain/scope`).

## Scope

In scope: `convex/sync.ts` (`syncHeads`, `syncPull`, `bootstrapScope`, `fetchRoot`), the
`changeRootScope` helper, the `by_ws_scope` indexes, the root-kind registry, an audit (code and
tests) that every `appendOperation` call sets `rootRev` (the field comes from issue 07), server
tests.

Out of scope: the client engine (issue 15); bodies and comments (issue 16); log retention and
compaction (spec §4 point 8, deferred: no purge exists, so every cursor stays valid); moving issues
between teams as a feature (spec layer 4 uses `changeRootScope`).

## Design

| Action | Path                                                                                                                                  | Change                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `convex/lib/rootKinds.ts`                                                                                                             | `ROOT_KINDS` registry (below)                                                                                                                                                                                                                                                                                                                                                                                                      |
| Modify | `convex/schema.ts`                                                                                                                    | Add index `by_ws_scope [workspaceId, scopeKey]` to every `BOOTSTRAP_TABLES` table that lacks one: `workspaces`, `members`, `teams`, `teamMembers`, `externalIdentities` (issue 07), `statuses`, `issues` (issue 11), `changesets`, `changesetOps` (issue 12). `labels` and `projects` (issue 11) already have it. `operations.rootRev?` and the `appendOperation` `rootRev?` parameter come from issue 07; this issue adds neither |
| Modify | `convex/lib/guard.ts`                                                                                                                 | `rootKind` typed as `keyof typeof ROOT_KINDS`                                                                                                                                                                                                                                                                                                                                                                                      |
| Modify | `convex/model/*.ts` (08, 09, 11, 12)                                                                                                  | Audit: every `appendOperation` / `appendOperationWith` call writes its op as an inline object literal (rewrite any call site in 08, 11 and 12 that passes a variable) and passes the root's `rev` after the write as `rootRev` (also for a child-entity operation such as `changesetOp`, whose `rootRev` is the changeset's) and a registry `rootKind`; fix any that does not. Guarded by the static test of AC6                   |
| Create | `convex/model/sync.ts`                                                                                                                | `warmScopes(access)`, `changeRootScope` (contract below)                                                                                                                                                                                                                                                                                                                                                                           |
| Create | `convex/sync.ts`                                                                                                                      | Public functions (contract)                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify | `tests/teamVisibility.test.ts`                                                                                                        | Add the feed case of AC2 (the file exists from issue 08)                                                                                                                                                                                                                                                                                                                                                                           |
| Create | `tests/syncPull.test.ts`, `tests/bootstrap.test.ts`, `tests/pushOutbox.test.ts`, `tests/scopeChange.test.ts`, `tests/rootRev.test.ts` | Tests below (they reuse `seedWorkspace`, issue 08)                                                                                                                                                                                                                                                                                                                                                                                 |
| Create | `docs/features/scoped-sync.md`                                                                                                        | Server half, outline below                                                                                                                                                                                                                                                                                                                                                                                                         |

```ts
// lib/rootKinds.ts — rootKind -> table and the scope kinds it can live in
export const ROOT_KINDS = {
  workspace: { table: "workspaces" },        // scope `ws`; has `scopeKey` and `workspaceId` (= its id) like every root
  member: { table: "members" }, team: { table: "teams" }, teamMember: { table: "teamMembers" },
  externalIdentity: { table: "externalIdentities" }, status: { table: "statuses" },
  label: { table: "labels" }, project: { table: "projects" }, issue: { table: "issues" },
  changeset: { table: "changesets" },          // changesetOps ride as entityKind "changesetOp"
  // invitations and teamJoinRequests are serverOnly (issue 07): never synced, so no root kind
} as const;
export const BOOTSTRAP_TABLES = {
  ws: ["workspaces", "members", "teams", "externalIdentities", "labels", "projects"],
  team: ["teamMembers", "statuses", "labels", "projects", "issues"],
  user: ["changesets", "changesetOps"],
} as const;

// convex/sync.ts (all guardedQuery)
export type FeedOp = { seq: number; operationId: string; kind: OperationEnvelope["kind"]; scopeKey: string;
  fromScopeKey?: string; rootKind: string; rootId: string; entityKind: string; entityId: string;
  patch: Record<string, unknown>; rootRev: number; actor: Actor; createdAt: number };
// `rootRev` is required on every op (ruling R7): the stored column is optional (issue 07), the audit makes every writer set it.
// Root ops carry the root's new rev; child ops (a `changesetOp` entity, a `pointer`) carry the root's current rev, and a
// `pointer` reuses the client's `operationId`. The client's skip check on `rootRev` (issue 15) applies to root-entity ops only.

syncHeads({}) => { accessVersion: number; heads: Record<string, number> }   // warm scopes -> current seq (0 if none)
syncPull({ clientAccessVersion: number; cursors: Record<string, number> }) =>   // 200 ops per scope per call
  | { kind: "reconcile"; accessVersion: number; scopes: string[] }           // warm scopes now
  | { kind: "ok"; accessVersion: number; scopes: { scopeKey: string; ops: FeedOp[]; hasMore: boolean; needsBootstrap?: true }[] };
bootstrapScope({ scopeKey: string; page?: { tableIndex: number; cursor: string | null } }) =>
  { startSeq: number; rows: { table: string; row: Record<string, unknown> }[]; next: { tableIndex: number; cursor: string | null } | null };
fetchRoot({ rootKind: string; rootId: string }) =>
  | { kind: "gone" }
  | { kind: "ok"; asOfSeq: number; row: Record<string, unknown> };
```

```ts
// model/sync.ts — issue roots only in this issue; the caller must write both scopes
export async function changeRootScope(
  ctx: { db: GenericDatabaseWriter<DataModel>; sys: Sys }, access: Access,
  input: { rootKind: "issue"; rootId: string; toScopeKey: string },
): Promise<{ fromScopeKey: string; rev: number }>;
```

Rules:

- Readers: `operations` and `scopeSequences` are `serverOnly` and are read only through `ctx.sys.db`
  (`syncPull`, `syncHeads`, the `startSeq`/`asOfSeq` reads); every synced table (`BOOTSTRAP_TABLES`,
  `fetchRoot`) only through the guarded `ctx.db`. A wrong reader returns `[]` silently.
- `warmScopes(access)` = `ws`, `user:<memberId>` and `team:<id>` for each team in `access.teamIds`
  (an admin's non-member teams are readable but not warm; they keep using the live queries).
- Every `create` and `enter` operation carries the full logical row in `patch` (the same shape
  `bootstrapScope` returns); `update` and `archive` carry the changed fields. The one exception
  is issue 12's `appendChangesetOp`: an `update` on the changeset root whose `entityKind` is
  `changesetOp` and whose `patch` is the full new `changesetOps` row plus the root's new `opCount` (issue 12's contract; a child entity merges without a rev
  check; issue 15). Audit the `appendOperation` calls of issues 08–12 for this.
- `syncPull`: `clientAccessVersion !== access.accessVersion`, or a cursor key that is not a warm
  scope → `reconcile` and nothing else. Otherwise, per warm scope, ops with `seq > cursor` in `seq`
  order, at most 200 per scope in one call: read with `.take(201)` on the wrapped reader, return the first 200, `hasMore` when a 201st row came back. convex-helpers filters while iterating, so `.take(201)` returns up to 201 readable rows, not 201 raw rows (same `dist/server/filter.js` of `convex-helpers@0.1.139` as the paginate claim below; a gated library check: read that file before implementing). A cursor ahead of the scope's current `seq` is treated as current: `ops: []`, `hasMore: false`, no error. A warm scope missing from `cursors` (the
  client has not bootstrapped it) returns `{ scopeKey, ops: [], hasMore: false, needsBootstrap: true }`,
  so a cursor is never invented at 0 and never regresses. Rows of other scopes are never read.
- `bootstrapScope`: refuses a scope that is not warm with `ACCESS_LOST`. Every page returns
  `startSeq`, the scope's current `seq` read at the start of that call; the client keeps the one
  from the first page (`page` absent) and ignores the rest, so a row written between pages shows up
  as a later page row and again as an op after `startSeq`. Rows come from `BOOTSTRAP_TABLES[kind]`
  through the `by_ws_scope` index (for `ws`, `workspaces` included), paged with Convex
  `.paginate({ numItems: 200, cursor })`: one call returns at most 200 rows, all from one table.
  The guarded reader filters pages with the row-level-security predicate, and convex-helpers'
  filtered `.paginate` returns the page with the rejected rows removed (`dist/server/filter.js:29-31`
  in `convex-helpers@0.1.139`), so `page.length` may be below 200 while `isDone` is still false;
  `next` is therefore `null` only when the last table's `isDone` is true (`hasMore = !isDone`,
  never `page.length === 200`);
  `page.cursor` is the opaque string `.paginate` returns (`null` = first page) and `next.tableIndex`
  advances when a table's `isDone` is true. Archived rows are included (archive never deletes,
  issue 08). Rows are logical fields only. The strip list is `_id`, `_creationTime`, `lease.tokenHash`,
  `members.email` and `members.userId` (ruling R1: member privacy holds on the feed as in the
  operations of issue 08; admins read emails through `listMembers`). `externalIdentities` rows stay
  whole: a provider login is readable by the workspace. A `scopeSequences` row that does not exist
  yet gives `startSeq` 0 (and `asOfSeq` 0). An unknown `tableIndex` (negative or ≥ the length of
  `BOOTSTRAP_TABLES[kind]`) is `VALIDATION`. The strip list also applies to operation patches: no patch
  carries `members.email`, `members.userId` or `lease` (no function sets `lease` in this plan).
- `fetchRoot`: a `rootKind` that is not in `ROOT_KINDS` is `VALIDATION`; `gone` when the root does not exist or its `scopeKey` is not readable; otherwise
  the row with the same strip list as `bootstrapScope` (`members.email`, `members.userId`, `lease.tokenHash`, `_id`, `_creationTime`) and `asOfSeq` = the current `seq` of the root's scope.
- `changeRootScope(ctx, access, { rootKind, rootId, toScopeKey })` in one mutation: reads the row
  (missing or unreadable → `NOT_FOUND`, overview precedence), requires that `access.writableScopes` has
  both the row's current scope and `toScopeKey` (a readable row with either scope not writable →
  `FORBIDDEN`, a `ConvexError` thrown by the helper itself), patches
  the row's `scopeKey`, `rev` + 1 and `updatedAt`, and for an issue also `teamId` (taken from
  `team:<id>`; a `toScopeKey` that is not a team scope is `VALIDATION`; a team scope whose team has no row in the workspace is `NOT_FOUND`), keeps `sortKey`, maps
  `statusId` to the destination team's status with the same category and the lowest `position` (else its
  `defaultStatusId`; when the fallback's category differs from the old one, `completedAt`/`canceledAt` are set or cleared by issue 11's rules), clears `assigneeMemberId` when the assignee is not an active member of the
  destination team and not an admin, filters `labelIds` to the labels readable in the destination scope
  (workspace labels stay; a cleared field is written to the row with `undefined`, overview R3, and recorded as `null` in the op `patch`, issue 15's null-means-cleared), `projectId` cleared when the project's `scopeKey` differs
  from `toScopeKey` (so a `ws` project is cleared too), and `parentIssueId` cleared when the
  parent's scope differs from `toScopeKey` (no other links exist yet); it appends `exit` with
  `scopeKey` = the old scope (so readers of the old scope receive it), `fromScopeKey` = the old
  scope (issue 01's `superRefine` requires it on `exit`) and `patch: {}`, then `enter` with
  `scopeKey` = the new scope, `fromScopeKey` = the old scope and, as `patch`, the row in exactly the
  `bootstrapScope` row shape (strip list applied, so `lease.tokenHash` never rides the feed); both carry `rootRev` = the new `rev`, `entityKind: "issue"` and `entityId` = the issue's id. A `rootKind` other than `issue` is `VALIDATION`
  until the layer that moves it.
- Stale writes: issue and changeset mutations already check access at apply time (issues 11–12);
  a queued call to a lost scope fails with a `ConvexError` whose `code` is `NOT_FOUND` (issue 11:
  an unreadable row, such as `updateIssue` on a team the caller lost) or `FORBIDDEN` (a readable but
  unwritable row; policy denials throw it themselves, issue 07). The client's push step turns both
  into a rejected item (issue 15).

| Edge case                                                      | Expected behavior                                                                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Client sends `cursors` for `team:B` after losing B             | `reconcile` with B absent from `scopes`                                                                                         |
| Admin not in team B calls `bootstrapScope("team:B")`           | `ACCESS_LOST` (not warm)                                                                                                        |
| 450 ops pending in one scope                                   | Three pulls: 200, 200, 50; `hasMore` true, true, false                                                                          |
| Two bootstrap pages of one scope                               | Both carry `startSeq`; they are equal unless an op was written between the calls, and the client keeps the first                |
| `syncHeads` for a member in teams A and B                      | `ws`, `user:<me>`, `team:A`, `team:B` with their current `seq`; a scope with no op is `0`; an admin's non-member team is absent |
| Warm scope absent from `cursors`                               | That scope returns `ops: []` and `needsBootstrap: true`; the client bootstraps it                                               |
| Cursor 10 for a scope whose `seq` is 4                         | `ops: []`, `hasMore: false`; no `reconcile`                                                                                     |
| `bootstrapScope` with `tableIndex` 9 for a `team` scope        | `VALIDATION`                                                                                                                    |
| `fetchRoot` with `rootKind: "doc"`                             | `VALIDATION`                                                                                                                    |
| Row created after `startSeq` while paging                      | Appears in a later page and again as a create op in the delta; the client skips the op when `rootRev ≤` its row's `rev`         |
| `fetchRoot` for an issue moved to an unreadable team           | `gone`                                                                                                                          |
| `changeRootScope` on a missing or unreadable root              | `NOT_FOUND`                                                                                                                     |
| `changeRootScope` on a readable root, destination not writable | `FORBIDDEN`                                                                                                                     |
| `changeRootScope` by Carol (admin, no team) on an issue of A   | `FORBIDDEN`: she reads every team but writes neither A nor B (issue 07's `Access`)                                              |
| `changeRootScope` by Alice (A only) on an issue of B           | `NOT_FOUND`: B is not in her `readableScopes`                                                                                   |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC4, server part: after `removeTeamMember`, `syncPull` with the old
      access version returns `reconcile` without B; with the new version it returns no op of B — test
      `syncPull reconciles before returning ops` in `tests/syncPull.test.ts`.
- [ ] **AC2** (judgment) Spec AC3, feed part: Alice (team A only) receives no op of team B from `syncPull`,
      `syncHeads` or `bootstrapScope`, and neither does Carol (admin, no team: not warm), while Bob and
      Olivia do — extend `tests/teamVisibility.test.ts` with
      `teamVisibility hides team B from the feed`.
- [ ] **AC3** (judgment) Paging and `startSeq` behave as the rules and edge cases say; the 450-op fixture inserts its operations through `appendOperationWith(ctx.db, workspaceId, actor, op)` (issue 08) inside one `t.run` — tests
      `bootstrapScope pages and records startSeq` in `tests/bootstrap.test.ts` (which also expects the `ws` rows of `members` to carry neither `email` nor `userId`) and `syncPull pages
per scope` in `tests/syncPull.test.ts`.
- [ ] **AC4** (judgment) The `pushOutbox` tests call `issues:updateIssue` directly, as the client's push step does (this issue adds no server push function). A queued `updateIssue` for a team the member just left is rejected with a
      `ConvexError` whose `code` is `NOT_FOUND` (unreadable row; issue 11) and writes nothing, and replaying an `updateIssue` whose `operationId` already
      applied returns the same result without a second operation — tests `pushOutbox stale writes to a
lost scope are rejected` and `pushOutbox replays are idempotent` in `tests/pushOutbox.test.ts`.
- [ ] **AC5** (judgment) `changeRootScope` on an `issue` root writes exactly two operations (exit
      with `patch: {}` and `fromScopeKey`, enter with the row), keeps the logical id, patches `teamId`
      and `scopeKey`, raises `rev` by 1 (the mover is Olivia, who writes both A and B), refuses with `FORBIDDEN` a root the caller can read but whose scope or destination
      she cannot write, and with `NOT_FOUND` an unreadable root. Fixtures under issue 07's `Access` (an admin's `readableScopes` hold every team, `writableScopes` only her own teams): `FORBIDDEN` = Carol (admin, no team) moves an issue of A to B (she reads A, writes neither); `NOT_FOUND` = Alice (A only) moves an issue of B (B unreadable to her). Carol cannot be the `NOT_FOUND` case. `fetchRoot` answers `gone` to a reader of the old scope only — test
      `changeRootScope writes exit then enter` in `tests/scopeChange.test.ts`. The test is a
      server-side one that has no public mutation to call: it runs inside `t.run(async (ctx) =>
{ const g = await buildGuardedCtx(ctx, verifiedIdentityFrom(olivia.identity), workspaceId); … })`
      (`verifiedIdentityFrom` is issue 02's, `olivia.identity` is `identityFor(email)` from
      `seedWorkspace`, issue 08) and calls `changeRootScope(g, g.access, …)`, where `buildGuardedCtx(ctx,
  identity, workspaceId): Promise<{ access, db, sys }>` is exported by issue 07 and used by its wrappers (ruling R6).
      Both operations are checked: `exit` has `scopeKey` and `fromScopeKey` = the old scope, `enter`
      has `scopeKey` = the new scope and `fromScopeKey` = the old one. The test also asserts the row's
      `statusId` is the new team's status of the same category with the lowest `position` (the `defaultStatusId` when none), a non-member assignee is `null`, `sortKey` is kept, an old-team label id is gone from `labelIds`,
      a workspace label id stays, and a project or parent of another scope is cleared.
- [ ] **AC6** (judgment) Operations name registered roots and carry `rootRev`: test `every
operation names a registered root` in `tests/scopeChange.test.ts` runs `seedWorkspace` (which
      already covers `createWorkspace`, `createTeam` and `addTeamMember`, all by Olivia) and then one
      call per `model/` module, using the seeded people: `workspaces` `updateWorkspace`; `members`
      `suspendMember` (Bob); `invitations` `createInvitation` (fresh email `new@x.test`, role `member`) then
      `acceptInvitation` (a new identity with that email); `joinRequests` `requestToJoinTeam` (Carol,
      who is outside team B in `seedWorkspace`) then `decideJoinRequest` (Olivia, the owner and lead of B, approves); `teams` `updateTeam`,
      `setTeamMemberRole`, `removeTeamMember` (Alice from A); `statuses` `createStatus`, `updateStatus`; `labels` `createLabel`;
      `projects` `createProject`; `issues` `createIssue`, `updateIssue`, `archiveIssue`; `changesets`
      `createChangeset`, `appendChangesetOp`, `publishChangeset`; `sync` `changeRootScope` (Olivia moves an issue from A to B), then scans `operations` for a `rootKind` in `ROOT_KINDS`,
      a `rootRev`, and a `kind` in `OPERATION_KINDS`; test `appendOperation callers pass rootRev`, in `tests/rootRev.test.ts` (a static scan: Vite's
      `import.meta.glob` options `eager`, `import` and `query` exist in `vite@7.3.1`
      `types/importGlob.d.ts:16,20,24`: `packages/convex-api` resolves `vitest@4.1.10+b854c67…`, whose `vite` link points at
      `vite@7.3.1+0ca71ae…`, not the root catalog's 7.3.0, which also installs),
      loads `convex/model/*.ts` with `import.meta.glob("../convex/model/*.ts", { query: "?raw", import:
"default", eager: true })`, extracts the op argument of every `appendOperation(` call (the 1st argument) and `appendOperationWith(` call (the 4th, after `db, workspaceId, actor`)
      by matching parentheses, and fails on any that is not an inline object literal containing `rootRev`, naming the file.
- [ ] **AC7** (judgment) `syncHeads` returns the warm scopes with their current `seq` (0 when empty),
      the current `accessVersion`, and no scope of a team the caller is not in, an admin included —
      test `syncHeads returns warm scopes and current seq` in `tests/syncPull.test.ts`.

## Feature doc outline

`docs/features/scoped-sync.md` (overview ruling S5): `# Scoped sync`; one paragraph (a per-scope
feed, a bootstrap per scope, reconcile when access changes; this is the server half and issue 15
adds the client half); `## How it works` (heads, pull, bootstrap and `startSeq`, `fetchRoot`,
`changeRootScope`, the strip list); `## Decisions`, one bullet each as decision, reason, rejected
alternative, reopen signal: reconcile is answered before any op (stale access version, `ACCESS_LOST`
never reveals a target); `startSeq` is the first page's and the client skips ops by `rootRev`;
`exit` is delivered in the old scope and `enter` in the new, both carrying `fromScopeKey`; an
admin's non-member teams are readable but not warm; member `email` and `userId` never ride the
feed; no log retention yet (cursors never expire).

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- syncPull bootstrap pushOutbox scopeChange teamVisibility
bun run format
bun run verify
```

## Stop and escalate if

- A `syncPull` over every warm scope of a member in five teams exceeds Convex's per-query read
  limits. Method: read the documents-read of one `syncPull` in the `convex dev` function logs, with the seed scaled to five teams × 200 issues; without a deployment, report it blocked.
- Any table in `BOOTSTRAP_TABLES` still lacks an index that starts with `workspaceId, scopeKey`
  after the schema change above.
