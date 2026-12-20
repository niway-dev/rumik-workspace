---
title: Sprints
description: A team's sprints, the Sprint property on an issue, and the rollover of unfinished issues when a sprint ends, by hand or by the hourly job
lastVerified: 2026-12-18
paths:
  - packages/domain/src/sprints
  - packages/convex-api/convex/sprints.ts
  - packages/convex-api/convex/crons.ts
  - packages/convex-api/convex/model/sprints.ts
  - packages/convex-api/convex/model/sprintRollover.ts
  - packages/convex-api/convex/model/issues.ts
  - packages/convex-api/convex/model/teams.ts
  - packages/sync-react/src/sprints.ts
  - packages/web-ui/src/components/rumik/sprints-panel.tsx
  - apps/fullstack-fn-and-convex/src/components/sprints
  - apps/desktop-tauri/src/features/sprints
---

# Sprints

> **Status:** built on its stack branches, not shipped (2026-12-18). Layer 6.1 (the data model, the rollover and the cron) and Layer 6.2 (the web and desktop screens and the Sprint property in the peek) are open pull requests. Sprint bands on the month calendar are a separate follow-up ([NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar)).

## What it does

A **sprint** is a time box of one team: an optional name, a start date and an end date. A team lead or an admin plans them; a member puts an issue in one from the issue peek; when a sprint ends, every issue that is not completed or canceled moves to the team's next sprint, or out of any sprint when there is none.

- **Create, rename, reschedule, archive.** A lead of the team or an admin; never an agent. The server numbers each sprint within its team (`Sprint 1`, `Sprint 2`) and refuses dates that overlap another sprint.
- **Create into a sprint.** `issues:createIssue` accepts an optional `sprintId`, checked like the patch below (a sprint of the issue's team, otherwise `VALIDATION`), except that a sprint of the team that is no longer open, closed or archived between the prefill and a possibly offline sync, is dropped and the issue is created outside any sprint instead of being rejected whole; the New issue dialog sends the team's current sprint. A `create` patch in a private draft carries it too.
- **Assign.** `issues:updateIssue` with `sprintId` (a sprint id, or `null` to leave). It is an ordinary issue patch, so it uses the outbox and an agent may do it too.
- **Close.** A lead or admin closes a sprint by hand with `sprints:closeSprint`, and an hourly job closes every sprint whose last day has passed in its team's time zone. Both run the same idempotent rollover; closing twice changes nothing.

## How it works

1. **Dates are civil dates (`YYYY-MM-DD`), judged in the team's zone.** `@rumik/domain/sprints` holds the pure rules: `sprintState` (`upcoming`, `active`, `ended`, `closing`, `closed`), `validateSprintDates` (real dates, not backwards, at most 366 days, no overlap), `nextSprint`, `isSprintDue` and the zone chain. The server and the forms judge dates the same way because they call the same functions.
2. **The zone is resolved when the job runs**: `teams.timezone`, then `workspaces.timezone`, then `UTC`. A sprint is due when the team's civil date is after `endsOn` (that is `endsOn` at `24:00`), so a DST change or a changed zone moves the moment and nothing is stored in UTC. `teams:updateTeam` takes an optional `timezone` (a name, or `null` to inherit); there is no screen for it yet.
3. **Closing is a rollover in batches.** The first batch marks the sprint `closingAt` and fixes `rolloverToSprintId` (the earliest open sprint that starts after this one ends, or none). Each batch moves up to 50 unfinished issues of the sprint, ordered by `_creationTime` from a cursor, and schedules the next. The batches skip finished and archived issues and a member may reopen one meanwhile, so a rollover of more than one batch ends with a `verifying` pass that reads the sprint from the start again; the pass that reaches the end sets `closedAt`. A moved issue leaves the sprint's index range, so starting again after a failure skips what already moved.
4. **Two entry points, one routine.** `closeSprint` (a guarded mutation) only authorizes the caller and schedules `rolloverBatch` as that member; the hourly `closeDueSprints` finds due sprints through `by_open_end` (`archivedAt`, `closedAt`, `endsOn`), checks each team's zone exactly, and schedules the same batch as `system`; it reads the range a page of 100 at a time and schedules the next page, because sprints not due yet (a zone behind UTC) share the range. A sprint left `closing` for more than ten minutes is resumed with the actor of its "closing started" operation (the member of a manual close, else the system), by the next run or, for an early manual close whose last day is still ahead, by `resumeStalledRollover`, a watchdog `closeSprint` schedules.
5. **Attribution.** Every moved issue and each state change of the sprint is an operation in the team's feed, attributed to the closing member or to `system`, so the activity shows who rolled the issue over.
6. **Sync.** `sprints` is a team-scope table (`ROOT_KINDS.sprint`, `ENTITY_TABLES`, `BOOTSTRAP_TABLES.team`). A scope that was warm before the build re-bootstraps once through the sync-schema upgrade guard, and a scope with no sprint is empty.

## Screens

- **Sprints screen, one per team, on the web (`/w/$slug/team/$teamKey/sprints`) and the desktop (a `sprints` tab).** Both render the shared `SprintsPanel` from `@rumik/web-ui` (plain props: the open sprints, then the closed ones, with create, edit, close and archive) and read the rows from the replica through `useTeamSprints(teamId)` in `@rumik/sync-react`. The sidebar shows a Sprints row under each team, between Issues and Docs, because both apps pass `options.sprints`.
- **Writes are direct online mutations** (`useMutation` on the web, `client.mutation` on the desktop). A refusal such as an overlap shows above the list through `sprintErrorMessage`, which keeps the server's message for `VALIDATION` and `CONFLICT` where `errorCopy` would hide it behind generic copy. Offline, the desktop says a connection is needed.
- **Closing asks first.** The confirmation says where the unfinished issues go (`move to Sprint 3`) or that they will have no sprint because no later sprint exists. After it, the sprint reads `Closing` until the rollover finishes.
- **New sprint defaults** come from `defaultSprintDates`: the day after the last open sprint ends, or today, for 14 days.
- **Sprint property in the issue peek**, on both apps, shown when the team has a sprint or the issue is in one. It offers `No sprint` and the open sprints; the sprint of an issue that is closed or archived stays visible and selected. It is a normal issue patch (`sprintId`), so it also works inside a private draft's `update` op (the draft field whitelist accepts it).
- **Activity names the sprint**: the peek resolves `sprintId` in a patch to the sprint's label from the replica.
- Only a lead of the team or an admin sees the controls; anyone else gets a read-only list and a notice. A member who has not joined the team sees `Join <team> to see its sprints` on the web. The web screen waits for the server's team answer rather than the replica's, because only the server's carries the member's role; and sprints sync to the team's members, so an admin outside the team has no replica of them (the issue peek hides its Sprint row for that admin).

## Contracts

| Function                                   | Who                      | Notes                                                                                   |
| ------------------------------------------ | ------------------------ | --------------------------------------------------------------------------------------- |
| `sprints:createSprint`                     | team lead, admin         | `{ teamId, name?, startsOn, endsOn }`; returns `{ sprintId }`; replays an `operationId` |
| `sprints:updateSprint`                     | team lead, admin         | name, dates; an open sprint only; a no-op writes nothing                                |
| `sprints:archiveSprint`                    | team lead, admin         | only an open sprint that holds no live issue (`CONFLICT`, `reason: "notEmpty"`)         |
| `sprints:closeSprint`                      | team lead, admin         | returns `{ scheduled }`; a closed sprint or a replay returns `scheduled: false`         |
| `issues:createIssue` `sprintId`            | anyone who can create    | an open sprint of the issue's team; omitted means no sprint                             |
| `issues:updateIssue` `sprintId`            | anyone who can edit      | an open sprint of the issue's team; `null` always allowed                               |
| `teams:updateTeam` `timezone`              | team lead, admin         | an IANA name or `null`; an unknown name is `VALIDATION`                                 |
| `sprints:rolloverBatch` (internal)         | the scheduler            | `{ sprintId, actorMemberId?, operationId?, cursor?, verifying? }`                       |
| `sprints:closeDueSprints` (internal)       | the hourly cron          | `{ cursor? }`: one page of 100 candidates, then schedules the next page                 |
| `sprints:resumeStalledRollover` (internal) | `closeSprint`'s watchdog | `{ sprintId, attempt }`: resumes a stale `closing` sprint, six tries ten minutes apart  |

## Decisions

- **The name is `sprint` in code and in the interface.** Source: open question 1 of the scoped data model. _Reopen when:_ the owner prefers cycle or iteration.
- **A sprint is due when the team's civil date is after `endsOn`, computed at run time from the current zone, never stored as a UTC instant.** DST and a changed zone stay right with no migration. _Rejected:_ a stored UTC end instant. _Reopen when:_ never expected.
- **The scheduled job is an hourly cron.** A sprint ends at the team's midnight, which differs by zone, so one daily run cannot fit every team; an hour is a lateness a member barely notices and the job reads one index range. _Rejected:_ a daily cron; a scheduled function per sprint (it goes stale when dates or the zone change). _Reopen when:_ a team needs the rollover at the minute.
- **Create, rename, reschedule, close and archive are member-only, online-only direct mutations, not outbox writes.** The server numbers a sprint and checks overlap against every other sprint, which an offline client cannot do. They are `governance` in `lib/functionClasses.ts`, so an agent is refused first. _Rejected:_ an optimistic outbox row with a guessed `number`. _Reopen when:_ teams plan sprints offline.
- **Putting an issue in a sprint is an ordinary `issues:updateIssue` patch.** The field has existed on issues since Layer 3a, and an agent assigning work to a sprint is a content write. _Rejected:_ a separate `assignSprint` function. _Reopen when:_ assignment needs a rule an issue patch cannot express.
- **An issue goes only into an open sprint of its own team; an issue may still leave a closed one.** A closed sprint is history. _Reopen when:_ never expected.
- **Completed and canceled issues stay in the sprint they finished in; only unfinished ones move.** Past sprints stay legible in the closed sprint's list. _Reopen when:_ a sprint report needs finished counts without the activity.
- **A rollover works in batches of 50, marks the sprint `closing` and fixes its target first, then sets `closedAt` after the last batch; each batch schedules the next.** A mid-way failure leaves a `closing` sprint that the cron resumes (or, for a close made before the last day, the watchdog `closeSprint` schedules), as the member who started it. _Reopen when:_ a rollover needs a cursor stored on the row.
- **A rollover writes through the raw database and ignores issue leases; its operations are attributed to `system` (cron) or the closing member (manual).** A sprint is a container and a lease is about an issue's content. `closeSprint` authorizes in the guard and the work runs in the internal job, because an admin who is not in the team could not write the team's issues through the policy db. _Rejected:_ skipping leased issues, which would leave a sprint that can never close. _Reopen when:_ a lease must protect its issue from a rollover.
- **A sprint is archived, never deleted, and only when it holds no live issue; sprints never overlap (inclusive dates, closed ones count, archived ones do not); a sprint lasts at most 366 days.** `OPERATION_KINDS` has no delete. The empty-sprint rule and the cap keep a typo from stranding issues and a wrong year from blocking every later sprint. _Reopen when:_ teams ask to archive a sprint that holds issues.
- **`sprints` is a team-scope synced table, read by an agent and written only by a lead or an admin.** `rule` mode with `canWriteSprint`; `issues` gains the `by_ws_sprint` index. _Reopen when:_ sprints need a workspace scope.
- **A team's zone has a setter and no screen.** `teams.timezone` has existed since Layer 2 and nothing wrote it; the Sprints screen only shows the zone. _Reopen when:_ a team asks to change its zone in the UI.
- **The Sprints screen is replica-driven and its writes are not.** The list, the counts and the next sprint come from the replica so the screen opens offline and updates live; every write is a direct mutation for the numbering and overlap reason above. _Reopen when:_ teams plan sprints offline.
- **The sidebar Sprints row is opt-in (`options.sprints`).** A shared builder serves other screens that have no Sprints route, so each app turns the row on. _Reopen when:_ every app has the screen.
- **A private draft may set `sprintId` on an existing issue, but cannot create a sprint.** A sprint is a governed, numbered row, not draft content. _Reopen when:_ a draft needs to plan a whole sprint.
- **The Sprint row in the peek is hidden while the team has no sprint and the issue is in none.** A property with no choice is noise. _Reopen when:_ teams want a prompt to create their first sprint from the peek.
- **Sprint bands on the month calendar are not built here.** The calendar is its own layer. _Reopen when:_ the calendar ships ([NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar)).

## Gotchas

- **The web route tree is generated and committed.** Adding the Sprints route changes `routeTree.gen.ts`; regenerate it and keep the Start `Register` footer.
- **`errorCopy` lets a code's copy win over the server message**, so a sprint overlap shows as generic text unless the screen uses `sprintErrorMessage`.

- **A closed sprint's unfinished issues are not in it any more**, so the closed sprint's list shows only what finished there. Where an issue went is in its activity.
- **`ctx.sys.db` cannot read sprints or issues**; it only reaches the server-only tables. The guard offers `ctx.sys.sprintHasIssues` for the one raw read the model needs.
- **Replaying `closeSprint` with the same `operationId` is safe** because the "closing started" operation carries it, but two different ids for one sprint both schedule a batch. The batches are idempotent, so the second finds the sprint closed.
- **The cron only schedules**, so a sprint with thousands of issues never makes the hourly mutation large.
