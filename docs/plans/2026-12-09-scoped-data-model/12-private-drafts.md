# 12 — Private drafts: changesets

Priority `P0` · Depends on `11` · Branch `feat/private-drafts` · Spec layer 3a

## Problem

A member must be able to prepare several issue changes privately and publish them all at once,
or none, after the server re-checks access and revisions at publish time (spec §3.5, the "Private
drafts" planned invariant). Nothing stores drafts today.

Verified on `92f921b` plus issues 07, 11 (`changesets` and `changesetOps` are synced roots and
children in the `user:` scope, so these mutations write operations):

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:350-358` (`changesets` in
  `user:<owner>`, `changesetOps` child with `seq`, `opType`, `targetKind`, `targetId`,
  `targetScopeKey`, `baseRev` or `unknownBase`, the patch; publish re-checks every operation;
  `ACCESS_LOST` shows nothing of the target).
- `docs/architecture.md:57-61` ("Private drafts", not built: layer 3a and layer 7; the bullet ends
  at `(\`reviewerIds\` stays deferred).` on line 61, line 62 starts the next bullet; match the text
  quoted in AC6, not the numbers, since issues 03 and 07b edit nearby lines).
- Issue 11: `model/issues.ts` creates, updates and archives issues with validation; issue 07:
  `user:<memberId>` is readable and writable only by that member (admins included in the rule).

## Scope

In scope: tables `changesets`, `changesetOps`; create, append, list, get, discard, publish;
issue operations only (`targetKind: "issue"`); the architecture bullet's layer 3a part.

Out of scope: document operations and the file mirror (spec layer 7); agent changesets and the
publish scope of agent keys (spec layer 8); screens (issue 13); offline `DRAFT` (issue 17); a
`changesetId` already used by another member (invisible through the guarded reader, so it is not
detected; ids are client UUIDv7, so this only happens with a buggy or hostile client).

## Design

| Action | Path                                                 | Change                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `convex/schema.ts`                                   | Two tables (below)                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `convex/lib/policy.ts`                               | Both `scoped` (read `canRead`, insert and modify `canWrite`, issue 07)                                                                                                                                                                                                                                                                                                                |
| Create | `convex/model/changesets.ts`, `convex/changesets.ts` | Logic and wrappers                                                                                                                                                                                                                                                                                                                                                                    |
| Import | `convex/model/issues.ts`                             | Imports `applyIssueCreate`, `applyIssueUpdate`, `applyIssueArchive` from issue 11 (not redefined here; `meta: { operationId, source, actor }`). Publish passes `meta.actor` = the owner, `meta.source` = the changeset's and `meta.operationId` = `${operationId}:${seq}`; the bodies append through `appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, op)` (issue 08) |
| Create | `tests/changesets.test.ts`                           | Tests below                                                                                                                                                                                                                                                                                                                                                                           |
| Modify | `docs/features/issues.md`                            | Section "Private drafts"                                                                                                                                                                                                                                                                                                                                                              |
| Modify | `docs/architecture.md:57-61`                         | Layer 3a part built: _Enforced by:_ `convex/lib/policy.ts` (user scope), `convex/model/changesets.ts` (publish re-check); layer 7 stays not built                                                                                                                                                                                                                                     |

Schema:

| Table          | Fields                                                                                                                                                                                                                                                                                                                                                                                        | Indexes                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `changesets`   | root (`rev` and `updatedAt` rise on every append, discard and publish), scope `user:<ownerMemberId>`, `ownerMemberId`, `name`, `status: open\|published\|discarded`, `source: app\|cli\|mcp\|file` (default `app`, the first value of issue 01's `OPERATION_SOURCES` `["app", "cli", "mcp", "file", "system"]`, which is the web client; `system` is not accepted), `publishedAt?`, `opCount` | `by_logical_id`, `by_ws_owner_status [workspaceId, ownerMemberId, status]` |
| `changesetOps` | `id`, `workspaceId`, `scopeKey` (copied from the changeset), `changesetId`, `seq`, `opType: create\|update\|archive`, `targetKind: "issue"`, `targetId`, `targetScopeKey`, `baseRev?`, `unknownBase?: true`, `patch`, `createdAt`                                                                                                                                                             | `by_logical_id`, `by_changeset_seq [changesetId, seq]`                     |

Contract (guarded; mutations take `operationId`, idempotent as in issue 11: the replay lookup on
`operations` is `ctx.sys.db.query("operations").withIndex("by_operation_id", …)`, while every read of
`changesets` and `changesetOps` (they are `scoped`) uses the guarded `ctx.db`, never `ctx.sys.db`):

| Function            | Args                                                                                                                         | Returns                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createChangeset`   | `{ operationId, changesetId, name, source? }`                                                                                | `{ changesetId }`                                                                                                                                                                                                                                                                                                                     |
| `appendChangesetOp` | `{ operationId, changesetId, op: { opType, targetKind: "issue", targetId, targetScopeKey, baseRev?, unknownBase?, patch } }` | `{ seq }`                                                                                                                                                                                                                                                                                                                             |
| `listMyChangesets`  | `{ status?: "open" \| "published" \| "discarded" }` (default: every status)                                                  | `{ changesetId, name, status, opCount, teamId: string \| null, updatedAt }[]` ordered by `updatedAt` descending; `teamId` is the team of the lowest-`seq` op's `targetScopeKey` (`null` with zero ops)                                                                                                                                |
| `getChangeset`      | `{ changesetId }`                                                                                                            | changeset with `ops` by `seq`, or `null`: it reads through the wrapped (RLS) reader, which drops a row outside `readableScopes`, so an unreadable changeset and a missing one both give `null`, never `FORBIDDEN` or `NOT_FOUND`; its `changesetOps` come through the same guarded reader, so the owner-only rule applies to them too |
| `discardChangeset`  | `{ operationId, changesetId }`                                                                                               | `null`                                                                                                                                                                                                                                                                                                                                |
| `publishChangeset`  | `{ operationId, changesetId }`                                                                                               | `{ published: { seq, targetId, key: string \| null }[] }`; `key` of an `update` or `archive` op is the issue's current key                                                                                                                                                                                                            |

Operations (issue 08's rule; rootKind `changeset`, scopeKey `user:<memberId>`, `rootRev` = the
changeset's `rev` after the write; a replay returns the stored result without writing):

| Mutation            | Operation                                                                                                                                                                                                                                                                                                                                         | Replay returns                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `createChangeset`   | `create`, `patch` = the full changeset row                                                                                                                                                                                                                                                                                                        | `{ changesetId: op.rootId }`                                                                                      |
| `appendChangesetOp` | `update` on the changeset root with `entityKind: "changesetOp"`, `entityId` = the new op's id, `patch` = the full `changesetOps` row plus `opCount` (the changeset's new count: a field of the root, not of the child row; ruling R14. A child entity: the client merges the row without a rev check and writes `opCount` into the changeset row) | `{ seq: op.patch.seq }`                                                                                           |
| `discardChangeset`  | `archive`, `patch` = `{ archivedAt, status: "discarded" }`                                                                                                                                                                                                                                                                                        | `null`                                                                                                            |
| `publishChangeset`  | `update` on the changeset, `patch` = `{ status: "published", publishedAt }`, with the publish call's `operationId`; plus the issue operations, whose ids are `${operationId}:${seq}`                                                                                                                                                              | `published` rebuilt from the changeset's `changesetOps` (`seq`, `targetId`) and each target issue's current `key` |

The server maintains `opCount`: `appendChangesetOp` raises it by 1 on the changeset row (with `rev`
and `updatedAt`) in the same write. The new op's `seq` is the greatest `seq` of the changeset's
`changesetOps` + 1, read through `by_changeset_seq` descending (first row), and 1 for the first op;
ops are never deleted, so `seq` equals `opCount` after the write.

A changeset that is missing, or belongs to another member, is `NOT_FOUND` in `appendChangesetOp`,
`discardChangeset` and `publishChangeset` (the user scope hides it; only `getChangeset` answers
`null`).

Rules:

- Admins and owners get no exception to the `user:` scope rule, in any function here.
- `createChangeset` with a `changesetId` that already exists under any `operationId` (found through
  the guarded `ctx.db`, `by_logical_id`; a row of another owner is invisible there): the caller's own
  row replays and returns `{ changesetId }` without writing.
- `source?` of `createChangeset` accepts `app|cli|mcp|file`, default `app`; `system` or any other value is `VALIDATION`.
- `name` 1–120 after trim. A changeset holds at most 100 ops (`VALIDATION` on the 101st). Only an
  `open` changeset accepts ops, discard or publish (`CONFLICT` otherwise). Publishing a changeset that is not `open` is `CONFLICT` with
  `reason: "discarded"` or `"published"`, except an idempotent retry (the call's `operationId` is the one that published it), which returns the result rebuilt as below. Discarding a `published` one is `CONFLICT`. An `open` changeset with zero ops is `CONFLICT` with `reason: "empty"` (the status is checked first).
- Check order everywhere: `NOT_FOUND` (changeset) → `VALIDATION` (shape, limits) → `CONFLICT` (state, duplicate targets). `discardChangeset` on another member's id is `NOT_FOUND` first; on the caller's own `published` changeset `CONFLICT`.
- `appendChangesetOp` checks shape, plus one access check: `targetScopeKey` is parsed with `parseScopeKey` (issue 01) and a failure is `VALIDATION`; a team scope whose team row is missing is `NOT_FOUND`, and one not in `access.writableScopes` is `FORBIDDEN` (overview precedence; the same check `createIssue` makes, so an admin not in team B cannot draft into B); the target issue itself is not read; `baseRev` or `unknownBase` on a `create` op is `VALIDATION`; an `update` patch is a non-empty partial of the issue's editable fields (`title`, `statusId`, `priority`, `labelIds`, `assigneeMemberId`, `projectId`, `parentIssueId`, `estimate`, `startDate`, `dueDate`, `sortKey`, with `null` clearing the nullable ones, as issue 11's `updateIssue`) and an `archive` patch is `{}` (`VALIDATION` otherwise). `create` needs `targetId` (shape check only at append: `isLogicalId`; whether an issue with that id exists is checked at publish) and a patch that
  accepts the same optional fields as `createIssue` of issue 11 (`statusId`, `priority`,
  `labelIds`, `assigneeMemberId`, `projectId`, `parentIssueId`, `estimate`, `startDate`, `dueDate`,
  `sortKey`); the required keys are only `issueId` (equal to `targetId`), `teamId` and `title`
  (`VALIDATION` when one is missing; values are checked at publish, and the `applyIssueCreate`
  defaults of issue 11 fill what is absent), and `targetScopeKey` must equal `team:<patch.teamId>` (else `VALIDATION`);
  `update` and `archive` need exactly one of `baseRev` or `unknownBase`. It does not read the
  target. The `targetId` uniqueness of `create` ops is checked at append, by reading the changeset's
  own ops (at most 100) through `by_changeset_seq`: two `create` ops of one changeset with the same
  `targetId` → `CONFLICT`; an `update` or
  `archive` whose `targetId` equals a `create` op's in the same changeset → `VALIDATION`.
- `publishChangeset` runs in one mutation, ops in `seq` order; its own replay check comes first (the publish `operationId` already stored on the changeset's `update` operation, or `${operationId}:${seq}` already in `operations`: return the stored result unchanged), then the status and emptiness checks above (so a retry after success never hits the `published` CONFLICT; a different `operationId` on a published changeset does), all before the loop, not inside `applyIssue*`. Each apply is wrapped in try/catch and rethrown as `appError(code, message, { opSeq })` keeping the caught error's `code` and `message`:
  1. `targetScopeKey` not in `writableScopes` → throw `ACCESS_LOST` with `{ opSeq }`.
  2. `update`/`archive`: target missing, unreadable or no longer in `targetScopeKey` →
     `ACCESS_LOST` `{ opSeq }`; `unknownBase` → `CONFLICT` `{ opSeq, reason: "unknownBase" }`;
     `baseRev !== startRev` → `CONFLICT` `{ opSeq, reason: "stale" }`, where `startRev` is the target's `rev` when this
     publish first touches it (kept in a per-publish map by `targetId`). Several `update` ops on one live issue in one
     changeset carry the same `baseRev` (the rev the user saw; draft ops never change it), so all of them apply; the
     second is not stale because of the first. Test row `two updates on one issue publish` in AC2's test.
  3. Apply with issue 11's `applyIssue*` (`meta.actor` = the owner, `meta.source` = the changeset's, `meta.operationId` =
     `${operationId}:${seq}` of the publish call and the op; a derived id is not a UUIDv7, which the
     envelope allows because `operationEnvelopeSchema.operationId` is `z.string().min(1).max(200)`,
     issue 01 ruling R2), which validates as issue 11 does
     (`VALIDATION` `{ opSeq }`; a `create` whose `targetId` is already an issue → `CONFLICT`
     `{ opSeq, reason: "exists" }`). `create` gets its number then.
     Any throw rolls the whole mutation back (Convex mutations are transactions), so nothing is
     published. On success: `status: "published"`, `publishedAt`, `rev` and `updatedAt` raised, the changeset's `update` operation, and issue operations whose `rootRev` is the issue's new `rev`. The
     result `published` is `{ seq, targetId, key }` per op: no key is stored. A replayed publish finds its
     `operationId` already stored, rebuilds `published` from `changesetOps` (`seq`, `targetId`) and each target issue's current `key` (`formatIssueKey` over the issue's `number`, read by logical id through the guarded reader; `null` when unreadable), and writes nothing.
- Op types deviate from the spec's table (spec §3.5: `create, update, delete, move`). This plan
  has `create, update, archive`: issues are never hard-deleted (they get `archivedAt`, issue 11's
  `archiveIssue`), and `move` between teams belongs to spec layer 4, outside this plan. Layer 4
  adds `move` to `opType`.
- An `ACCESS_LOST` error message is "You no longer have access to this item's team" and carries
  no target field.

| Edge case                                                                 | Expected behavior                                                       |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Another member, an admin or an owner calls `getChangeset` on my changeset | `null` (user scope; owners and admins are not an exception)             |
| Op 3 of 5 is stale                                                        | `CONFLICT` with `opSeq: 3`; ops 1–2 not applied; changeset stays `open` |
| Owner removed from team B after drafting an op in B                       | Publish → `ACCESS_LOST` with that `opSeq`                               |
| Publish retried after success                                             | Same result, no second issue                                            |
| Another member reads a changeset id they cannot see                       | `null`, same as a missing id                                            |
| Another member publishes or discards my changeset id                      | `NOT_FOUND`                                                             |
| Two `create` ops with the same `targetId`                                 | Second append → `CONFLICT`                                              |
| Carol (admin, no team) appends an op targeting `team:B`                   | `FORBIDDEN` at append                                                   |
| `appendChangesetOp` replayed with the same `operationId`                  | Same `{ seq }`, one op row                                              |
| Publish an open changeset with zero ops                                   | `CONFLICT` `reason: "empty"`                                            |
| Publish a `discarded` / a `published` changeset (new `operationId`)       | `CONFLICT` `reason: "discarded"` / `"published"`                        |
| `create` op with `targetScopeKey` other than `team:<patch.teamId>`        | Append → `VALIDATION`                                                   |
| `create` op whose `targetId` is already an issue at publish               | `CONFLICT` `reason: "exists"` with `opSeq`                              |
| `createChangeset` with `source: "system"`                                 | `VALIDATION`                                                            |
| Create op whose title is empty                                            | Append accepted (shape only); publish → `VALIDATION` `{ opSeq }`        |
| Two ops create in the same team                                           | Consecutive numbers in `seq` order                                      |
| Publish, append or discard on a `discarded` changeset                     | `CONFLICT`                                                              |
| Second append after the first                                             | `seq` 2, `opCount` 2 (the op patch carries `opCount`)                   |

## Acceptance criteria

- [ ] **AC1** (judgment) Drafts are private: every reader but the owner gets `null` from
      `getChangeset` and nothing from `listMyChangesets`, owners and admins included — test
      `changesets are private to their owner` in `tests/changesets.test.ts`.
- [ ] **AC2** (judgment) Publish is all or nothing: a stale op, an `ACCESS_LOST` op and a `VALIDATION`
      op each leave every issue, every operation row and the changeset unchanged and report the right
      `opSeq`. The test asserts the rollback itself (ops 1–2 valid, op 3 failing, then no issue, no
      `operations` row for them, status still `open`), because `convex-test` must roll back a throwing
      mutation as Convex does; and two `update` ops on one issue with the same `baseRev` both apply (row
      `two updates on one issue publish`) — test `publishChangeset is all or nothing`.
- [ ] **AC3** (judgment) Spec AC6, drafts part: a published `create` receives its `RMK-<n>` key and an
      idempotent retry returns the same keys — test `publishChangeset assigns keys once`.
- [ ] **AC4** (judgment) The 101st op, the publish `CONFLICT` reasons (`discarded`, `published`, `empty`, `exists`) and every rule of the "Rules" list are enforced — test
      `changesets validate their limits`.
- [ ] **AC5** (judgment) Each mutation writes the operation of the table "Operations" with a
      `rootRev` and raises `rev`, and every replay writes nothing — test `changeset mutations write
operations and replay cleanly`.
- [ ] **AC6** (mechanical) `guardCoverage` passes, and the bullet of `docs/architecture.md` that
      starts `- **Private drafts:**` (`:57-61`) is replaced by: "- **Private drafts:** a draft or an
      agent changeset lives in the author's `user:<memberId>` scope, syncs across their devices and
      agents, and is visible to nobody else until an explicit publish passes server revalidation.
      _Enforced by:_ `convex/lib/policy.ts` (user scope) and `convex/model/changesets.ts` (publish
      re-check) for issue changesets. _Not built yet:_ layer 7 (publishing documents). _Rejected:_
      device-local drafts, and auto-publishing agent changes. _Reopen when:_ shared draft rooms are
      needed (`reviewerIds` stays deferred)."

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- changesets
bun run format
bun run verify
```

Before the change `tests/changesets.test.ts` does not exist.

## Stop and escalate if

- 100 ops of `create` exceed a Convex mutation limit in `convex-test` or `convex dev` (measure
  with 100; report the limit instead of lowering it silently).
- Applying an op needs data from a document or sprint (later layers).
- `convex-test` does not roll back the writes of a mutation that throws (AC2 depends on it).
