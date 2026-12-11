---
title: Issues
description: Statuses, labels, projects and issues with workspace-wide keys, in a team's scope
lastVerified: 2026-12-10
paths:
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/team/$teamKey/issues.tsx
  - apps/fullstack-fn-and-convex/src/components/issues
  - apps/fullstack-fn-and-convex/src/lib/issue-board.ts
  - apps/fullstack-fn-and-convex/src/hooks/use-draft.ts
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

An issue lives in one team's scope (`team:<id>`) and carries a workspace-wide key `<PREFIX>-<n>` (for example `RMK-12`). Each team has its own statuses; labels and projects live in `ws` or in one team. All of it is Convex data behind the guard. The web app shows a team's issues as a board or a list with a peek drawer (see Web screens, below); there is no sync yet. Private drafts (changesets, below) publish through the same write functions.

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

## Web screens

The route `/w/$slug/team/$teamKey/issues` (search `layout=board|list`, `peek=<KEY>`) is the team's issue screen. The sidebar links to it under each of the member's teams and lists the member's open changesets under **Private drafts**.

- **Board and list.** One column (or group) per status, in `position` order. The board keeps empty columns; the list hides empty groups. Cards come from `@rumik/web-ui` (`IssueCard`, `IssueRow`, `StatusGlyph`, `PriorityIcon`, `Avatar`, `Chip`, `DraftBadge`). `buildBoard` (`lib/issue-board.ts`) is the pure function that turns statuses, issues and the open draft's ops into columns.
- **Creating.** `C` or the **New issue** button opens a dialog (ignored while focus is in a field). It calls `createIssue`, or, with **Save to private draft** on, appends a `create` op. The ids come from `newLogicalId()` once per open, so a double submit creates one issue.
- **Peek.** Clicking a card sets `peek=<KEY>` and opens a right drawer: title (Enter or blur saves, Esc cancels), status, priority, assignee, labels and the activity from `listIssueActivity`. The description area is reserved for the docs layer. Edits call `updateIssue`, or append an `update` op with `baseRev = issue.rev` when Draft mode is on.
- **Drafts.** The bottom bar's **Draft mode** switch is always visible. `useOpenDraft` (`hooks/use-draft.ts`) finds the newest open changeset and creates one on the first op (`Draft <date>`); two quick ops share one creation. Draft creates show as `DRAFT` cards above the live ones, edited issues carry an `Edited` badge, and only the author sees either. **Publish** calls `publishChangeset`; a `CONFLICT` or `ACCESS_LOST` shows its own message and the failing op number, and the draft stays open.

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
- **The draft overlay is computed in the client, not stored**: `buildBoard` merges the open changeset's ops over the live rows on every render, so there is no second copy to keep equal. _Rejected:_ a server "preview" query that applies the ops (a second code path that could disagree with publish). _Reopen when:_ a draft grows past the 100-op cap or needs a rule only the server knows.
- **Draft cards are not clickable**: a draft create has no key or server row to peek at yet. _Rejected:_ a peek on the op itself (it would need its own edit path through `appendChangesetOp`). _Reopen when:_ users ask to edit a drafted issue before publishing.
