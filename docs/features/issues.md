---
title: Issues
description: Statuses, labels, projects and issues with workspace-wide keys, in a team's scope
lastVerified: 2026-12-13
paths:
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/team/$teamKey/issues.tsx
  - apps/fullstack-fn-and-convex/src/components/issues
  - apps/fullstack-fn-and-convex/src/lib/issue-board.ts
  - packages/sync-react/src/draft-overlay.ts
  - packages/web-ui/src/components/rumik/draft-bar.tsx
  - packages/infra-sync/src/changeset-rows.ts
  - apps/fullstack-fn-and-convex/src/hooks/use-draft.ts
  - packages/convex-api/convex/model/issues.ts
  - packages/convex-api/convex/model/moveIssue.ts
  - packages/convex-api/convex/model/statuses.ts
  - packages/convex-api/convex/model/labels.ts
  - packages/convex-api/convex/model/projects.ts
  - packages/convex-api/convex/model/defaultStatuses.ts
  - packages/convex-api/convex/model/changesets.ts
  - packages/convex-api/convex/model/shared.ts
  - packages/convex-api/convex/model/leases.ts
  - packages/convex-api/convex/leases.ts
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

- **Tables.** `statuses`, `labels`, `projects` and `issues` are root tables (`rootFields`) with logical ids. `statuses` and `issues` are always in a team scope; `labels` and `projects` are in `ws` or a team scope. `sprintId` exists in the schema and no function sets it yet. An agent's lease is not an issue field: it is a sibling `issueLeases` row (root kind `issueLease`, in the issue's team scope), so a heartbeat never bumps the issue's `rev` (see [agents](agents.md)).
- **Reading.** The `issues`, `statuses`, `labels` and `projects` rows are read through the guarded `ctx.db`, so a member never gets a row of a team they cannot read. `listStatuses` and `listTeamIssues` first check the team explicitly: a missing team is `NOT_FOUND`, an existing unreadable one is `FORBIDDEN` (the guarded reader would silently return `[]`). `getIssueByKey` returns `null` for an unreadable issue. `IssueView` never carries `_id`.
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

- **Board and list.** One column (or group) per status, in `position` order. The board keeps empty columns; the list hides empty groups. Cards come from `@rumik/web-ui` (`IssueCard`, `IssueRow`, `StatusGlyph`, `PriorityIcon`, `Avatar`, `Chip`, `DraftBadge`). `buildBoard` (`packages/sync-react/src/draft-overlay.ts`, shared with the desktop) is the pure function that turns statuses, issues and the open draft's ops into columns.
- **Creating.** `C` or the **New issue** button opens a dialog (ignored while focus is in a field). It calls `createIssue`, or, with **Save to private draft** on, appends a `create` op. The ids come from `newLogicalId()` once per open, so a double submit creates one issue.
- **Peek.** Clicking a card sets `peek=<KEY>` and opens a right drawer: title (Enter or blur saves, Esc cancels), status, priority, assignee, labels and the activity from `listIssueActivity`. The description area is reserved for the docs layer. Edits call `updateIssue`, or append an `update` op with `baseRev = issue.rev` when Draft mode is on.
- **Drafts.** The bottom bar's **Draft mode** switch is always visible. `useOpenDraft` (`hooks/use-draft.ts`, over `useReplicaDraft`) reads the newest open changeset from the local replica and creates one on the first op (`Draft <date>`); two quick ops share one creation, and the ops go through the outbox like any write. Draft creates show as `DRAFT` cards above the live ones, edited issues carry an `Edited` badge, and only the author sees either. **Publish** calls `publishChangeset`; a `CONFLICT` or `ACCESS_LOST` shows its own message and the failing op number, and the draft stays open.

## Agent leases

An agent that starts work holds the issue through one `issueLeases` row (see [agents](agents.md) for the routes and the decisions). The peek drawer, the board card and the list row show the lease chip (`@rumik/web-ui` `LeaseChip`: agent name, time left, run link) from the replica's `issueLease` rows, so the chip disappears when the scheduled expiry clears the holder. The peek also offers **Release lease** to an admin, the team's lead or the delegating member, which calls `issues:releaseLease`, a member-only (governance) mutation. A move is refused while a lease is active.

## Today and This week

The routes `/w/$slug/today` and `/w/$slug/this-week` (web) and the `my-day` tab location (desktop) show the viewer's own issues from the replica, grouped by day: Today is Overdue, Today and Tomorrow; This week is Overdue, one group per day to the end of the week, and In progress (`groupToday` and `groupThisWeek` in `@rumik/domain/views`, read by `useMyDay` in `@rumik/sync-react`). Until the `ws` and `user:` scopes have cursors the screen says "Syncing your workspace", never an empty list. A `DRAFT` create assigned to the viewer is listed; private draft issues are not. A lease holder from `issueLeases` shows a chip with the minutes left; before the agents layer ships the table, the map is empty and nothing shows. The preferences screen (`/w/$slug/preferences` on the web, a card in the desktop Settings tab) sets the zone, the week start and the branch-copy toggle for every member.

## Moving an issue between teams

`moveIssue({ operationId, issueId, toTeamId })` (`model/moveIssue.ts`) moves an issue in one mutation and returns `{ rev, key, teamId }`. The issue keeps its row, logical id, key, comments, body and history (children inherit the root's scope, so none is rewritten; only the body's head pointer is re-pointed). The writes are the issue row, an `exit` in the old scope, an `enter` in the new one and, when the issue has a body, one `pointer`: a constant number whatever it holds.

- **Who and when.** The mover must be able to write both teams (a member of both: an admin outside a team joins it first). Order of errors: `NOT_FOUND` (issue or team), `FORBIDDEN`, `VALIDATION` (same team), `CONFLICT` (archived, or an unexpired agent lease on the issue's `issueLeases` row: `reason: "leased"`). An expired lease is cleared by the move: its row is archived in the old scope, and a later claim inserts a fresh one.
- **What maps.** Status goes to the destination's lowest-position status of the same category, else its default status, and `completedAt`/`canceledAt` follow the new category. A workspace label stays; a team label becomes the destination's label of the same name (case-insensitive) and is dropped when none matches. A workspace project stays and a project of the old team is cleared. The sprint is always cleared. The assignee stays only if still an active member who can read the destination. The parent stays: a parent may live in another team. `sortKey` is a fresh key at the end of the destination team, since fractional keys of two teams could collide.
- **`specDocId`.** The field does not exist yet; the docs layer clears it on a move when it adds it.
- **Idempotency.** The client's `operationId` is the `enter` operation's id (the `exit` is `<id>:exit`); a retry returns the first answer and writes nothing.
- **Activity.** The `enter` patch carries `move`, a summary with display names next to ids (teams, status, mapped and dropped labels, dropped project and assignee, the dropped sprint's id and an expired lease), so the history reads without the old team's rows. `listIssueActivity` returns one `move` entry per move, ordered by the issue's `rev` (the scopes' `seq` counters are independent), and the peek drawer prints it (`describeMove`). Clients drop `move` from the stored row.
- **Not covered here.** There is no move control in the web or desktop UI yet, and a changeset has no `move` op: an open changeset op that names the old team fails at publish with `ACCESS_LOST` (its target is no longer in the scope the op names), as it does for any target that left its scope. Sub-issues do not follow their parent.

## Private drafts

A member prepares several issue changes in a **changeset** and publishes them all at once, or none. A changeset and its operations live in the owner's `user:<memberId>` scope (tables `changesets` and `changesetOps`, both `scoped` in `lib/policy.ts`), so nobody else reads them: owners and admins get `null` from `getChangeset` and an empty `listMyChangesets`, and `appendChangesetOp`, `discardChangeset` and `publishChangeset` answer `NOT_FOUND` for an id they cannot see.

- **Drafting.** `createChangeset` (name 1 to 120, `source` of `app`, `cli`, `mcp` or `file`), then `appendChangesetOp` for `create`, `update` or `archive` of an issue. An op records the target scope (`team:<id>`, which the caller must be able to write), the issue's `baseRev` (or `unknownBase: true`) and the patch. Append checks shape only; values are checked at publish. A changeset holds at most 100 ops, and ops are never deleted, so `seq` equals `opCount`.
- **Publishing.** `publishChangeset` runs in one mutation, ops in `seq` order, through `applyIssueCreate`, `applyIssueUpdate` and `applyIssueArchive` with the owner as actor, the changeset's `source` and the operation id `<publish operationId>:<seq>`. Each op first re-checks that the target scope is still writable (else `ACCESS_LOST`), that the target is still readable in that scope (else `ACCESS_LOST`), and that its `baseRev` equals the issue's `rev` when the publish first touched it (else `CONFLICT` with `reason: "stale"`; several updates of one issue share a `baseRev` and all apply). Any failure carries the failing op's `opSeq` and rolls the whole mutation back. A retry with the same `operationId` returns the same `{ seq, targetId, key }` list without writing.
- **States.** `open`, `published`, `discarded`. Only an open changeset takes ops, a discard or a publish (`CONFLICT` with `reason` of `discarded`, `published` or `empty`).
- **Replica.** The web and the desktop both draft from the replica and through the outbox with the same `useReplicaDraft` hook (see [scoped-sync](scoped-sync.md) and [desktop-tauri](desktop-tauri.md#private-drafts)). Publish and Discard stay live calls.
- **Operations.** `createChangeset` writes `create`, `appendChangesetOp` an `update` of the changeset root (entity `changesetOp`, patch = the new row plus `opCount`), `discardChangeset` an `archive`, `publishChangeset` an `update` plus the issue operations.
- **Error order.** `NOT_FOUND`, `FORBIDDEN`, `VALIDATION`, `CONFLICT`. A replay lookup by `operationId` runs after the access checks and compares the stored operation's root, scope and entity.

## Decisions

- **One counter row serializes issue numbers**: every `createIssue` writes the workspace's counter row, so Convex's serializable mutations hand out distinct numbers with no extra locking. _Rejected:_ per-team counters (keys would repeat across teams). _Reopen when:_ per-team keys are wanted or contention on the counter is measured.
- **Seven default statuses, new issues start in Backlog**: matches the v5 board columns without a template system. Spec Review sits in the `unstarted` category. _Rejected:_ no defaults (every team would have to build its own board). _Reopen when:_ teams need status templates.
- **A status is renamed and moved, never deleted**: deleting needs a replacement status and a rule for issues that point at it. _Rejected:_ `deleteStatus` now. _Reopen when:_ a screen offers it.
- **Drafts publish through the issue write functions, not through copies**: one place validates an issue, so a draft cannot publish something a direct write would refuse. _Rejected:_ a separate publish validator. _Reopen when:_ a draft needs a rule direct writes do not have.
- **Op types are `create`, `update` and `archive`**: issues are archived, never deleted, and moving an issue is its own mutation (`moveIssue`), not a changeset op. _Rejected:_ `delete`, and `move` as a draft op (a move touches two scopes and the lease and membership checks, which a draft cannot preview). _Reopen when:_ a draft needs to include a move.
- **Several updates of one issue share the `baseRev`**: publish compares each against the rev the publish started from, so a draft's second edit is not stale because of its first. _Rejected:_ chaining each op's `baseRev` to the previous one (the client would have to predict revs). _Reopen when:_ ops can reorder.
- **The draft overlay is computed in the client, not stored**: `buildBoard` merges the open changeset's ops over the live rows on every render, so there is no second copy to keep equal. _Rejected:_ a server "preview" query that applies the ops (a second code path that could disagree with publish). _Reopen when:_ a draft grows past the 100-op cap or needs a rule only the server knows.
- **Desktop drafts read the replica; the writes go through the outbox; Publish and Discard are online only**: the changesets are already in the member's `user:` scope, so a draft survives a restart and can be built offline, while publishing needs the server's re-check. `appendChangesetOp` names the op row after the call's `operationId` so the optimistic row is replaced rather than duplicated. _Rejected:_ live queries as on the web (no drafts offline). _Reopen when:_ members need to publish offline.
- **Draft cards are not clickable**: a draft create has no key or server row to peek at yet. _Rejected:_ a peek on the op itself (it would need its own edit path through `appendChangesetOp`). _Reopen when:_ users ask to edit a drafted issue before publishing.
- **A move keeps the parent and workspace projects, and takes a fresh `sortKey`**: a parent may be in another team and only its readers see it, a workspace project is valid in every team, and fractional keys of two teams could collide. _Rejected:_ clearing everything outside the destination (it lost data the issue could still use), and keeping the source `sortKey`. _Reopen when:_ a reader of the new team is confused by a parent they cannot open.
- **A move is refused while an agent lease is active**: the agent works against the issue's current team and would write into a scope it no longer reads. Force release is a separate action (`issues:releaseLease`), and a move afterwards succeeds. _Rejected:_ moving and revoking the lease (the agent would learn only when its next call failed). _Reopen when:_ a move should force-release a lease itself.
- **Today and This week are computed in the client from the replica, on a minute clock**: `useClock` re-reads the date every 60 seconds and on `visibilitychange` and `focus`, and re-renders only when the civil date or a lease's minutes left changed, so an issue due today moves to Overdue within a minute of local midnight and at once after a sleep. _Rejected:_ a timer scheduled for the next midnight (a timer set before a sleep fires late, and a zone change needs a second one), and a server query (it would not work offline). _Reopen when:_ the viewer's issues are no longer all in the replica, or a view needs second precision.
- **The zone is the member's, then the workspace's, then `UTC`, and nothing is written on read**: `memberPrefs.timezone`, then `workspaces.timezone`, then `UTC`; a stored name the runtime rejects falls through with a notice. _Rejected:_ saving the device zone on first open (two devices in different zones would overwrite each other, and a laptop's travel would change the member's days). _Reopen when:_ members ask for a zone per device.
- **Both peeks edit the dates through the status write path**: the start and due date inputs call the same `issues:updateIssue` (or, in draft mode, an `update` op) with `null` to clear, and a start after the due date shows an inline error and sends nothing. _Rejected:_ validating only on the server (an offline edit would queue and then be rejected, and the rejected drawer is a poor place to learn a date was out of order). _Reopen when:_ a date rule needs data the client does not hold.
- **The preferences screen is not under Settings on the web**: Settings is the admin-only Members page, and every member needs the zone and the week start, so the screen is its own route linked from the sidebar for everyone. On the desktop it is a card in the Settings tab, below the device settings, because that page also renders signed out. _Rejected:_ a tab inside Settings → Members (a member could not reach it). _Reopen when:_ Settings gets a member-level page.
