- **Status:** built on its stack branches, not shipped (2026-12-18). Tracker: [NIW2-1002](https://linear.app/niway/issue/NIW2-1002/rumik-sprints-with-manual-and-scheduled-rollover-layer-6). Follow-up: [NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar) (sprint bands on the month calendar).
- **Parent:** [scoped data model design](2026-12-09-scoped-data-model-design.md), Layers table row 6, section 8, AC14, open questions 1 and 8.
- **Records:** this spec is temporary. The decisions below move to `docs/features/sprints.md` as each PR ships, and the last PR of the stack deletes this file.

# Layer 6: sprints with manual and scheduled rollover

## Summary (one minute)

A team lead or admin creates sprints (a name, a start date and an end date) for a team. A member puts an issue in a sprint from the issue peek. When a sprint ends, every issue that is not completed or canceled moves to the next sprint of the team, or out of any sprint when there is none. This happens on its own, an hour or less after the end date passes in the team's time zone, and a lead can also close a sprint by hand at any time. Closing twice changes nothing.

Sprints sync like saved views: a new `sprints` table in the team scope, a root kind, a policy, a bootstrap entry, and the schema upgrade guard re-bootstraps a scope once. Web and desktop get a Sprints screen for each team and a Sprint property in the issue peek.

The build is two PRs in one `gh stack`: 6.1 the data model, rollover and cron (no UI), and 6.2 the screens. Sprint bands on the month calendar are not built here; the calendar belongs to Layer 5b.2, and [NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar) depends on both.

### Decisions (assumptions the owner can veto)

| #   | Decision                                                                                                                                                                                         | Why                                                                                                                                                                                                                           | Reopen when                                                  | Lands in                       |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------ |
| 1   | The name is `sprint` in code and in the interface                                                                                                                                                | Source: open question 1 of the parent spec.                                                                                                                                                                                   | The owner prefers cycle or iteration                         | `docs/features/sprints.md`     |
| 2   | A team's time zone is `teams.timezone`, then `workspaces.timezone`, then `UTC`; a lead or admin sets it with `teams:updateTeam`. This layer has no screen to set it                              | Source: open question 8. The `teams.timezone` field exists since Layer 2 and nothing wrote it. Your call. The setter is one optional argument; a team settings control is left out so the Sprints screen only shows the zone. | A team asks to change its zone in the UI                     | `docs/features/sprints.md`     |
| 3   | A sprint is due when the team's civil date is after `endsOn`; the date is computed at run time from the current zone, never stored as a UTC instant                                              | Source: section 8 (DST and zone changes stay right). Reuses `civilDateInZone`.                                                                                                                                                | Never expected                                               | `docs/features/sprints.md`     |
| 4   | The scheduled job is an hourly cron. It reads only open sprints with `endsOn` on or before today's UTC date, then checks each team's zone                                                        | Your call. A sprint ends at the team's midnight, which differs by zone, so one daily run cannot fit every team. An hour is the lateness a member can notice without the cron costing anything: it reads one index range.      | A team needs the rollover at the minute                      | `docs/features/sprints.md`     |
| 5   | Create, rename, reschedule, close and archive need a lead of that team or an admin, are member-only (an agent never governs) and are online-only direct mutations, not outbox writes             | Your call. The server numbers a sprint and checks overlap against every other sprint, which an offline client cannot do. `moveIssue` already works this way. Rejected: an optimistic outbox row with a guessed `number`.      | Teams plan sprints offline                                   | `docs/features/sprints.md`     |
| 6   | Putting an issue in a sprint is an ordinary `issues:updateIssue` patch (`sprintId`, or `null`), so it uses the outbox, drafts and agent access like any other field                              | Your call. The field has existed on issues since Layer 3a, and an agent assigning work to a sprint is a content write. Rejected: a separate `assignSprint` function.                                                          | Sprint assignment needs a rule an issue patch cannot express | `docs/features/sprints.md`     |
| 7   | An issue goes only into an open sprint of its own team. Closed and archived sprints refuse a new assignment; an issue may still leave one                                                        | Source: AC14 and the team-move rule. A closed sprint is history.                                                                                                                                                              | Never expected                                               | `docs/features/sprints.md`     |
| 8   | Completed and canceled issues stay in the sprint they finished in; only unfinished ones move                                                                                                     | Source: section 8. Past sprints stay legible in the issue's activity and in the closed sprint's list.                                                                                                                         | A sprint report needs finished counts without the activity   | `docs/features/sprints.md`     |
| 9   | Rollover works in batches of 50 issues, marks the sprint `closingAt` and fixes its target (`rolloverToSprintId`) first, then sets `closedAt` after the last batch; each batch schedules the next | Source: section 8. A mid-way failure leaves a `closing` sprint that the hourly cron resumes from the start. A moved issue no longer carries the sprint, so resuming is safe.                                                  | Rollover batches need a cursor stored on the row             | `docs/features/sprints.md`     |
| 10  | A rollover writes through the raw database and ignores issue leases; its operations are attributed to `system` for the cron and to the closing member for a manual close                         | Your call. The sprint is a container; an agent's hold on an issue is about its content. The activity names who rolled the issue. Rejected: skipping leased issues, which would leave a sprint that can never close.           | A lease must protect its issue from a rollover               | `docs/features/sprints.md`     |
| 11  | A sprint is archived, never deleted, and only when it holds no issue; sprints never overlap (inclusive dates, closed ones count, archived ones do not); a sprint lasts at most 366 days          | Source: `OPERATION_KINDS` has no delete. Your call: the empty-sprint rule and the 366-day cap. They keep a typo from stranding issues and a wrong year from blocking every later sprint.                                      | Teams ask to archive a sprint that holds issues              | `docs/features/sprints.md`     |
| 12  | `sprints` is a team-scope synced table with `number` (per team, assigned by the server), `name?`, `startsOn`, `endsOn`, `closingAt?`, `closedAt?`, `rolloverToSprintId?`                         | Source: parent spec section 3.2, plus the two rollover fields. Same shape as `views`: `ROOT_KINDS`, `ENTITY_TABLES`, `BOOTSTRAP_TABLES.team`, policy `rule`.                                                                  | Sprints need a workspace scope                               | `docs/features/scoped-sync.md` |
| 13  | An issue's activity shows a sprint change with the sprint's name (`Sprint 12 → Sprint 13`), resolved when the activity is read; a rollover entry says `rolled over`                              | Source: section 8 (the activity shows the rollover). A sprint row is never removed, so its name can be read later.                                                                                                            | Sprint names need to be frozen in the operation              | `docs/features/sprints.md`     |
| 14  | The Sprints screen and the Sprint property cover warm teams only; an admin who is not in the team sees the sprints read-only with the same notice as the views                                   | Source: the warm-teams decision in [views](../features/views.md). The replica holds only warm scopes.                                                                                                                         | Admins often manage teams they have not joined               | `docs/features/sprints.md`     |
| 15  | Sprint bands on the month calendar are not built; no calendar or views file is edited                                                                                                            | Source: the owner's instruction (the calendar is being built in parallel). [NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar) depends on this layer and on the calendar.          | The calendar ships                                           | `docs/features/sprints.md`     |

**Open questions:** none. Every question was turned into a row above.

**Out of scope:** sprint bands on the month calendar, sprint analytics (burndown, velocity), a team settings control for the zone, creating an issue straight into a sprint (assign it from the peek), sprint goals, auto-creating the next sprint, and an offline sprint editor.

## Release strategy

Each PR keeps `main` green. 6.1 adds a table, a cron and server functions that no client calls yet, so a deploy of 6.1 alone is inert: the schema upgrade guard re-bootstraps a scope once on the first build that syncs `sprints`, and a scope with no sprint rows is empty. 6.2 adds the screens. Both PRs need the Convex schema push; no environment variable changes. Rolling back 6.2 leaves 6.1 working with no UI.

## Layers

| #   | PR  | Status          | What it builds                                                                                                                                                                                                            | Criteria            | Risk      |
| --- | --- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------- |
| 6.1 | 1   | Built on branch | `@rumik/domain/sprints`, the `sprints` table and sync wiring, `sprints:*` functions, `updateIssue` `sprintId`, batch rollover, the hourly cron, `teams:updateTeam` `timezone`, activity names, `docs/features/sprints.md` | AC1–AC8, AC10, AC11 | 🟡 Medium |
| 6.2 | 2   | Built on branch | `useTeamSprints` and `useSprintActions` in `@rumik/sync-react`, the shared `SprintsPanel` and the Sprint peek property in `@rumik/web-ui`, the web team route and the desktop tab, captures                               | AC9                 | 🟢 Low    |

## Acceptance criteria

- [ ] **AC1** A lead or admin creates a sprint with a name (optional), `startsOn` and `endsOn`; the server numbers it per team. An agent, a plain member and a member of another team are refused.
- [ ] **AC2** Two sprints of one team never overlap (inclusive dates, closed ones count, archived ones do not); `endsOn` is not before `startsOn`; a sprint lasts at most 366 days. Updating a sprint obeys the same rule and a closed sprint cannot be updated.
- [ ] **AC3** An issue is in at most one sprint, in a sprint of its own team that is not closed, closing or archived; a patch with `null` takes it out. A sprint of another team is refused.
- [ ] **AC4** `closeSprint` moves every unfinished issue to the next unclosed sprint of the team that starts after this one ends, or clears the sprint when there is none; completed and canceled issues stay.
- [ ] **AC5** Running the close a second time, by hand or by the cron, changes nothing: no operation, no rev bump.
- [ ] **AC6** The cron closes a sprint once the team's civil date is after `endsOn`, using the team's current zone (the team zone, then the workspace zone, then `UTC`), across a DST change and a zone change; it never closes a sprint that has not ended.
- [ ] **AC7** A rollover of more than one batch finishes across scheduled continuations, and a sprint left `closing` is resumed by the cron.
- [ ] **AC8** Each moved issue gets an operation attributed to `system` (cron) or the closing member (manual), and its activity names both sprints. An archived sprint holds no issue; an empty sprint archives, a sprint with issues is refused.
- [ ] **AC9** Web and desktop list a team's sprints (state, dates, issue count), create, rename, reschedule, archive and close one, and set the Sprint property in the issue peek, all from the replica.
- [ ] **AC10** `sprints` is a synced table: a client that built before it re-bootstraps once; the feed carries create, update and archive; an agent reads and never writes it; `bun run verify` is green.
- [ ] **AC11** `teams:updateTeam` sets or clears the team's time zone for a lead or admin and refuses an unknown zone name.

## Design detail

### Data

`sprints` (team scope, `rootFields`): `teamId`, `number`, `name?`, `startsOn`, `endsOn` (civil dates), `closingAt?`, `closedAt?`, `rolloverToSprintId?`. Indexes: `by_logical_id`, `by_ws_scope`, `by_ws_team` (`workspaceId`, `teamId`, `startsOn`) and `by_open_end` (`closedAt`, `endsOn`, for the cron). `issues` gains the index `by_ws_sprint` (`workspaceId`, `sprintId`).

### State

`sprintState(sprint, today)` in `@rumik/domain/sprints`: `closed` (`closedAt`), `closing` (`closingAt`), `upcoming` (`today < startsOn`), `active` (`startsOn ≤ today ≤ endsOn`), `ended` (`today > endsOn`, not yet closed, the cron will close it within the hour). `nextSprint(sprints, sprint)` is the open one with the smallest `startsOn` after `sprint.endsOn`. `overlaps` and `validateSprintDates` live in the same module so the web form and the server judge the same way.

### Functions (`convex/sprints.ts`, model in `convex/model/sprints.ts` and `convex/model/sprintRollover.ts`)

- `createSprint`, `updateSprint`, `archiveSprint`, `closeSprint`: guarded mutations, class `governance`.
- `rolloverBatch` (internal): `{ sprintId, actorMemberId?, cursor? }`; reads 50 issues of the sprint by `by_ws_sprint`, moves the unfinished ones, schedules itself with the page cursor, and sets `closedAt` after the last page.
- `closeDueSprints` (internal): the hourly cron; selects `by_open_end` with `closedAt` unset and `endsOn ≤ UTC today`, resolves each team's zone, and starts a rollover for a due or `closing` sprint.

### Policy

`sprints`: read when the scope is readable (an agent reads it too); insert and modify only for a member who is an admin or a lead of the team. Rollover writes with the raw database, like `leases:expire`.

### Screens (6.2)

A Sprints screen per team: the open sprints first (active, upcoming, ended), then closed ones, each with dates, the issue count and the zone note; a lead sees New sprint, rename, reschedule, archive and Close sprint (with a confirm that says where unfinished issues go). The issue peek gets a Sprint property (open sprints of the team). The design follows the v5 tokens already used by the Projects section and the views switcher; `cs-apply-taste` decides the visuals.
