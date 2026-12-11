---
title: Issues
description: Statuses, labels, projects and issues with workspace-wide keys, in a team's scope
lastVerified: 2026-12-10
paths:
  - packages/convex-api/convex/model/issues.ts
  - packages/convex-api/convex/model/statuses.ts
  - packages/convex-api/convex/model/labels.ts
  - packages/convex-api/convex/model/projects.ts
  - packages/convex-api/convex/model/defaultStatuses.ts
  - packages/convex-api/convex/model/changesets.ts
  - packages/convex-api/convex/model/shared.ts
  - packages/convex-api/convex/lib/issueKey.ts
  - packages/convex-api/convex/issues.ts
  - packages/convex-api/convex/changesets.ts
  - packages/convex-api/convex/statuses.ts
  - packages/convex-api/convex/labels.ts
  - packages/convex-api/convex/projects.ts
---

# Issues

An issue lives in one team's scope (`team:<id>`) and carries a workspace-wide key `<PREFIX>-<n>` (for example `RMK-12`). Each team has its own statuses; labels and projects live in `ws` or in one team. All of it is Convex data behind the guard: server only, no screen or sync yet. Private drafts (changesets, below) publish through the same write functions; the board screens (issue 13) build on it.

## How it works

- **Tables.** `statuses`, `labels`, `projects` and `issues` are root tables (`rootFields`) with logical ids. `statuses` and `issues` are always in a team scope; `labels` and `projects` are in `ws` or a team scope. `issues.lease` and `sprintId` exist in the schema, and no function sets them yet.
- **Reading.** The `issues`, `statuses`, `labels` and `projects` rows are read through the guarded `ctx.db`, so a member never gets a row of a team they cannot read. `listStatuses` and `listTeamIssues` first check the team explicitly: a missing team is `NOT_FOUND`, an existing unreadable one is `FORBIDDEN` (the guarded reader would silently return `[]`). `getIssueByKey` returns `null` for an unreadable issue. `IssueView` never carries `_id` or `lease.tokenHash`.
- **Writing.** Statuses need an admin or the team's lead; `ws` labels and projects an admin; team labels an admin or lead; team projects and issues any member who can write the team (an admin writes in a team only after joining it, see `workspace-and-teams.md`). The policy rows are in `lib/policy.ts` and the models re-check them before validating, so the error order is `NOT_FOUND`, `FORBIDDEN`, then `VALIDATION`, then `CONFLICT`.
- **Keys.** `createIssue` takes the next number from `ctx.sys.allocateIssueNumber()` (one counter row per workspace, so Convex serializes concurrent creations) and returns `{ issueId, number, key }`. `getIssueByKey` accepts the current prefix and every `previousPrefixes` value; keys are uppercase with no leading zeros (`lib/issueKey.ts`).
- **Default statuses.** Every new team (`createTeamRows`, so `createWorkspace` and `createTeam`) gets seven statuses, in this order: Backlog, Todo, Spec Review (`unstarted`), In Progress, In Review (`review`), Done, Canceled. New issues start in `team.defaultStatusId` (Backlog). A team created before this change has no `defaultStatusId`, and its first status is used.
- **Operations.** Every mutation writes one operation per changed root (`create`, `update` or `archive`) with the root's new `rev`. An issue update records only the changed fields, as ids, and `null` for a cleared field. `listIssueActivity` reads those operations by `rootId`, newest first, at most 200.
- **Idempotency.** Every mutation takes a client-minted `operationId` (UUIDv7). A second call with the same id returns the first result and writes nothing, whatever its other arguments; the same id used by another kind of mutation or another root is `CONFLICT`. A no-op update (every value already stored, `labelIds` compared as a set) stores no operation, so its id is free again.
- **Completion.** An issue's `completedAt` and `canceledAt` follow its status category: `completed` sets only `completedAt`, `canceled` only `canceledAt`, any other category clears both.
- **Order.** `sortKey` is a fractional index (`fractional-indexing`); a new issue goes after the last one of its team, archived ones included. Lists sort by `sortKey` in code-unit order, then by `id`.
- **Shared bodies.** `applyIssueCreate`, `applyIssueUpdate` and `applyIssueArchive` (`model/issues.ts`) hold the write logic and take `meta: { operationId, source, actor }`, so private drafts can call them to publish.

## Private drafts

A member prepares several issue changes in a **changeset** and publishes them all at once, or none. A changeset and its operations live in the owner's `user:<memberId>` scope (tables `changesets` and `changesetOps`, both `scoped` in `lib/policy.ts`), so nobody else reads them: owners and admins get `null` from `getChangeset` and an empty `listMyChangesets`, and `appendChangesetOp`, `discardChangeset` and `publishChangeset` answer `NOT_FOUND` for an id they cannot see.

- **Drafting.** `createChangeset` (name 1 to 120, `source` of `app`, `cli`, `mcp` or `file`), then `appendChangesetOp` for `create`, `update` or `archive` of an issue. An op records the target scope (`team:<id>`, which the caller must be able to write), the issue's `baseRev` (or `unknownBase: true`) and the patch. Append checks shape only; values are checked at publish. A changeset holds at most 100 ops, and ops are never deleted, so `seq` equals `opCount`.
- **Publishing.** `publishChangeset` runs in one mutation, ops in `seq` order, through `applyIssueCreate`, `applyIssueUpdate` and `applyIssueArchive` with the owner as actor, the changeset's `source` and the operation id `<publish operationId>:<seq>`. Each op first re-checks that the target scope is still writable (else `ACCESS_LOST`), that the target is still readable in that scope (else `ACCESS_LOST`), and that its `baseRev` equals the issue's `rev` when the publish first touched it (else `CONFLICT` with `reason: "stale"`; several updates of one issue share a `baseRev` and all apply). Any failure carries the failing op's `opSeq` and rolls the whole mutation back. A retry with the same `operationId` returns the same `{ seq, targetId, key }` list without writing.
- **States.** `open`, `published`, `discarded`. Only an open changeset takes ops, a discard or a publish (`CONFLICT` with `reason` of `discarded`, `published` or `empty`).
- **Operations.** `createChangeset` writes `create`, `appendChangesetOp` an `update` of the changeset root (entity `changesetOp`, patch = the new row plus `opCount`), `discardChangeset` an `archive`, `publishChangeset` an `update` plus the issue operations.
- **Error order.** `NOT_FOUND`, `FORBIDDEN`, `VALIDATION`, `CONFLICT`. A replay lookup by `operationId` runs after the access checks and compares the stored operation's root, scope and entity.

## Decisions

- **One counter row serializes issue numbers**: every `createIssue` writes the workspace's counter row, so Convex's serializable mutations hand out distinct numbers with no extra locking. _Rejected:_ per-team counters (keys would repeat across teams). _Reopen when:_ per-team keys are wanted or contention on the counter is measured.
- **Seven default statuses, new issues start in Backlog**: matches the v5 board columns without a template system. Spec Review sits in the `unstarted` category. _Rejected:_ no defaults (every team would have to build its own board). _Reopen when:_ teams need status templates.
- **A status is renamed and moved, never deleted**: deleting needs a replacement status and a rule for issues that point at it. _Rejected:_ `deleteStatus` now. _Reopen when:_ a screen offers it.
- **Drafts publish through the issue write functions, not through copies**: one place validates an issue, so a draft cannot publish something a direct write would refuse. _Rejected:_ a separate publish validator. _Reopen when:_ a draft needs a rule direct writes do not have.
- **Op types are `create`, `update` and `archive`**: issues are archived, never deleted, and moving an issue between teams belongs to the later move layer. _Rejected:_ `delete` and `move` now. _Reopen when:_ that layer lands.
- **Several updates of one issue share the `baseRev`**: publish compares each against the rev the publish started from, so a draft's second edit is not stale because of its first. _Rejected:_ chaining each op's `baseRev` to the previous one (the client would have to predict revs). _Reopen when:_ ops can reorder.
