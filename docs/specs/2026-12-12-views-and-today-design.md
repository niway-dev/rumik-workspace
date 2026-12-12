- **Status:** proposed (2026-12-12). Tracker: none yet.
- **Parent:** this is the Layer 5 delta of the approved [scoped data model spec](2026-12-09-scoped-data-model-design.md) (its Layers row 5, §3.3, §8, AC9 and AC21). The sync-schema upgrade guard that row 5 used to hold shipped in PR #38 and is out of scope here.

## Summary (one minute)

Layer 5 gives members saved views and a personal answer to "what do we have today, and what is due tomorrow". It splits in two. **5a** adds saved views (private or shared with one team), pins, a default view per team and synced member preferences, drawn as the v6 pill switcher. **5b** adds two personal views across all of the member's teams, **Today and tomorrow** and **This week**, plus a simple **month calendar** layout where dragging an issue changes its due date. There is no hour grid, no Google sync and no issue timeline. Today and This week need no new server data: they are queries over the issues assigned to the member, already in the local replica.

```mermaid
---
title: Which group does an issue assigned to me land in? (proposal)
---
flowchart TD
  A[Issue assigned to me] --> B{Completed or canceled?}
  B -- yes --> X[Not shown]
  B -- no --> C{Due date before today?}
  C -- yes --> O[Overdue]
  C -- no --> D{Due today, or status is started or review?}
  D -- yes --> T[Today]
  D -- no --> E{Due tomorrow?}
  E -- yes --> M[Tomorrow]
  E -- no --> X
```

"Today" is the date in the member's time zone: `memberPrefs.timeZone`, else the workspace's zone.

## What changes

| Thing              | Today (on `main`)                                       | After                                                                         |
| ------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Saved views        | None; a team screen has a fixed list and board          | `views` rows, private or team-shared, evaluated on the client                 |
| Pins, default view | None                                                    | `pins` and `teamPrefs` in the member's scope                                  |
| Member preferences | `autoStartOnBranchCopy` in each device's `localStorage` | `memberPrefs` synced in `user:<memberId>`: branch copy, time zone, week start |
| "What's on today"  | None                                                    | Today and tomorrow view, across the member's teams, with the agent lease      |
| Week planning      | None                                                    | This week view, grouped by day                                                |
| Calendar           | Planned as calendar plus issue timeline layouts         | Month layout of a saved view only; issue timeline removed                     |

## Decisions

| #   | Decision                                                                                                                                                                                                            | Why                                                                                                                                                                                                                                                                                                                             | Reopen when                                                               | Lands in                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------- |
| 1   | Layer 5 ships as four PRs: 5a.1 data and evaluator, 5a.2 views UI, 5b.1 Today and This week, 5b.2 month calendar                                                                                                    | 5b needs the evaluator and `memberPrefs` of 5a.1; each PR stays reviewable. Rejected: one Layer 5 PR (schema, sync, two apps and four screens at once)                                                                                                                                                                          | A row turns out smaller than a day of work                                | `docs/features/views.md`         |
| 2   | No complex calendar: a month grid of issues on `dueDate`, drag changes the date; no hours, no week or day grid, no external calendar sync                                                                           | The owner's call after the research below: Linear has no native calendar, Notion's is a database layout, Obsidian's core is the daily note. Rejected: an hour grid or Google sync (a meeting product Rumik is not)                                                                                                              | Members ask to schedule work in hours, or meetings become a feature       | `docs/features/views.md`         |
| 3   | The issue-level timeline is removed; the `timeline` layout value does not exist                                                                                                                                     | Issue bars from `startDate` to `dueDate` plan individual tasks, a need nobody stated. Rejected: keeping it planned "for later" (dead code paths in the layout union)                                                                                                                                                            | A project roadmap is needed (projects as bars over time)                  | `docs/features/views.md`         |
| 4   | Today and This week are presets in code over the shared filter evaluator, personal and cross-team, never stored rows and never shared                                                                               | "Assigned to me" must resolve per viewer, and the data is already in the replica. Rejected: a server query `issues:myDay` (duplicates the replica and fails offline on the desktop)                                                                                                                                             | Members want to save or share a variant of Today                          | `docs/features/views.md`         |
| 5   | Today's groups, in precedence: Overdue (due before today), Today (due today, or status category `started` or `review`), Tomorrow (due tomorrow); completed and canceled are hidden                                  | The owner's definition of "qué tenemos hoy y qué hay para mañana"; precedence puts each issue in one group. Rejected: in-progress issues under their due day (work in hand would disappear from Today)                                                                                                                          | Members ask to see what they finished today                               | `docs/features/views.md`         |
| 6   | "Today" is computed in the viewer's zone, `memberPrefs.timeZone`, else `workspaces.timezone`, else `UTC`, also for relative filters in team views. Team zones stay for server jobs (sprint close)                   | Today is a property of the person looking; one rule keeps Today and a team view from disagreeing for the same member. Rejected: the team's zone for team views (a member in two teams would get two "todays"); the device zone read live (web and desktop on two machines can disagree, and nothing on the server could use it) | A screen must show a team-wide "today", such as a sprint board's last day | `docs/features/views.md`         |
| 7   | The week starts on `memberPrefs.weekStartsOn`, default Monday; it is not derived from the locale                                                                                                                    | One stored value gives the same week on every device. Rejected: the locale's first day (`Intl.Locale` `getWeekInfo` is not in every browser the web serves, per MDN, and two devices with different locales would split the week)                                                                                               | Members complain the default is wrong for their region                    | `docs/features/views.md`         |
| 8   | This week shows Overdue, one group per day from today to the week's last day, and "In progress, no date this week"                                                                                                  | Past days would only hold overdue open issues, which Overdue already lists. Rejected: drawing past days empty                                                                                                                                                                                                                   | Members want a weekly review of finished work                             | `docs/features/views.md`         |
| 9   | Both views draw an agent-lease slot from the `lease` already on the issue row, hidden when absent or expired                                                                                                        | The lease field rides the feed today (`toLogicalRow` strips only `tokenHash`), so 5b needs nothing from Layer 8a; it lights up when 8a writes leases                                                                                                                                                                            | 8a ships a lease shape without `expiresAt`                                | `docs/features/views.md`         |
| 10  | Today and This week cover warm teams only (the teams the member joined)                                                                                                                                             | The replica holds only warm scopes; an admin writes in a team only after joining it (umbrella open question 3). Rejected: a live server query for non-warm teams (online only, a second code path)                                                                                                                              | Admins are often assigned in teams they have not joined                   | `docs/features/views.md`         |
| 11  | A view's scope is `user:<memberId>` or `team:<id>`; a team view filters only its own team; cross-team views are private; a visibility change is a scope move with `exit` and `enter`                                | Reuses the scope rule and the move machinery of `moveIssue`. Rejected: workspace and link visibility now (the umbrella keeps them out of scope; the v6 mockup marks Workspace "Later")                                                                                                                                          | The workspace scope gets views (umbrella: "`ws` later")                   | `docs/features/views.md`         |
| 12  | `filters` is a typed, versioned object (`v: 1`) with a closed field list, evaluated by one pure function in `@rumik/domain`; it stores tokens (`me`, `today`, `thisWeek`), never lists of row ids                   | Web, desktop and the later CLI must return the same rows. Rejected: free-form JSON per app (two evaluators drift)                                                                                                                                                                                                               | A filter needs a field the closed list cannot express                     | `docs/features/views.md`         |
| 13  | `pins`, `teamPrefs` and `memberPrefs` live in the member's scope; a pin or default whose target is unreadable is hidden, never deleted                                                                              | A target can come back when access returns. Rejected: deleting dangling rows on purge (the member's choice would be lost by a temporary removal)                                                                                                                                                                                | Dangling rows pile up                                                     | `docs/features/views.md`         |
| 14  | `autoStartOnBranchCopy` moves from `localStorage` into `memberPrefs`; the first read seeds it from `localStorage` and clears the key                                                                                | The umbrella places it in `memberPrefs`, and a per-device copy diverges between web and desktop                                                                                                                                                                                                                                 | —                                                                         | `docs/features/views.md`         |
| 15  | The month calendar's drag writes `dueDate` through `engine.write`; a new due date before `startDate` sends both fields in one patch, moving `startDate` by the same days; drag is off where the member cannot write | The server rejects a patch whose dates are out of order (`validateDateOrder`), and umbrella §8 already moves the start with the due date                                                                                                                                                                                        | —                                                                         | `docs/features/views.md`         |
| 16  | Pure logic (evaluator, day buckets, month grid) lives in `@rumik/domain`; shared presentational parts in `@rumik/web-ui`; each app wires them to its replica. No SQLite migration                                   | Both apps read the same engine and generic `rows` store; the desktop parity rule is one logic, two adapters                                                                                                                                                                                                                     | A screen needs storage the generic rows cannot serve                      | `docs/features/desktop-tauri.md` |
| 17  | An Obsidian-style daily note is not built now; it is recorded as an idea for Layer 7a (docs bank)                                                                                                                   | A note per day is a document, which 7a models; Today already answers what is due                                                                                                                                                                                                                                                | 7a ships personal documents                                               | `docs/features/docs-bank.md`     |

## Layers

| #    | Goal                                                                                                                                                                                                                                                                                  | Criteria  | Risk      | Depends on               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------- | ------------------------ |
| 5a.1 | Data and evaluator: `views`, `pins`, `teamPrefs`, `memberPrefs` tables with guard policy, root kinds and bootstrap; create, update, delete and visibility-move mutations; the versioned filter schema and evaluator in `@rumik/domain`; branch-copy preference moved to `memberPrefs` | AC1–AC8   | 🟡 Medium | Umbrella 3b, 4 (shipped) |
| 5a.2 | Views UI on web and desktop: the v6 pill switcher, save, rename, delete, visibility, view settings (layout list or board, group, order), pins, the team default view; desktop opens a pinned view as a tab                                                                            | AC9–AC12  | 🟢 Low    | 5a.1                     |
| 5b.1 | Today and tomorrow, and This week, on web and desktop: day math in the viewer's zone, midnight refresh, groups, lease slot, time zone and week start in settings                                                                                                                      | AC13–AC20 | 🟡 Medium | 5a.1                     |
| 5b.2 | Month calendar as a saved-view layout: issues on `dueDate`, an unscheduled tray, drag to change the date, read-only where the member cannot write                                                                                                                                     | AC21–AC25 | 🟢 Low    | 5a.2, 5b.1               |

5b.1 and 5a.2 can run in parallel after 5a.1; they touch different screens.

## Open questions

Each has a default that applies unless the owner changes it.

1. **Who edits a team view.** Default: its creator, the team's lead or an admin; any team member can create one or duplicate it.
2. **Prefilling the time zone.** Default: the first time a client opens Today with no `memberPrefs.timeZone`, it writes the device's zone once and shows it in settings, so the workspace fallback only applies until then.
3. **The agent's name in the lease slot.** `agents` is user-scoped (umbrella §3.1), so a teammate cannot resolve another member's agent name. Default: show the agent's name when it is the viewer's own agent, otherwise "Agent", with the remaining time; ask the 8a thread to copy the agent's display name into the lease when it is claimed.
4. **Unscheduled issues in the calendar.** Default: a collapsible "No due date" tray beside the grid, as Notion does; dragging from it sets a date.
5. **Which built-in presets ship in 5a.2.** Default: the v6 set: All issues, Active, Needs attention, Ready for agents, Agent leases (team), My active work (personal).

## Out of scope

- The sync-schema upgrade guard (shipped, PR #38).
- An issue-level timeline, project bars over time, roadmaps.
- Hour slots, week or day calendar grids, recurring dates, Google or ICS calendar sync, meetings.
- Workspace views and views shared by link (umbrella out of scope; v6 marks Workspace "Later").
- A daily note (idea for Layer 7a).
- Sprint bands on the calendar (Layer 6 adds them).
- Notifications or reminders for due dates.
- Today for non-warm teams of an admin (decision 10).
- Private draft issues in Today, This week or the calendar: they live in changesets, not `issues`.

## Failures this must protect against

None has been observed; nothing here is built.

1. **Time zone at the day boundary:** a member in `America/Lima` sees tomorrow's issues as today's because the code took the UTC date.
2. **DST:** the midnight refresh fires an hour late or twice on a DST change because it added 24 hours instead of computing the next local midnight.
3. **Overdue across midnight:** the app stays open past midnight and an issue due yesterday is still under Today, because nothing changed in the data to trigger a render.
4. **Teams in different zones:** a member of a team in Tokyo and one in Lima gets two different "todays" in one Today view.
5. **A view shared to a team the viewer lost:** after removal from the team, the view, its pin or its default still shows the team's rows, or the pin crashes the sidebar.
6. **A team view filtering another team:** a team view's filter names a second team and leaks its rows to members who cannot read it.
7. **Stale replica:** the desktop opens offline after days and shows Today from old rows without saying when it last synced.
8. **Drag on a read-only team:** an admin drags an issue in a team they have not joined; the optimistic move shows, then the server rejects it.
9. **Drag past the start date:** moving the due date before `startDate` sends one field, and the server rejects the patch for out-of-order dates.
10. **Expired lease:** an agent lease that expired an hour ago still shows "Agent · 14m" because the slot never re-checks the clock.
11. **Filter from a newer build:** an older client reads a view with `filters.v = 2` and silently shows every issue.
12. **Preference split:** `autoStartOnBranchCopy` differs between the web and the desktop for the same member.

## Acceptance criteria

These refine umbrella AC9 (views) and AC21 (calendar); the IDs below belong to this spec.

- [ ] **AC1** A private view is never returned or synced to another member, admins included; a team view reaches exactly the readers of its team, proven by a three-member test.
- [ ] **AC2** Creating or updating a team view whose filters name any team other than its own is refused with `VALIDATION`, and cross-team filters are accepted only on private views.
- [ ] **AC3** Changing a view from private to team, or back, writes one `exit` in the old scope and one `enter` in the new one; a reader of only the old scope deletes it.
- [ ] **AC4** `views`, `pins`, `teamPrefs` and `memberPrefs` are in `ROOT_KINDS`, `ENTITY_TABLES` and the bootstrap tables; an upgraded client re-bootstraps the affected scopes once through the shipped schema guard.
- [ ] **AC5** The domain evaluator returns the same issue ids as a golden fixture for every filter field; `me` resolves to the viewer's member id from the `user:` warm scope.
- [ ] **AC6** A view whose `filters.v` is unknown shows a "made by a newer version" notice and no rows, and cannot be edited, instead of showing every issue.
- [ ] **AC7** A pin or default view whose target is unreadable is hidden in the sidebar and switcher, stays stored, and shows again when access returns.
- [ ] **AC8** `autoStartOnBranchCopy` reads from `memberPrefs` on web and desktop; the first read with an old `localStorage` value writes it to `memberPrefs` and removes the key.
- [ ] **AC9** The saved-view switcher draws pills as v6 specifies (no accent when selected), lists presets then the team's views then private views, and switching does not reload rows.
- [ ] **AC10** A member can save the current filters and display as a view, rename it, delete it, and set visibility to private or the team; workspace visibility shows as disabled "Later".
- [ ] **AC11** A team screen opens the member's `teamPrefs.defaultViewId`, and falls back to the All issues preset when the view is missing or unreadable.
- [ ] **AC12** On the desktop, opening a pinned view opens it in a tab; the same screens and labels exist on the web without tabs.
- [ ] **AC13** Today and tomorrow lists only warm-team issues assigned to the viewer, grouped Overdue, Today, Tomorrow by the precedence in decision 5; completed and canceled are hidden.
- [ ] **AC14** "Today" is the date in `memberPrefs.timeZone`, else the workspace zone, else `UTC`; tests at 23:30 and 00:30 local in Lima, Tokyo and a DST day prove the groups.
- [ ] **AC15** With the app open across local midnight, an issue due that day moves from Today to Overdue within one minute, without any data change.
- [ ] **AC16** This week groups the viewer's open issues as Overdue, one group per remaining day of the week, and "In progress, no date this week", starting on `memberPrefs.weekStartsOn`, default Monday.
- [ ] **AC17** An issue with an unexpired `lease` shows the lease slot with remaining minutes; an absent or expired lease shows nothing; the slot updates without a data change.
- [ ] **AC18** Both views work offline on the desktop from the replica and show the last successful sync time when the engine is offline or behind.
- [ ] **AC19** A member sets time zone (validated IANA name) and week start in settings, on web and desktop; the change reaches the other app through the `user:` scope.
- [ ] **AC20** An unsynced (`DRAFT`) issue assigned to the viewer appears in its group; private draft issues in changesets do not.
- [ ] **AC21** A saved view with layout `calendar` draws a month grid starting on the viewer's week start, each issue on its `dueDate`, and issues without one in a "No due date" tray.
- [ ] **AC22** Dragging an issue to another day writes its `dueDate` optimistically through the outbox; the change survives a reload and reaches other readers.
- [ ] **AC23** Dragging a due date before `startDate` sends both dates in one patch, moving `startDate` by the same number of days; the server accepts it.
- [ ] **AC24** Drag is disabled, with a tooltip saying why, on issues of a team the viewer only reads (an admin who has not joined it).
- [ ] **AC25** The calendar highlights today in the viewer's zone and shows no hour slots, week or day grid, and no timeline layout option.

---

# Detail

Everything below supports the block above and makes no decision the tables lack.

## 1. What the code has today

Facts from `main` at `0ff370c`:

- **No view tables.** `packages/convex-api/convex/schema.ts` has no `views`, `pins`, `teamPrefs` or `memberPrefs`. `ROOT_KINDS` (`convex/lib/rootKinds.ts`) and `ENTITY_TABLES` (`packages/application/src/sync/entity-tables.ts`) list workspace, member, team, teamMember, externalIdentity, status, label, project, issue and changeset.
- **Bootstrap tables per scope kind.** `BOOTSTRAP_TABLES.user` is `changesets`, `changesetOps`; `team` is `teamMembers`, `statuses`, `labels`, `projects`, `issues`. 5a.1 appends `views`, `pins`, `teamPrefs`, `memberPrefs` to `user` and `views` to `team`.
- **The schema guard is shipped** (PR #38): each scope keeps a `syncSchema` row with its table set, and a build that syncs more tables re-bootstraps that scope once. 5a.1 relies on it and adds nothing to it.
- **No SQLite migration is needed.** Both local stores keep rows generically (`ILocalStore.listRows(table, { scopeKey })`; on the desktop the `rows` table of the Rust replica), so new tables are new `table` values.
- **Dates.** `issues.startDate` and `issues.dueDate` are optional `YYYY-MM-DD` strings; `updateIssue` validates each and their order after merging the patch with the stored row (`model/issues.ts`, `validateDateOrder`). A drag that moves only `dueDate` before `startDate` is therefore rejected, hence decision 15.
- **Zones.** `workspaces.timezone` is required and validated as an IANA name (`validateTimezone`); `teams.timezone` is optional. Members have no zone.
- **Lease.** `issues.lease` is `{ agentId, tokenHash, expiresAt, runUrl? }`; `toLogicalRow` strips `tokenHash`, so the rest reaches every reader of the team. No code writes leases yet (Layer 8a).
- **Who "me" is on the client.** The desktop finds the member id from the `user:<memberId>` warm scope (`use-desktop-draft.ts`); the same works offline on both apps.
- **Assignee.** `validateAssignee` accepts any active owner or admin, team member or not, so an admin can be assigned in a team they have not joined. Those issues are not in the admin's replica (decision 10).
- **Branch-copy preference.** `autoStartOnBranchCopy` is stored per device in `localStorage` under `rumik.autoStartOnBranchCopy` (`packages/sync-react/src/branch-copy.ts`), shared by both apps; there is no server row.
- **Screens.** The web team screen is `components/issues/team-issues.tsx`; the desktop's is `features/issues/team-issues-screen.tsx`. Both build their board with `buildBoard` and read the replica through `@rumik/sync-react`. No preset views are built; the v6 mockup (`docs/design/v6/canvas/project/Views.dc.html`) defines them.

## 2. Tables (5a.1)

| Table         | Scope        | Fields                                                                                                                                                                      |
| ------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views`       | user or team | `teamId?` (required for a team view, empty for cross-team), `name`, `filters` (`v: 1`), `display` (`layout`: `list`, `board` or `calendar`; `groupBy`, `orderBy`, `fields`) |
| `pins`        | user         | `targetKind` (`view`, `preset`, `team`), `targetId`, `sortKey`                                                                                                              |
| `teamPrefs`   | user         | `teamId`, `defaultViewId` (a view id or a preset id). One per member and team                                                                                               |
| `memberPrefs` | user         | `autoStartOnBranchCopy` (default `false`), `timeZone?` (IANA), `weekStartsOn?` (1 Monday to 7 Sunday, default 1). One per member                                            |

Umbrella §3.3 listed `dateFields` in `display`; it served the timeline and is dropped. A view stores filters, never row ids.

## 3. Filter schema v1

A closed list of fields, combined with AND; each takes a set of values (OR inside the field):

| Field            | Values                                                               |
| ---------------- | -------------------------------------------------------------------- |
| `teams`          | team ids (private views only when more than one)                     |
| `statusCategory` | `backlog`, `unstarted`, `started`, `review`, `completed`, `canceled` |
| `statusIds`      | status ids (team views only)                                         |
| `assignee`       | member ids, `me`, `none`                                             |
| `priority`       | 0 to 4                                                               |
| `labels`         | label ids (any of)                                                   |
| `project`        | project ids, `none`                                                  |
| `due`            | `overdue`, `today`, `tomorrow`, `thisWeek`, `none`, or a date range  |
| `lease`          | `active`, `none`                                                     |

Relative tokens resolve with the viewer's zone and week start (decisions 6 and 7). The evaluator is a pure function `evaluateView(filters, rows, context)` in `@rumik/domain`, where `context` holds the viewer's member id, today's date and the week start, so a test can pin the clock.

## 4. Day math (5b.1)

- Today's date is `Intl.DateTimeFormat("en-CA", { timeZone })` of the current instant, which yields `YYYY-MM-DD`; comparing it with `dueDate` is a string comparison, because due dates have no time.
- The next refresh is the next local midnight, found by stepping the formatter forward, never by adding 24 hours, so a DST day of 23 or 25 hours still flips at 00:00. The same ticker re-checks lease expiry every minute.
- An invalid stored zone (a name a browser does not know) falls back to the workspace zone and shows a notice in settings.

## 5. Calendar (5b.2)

A month grid of six weeks starting on the week start. Each day lists its issues by priority, then `sortKey`, with a "+N more" overflow. The grid itself is zone-free (dates only); only the "today" highlight uses the viewer's zone. The layout is one more value of `display.layout`, so it applies the view's filters like list and board. Drag uses the same optimistic `engine.write` path as the status menu. Layer 6 later draws sprint bands behind the days.

## 6. State of the art consulted

- Linear's My Issues splits assigned, created, subscribed and activity tabs; its Focus grouping orders assigned issues by what to work on first (urgent, then SLA). It is the daily view; Linear documents no issue calendar. <https://linear.app/docs/my-issues>
- Linear custom views are personal or shared; a view scoped to a team is shared only inside that team and listed under Team views. <https://linear.app/docs/custom-views>
- Notion's calendar is a view of a database with a Date property; items without a date sit in a separate section, weeks are a layout option, and the full calendar is the separate Notion Calendar app. <https://www.notion.com/help/calendars>
- Things 3 lists Today (with a This Evening section) and Upcoming, where the next seven days start with tomorrow and dragging a to-do to another day reschedules it. <https://culturedcode.com/things/support/articles/4001304/>
- Todoist's Upcoming shows the next seven days and beyond across all projects; dates are floating by default, and a fixed time zone is opt-in per task. <https://todoist.com/help/articles/plan-ahead-with-upcoming-view-KgKpuaGq>, <https://todoist.com/help/articles/360001450039>
- Obsidian's Daily notes core plugin opens or creates the note for today's date, from a template and folder. <https://obsidian.md/help/plugins/daily-notes>
- `Intl.Locale.prototype.getWeekInfo()` reports a locale's first day of the week, but MDN's compatibility data has flagged it as not available in every major browser. <https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Locale/getWeekInfo>

Not found: how Linear computes "due today" for members in different zones. Decision 6 is this design's own choice.
