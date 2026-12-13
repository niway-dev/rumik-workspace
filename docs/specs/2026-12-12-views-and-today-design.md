- **Status:** proposed (2026-12-12), revised after one verifier review the same day. Tracker: [NIW2-962](https://linear.app/niway/issue/NIW2-962/rumik-design-saved-views-today-and-this-week-and-a-simple-calendar)
- **Parent:** this is the Layer 5 delta of the approved [scoped data model spec](2026-12-09-scoped-data-model-design.md) (its Layers row 5, §3.3, §8, AC9 and AC21). The sync-schema upgrade guard that row 5 used to hold shipped in PR #38 and is out of scope here.
- **Coordinates with:** the [agents server spec](https://github.com/niway-dev/rumik-workspace/blob/design/agents-server/docs/specs/2026-12-12-agents-server-design.md) (Layer 8a, open design PR #57, not merged), which moves the agent lease to a synced `issueLeases` row. This spec reads that row and adds nothing to it.

## Summary (one minute)

Layer 5 gives members saved views and a personal answer to "what do we have today, and what is due tomorrow", trimmed to what the owner needs to leave Linear ([Linear cutover, NIW2-963](https://linear.app/niway/issue/NIW2-963/rumik-linear-cutover-replace-linear-for-the-owner)). Three PRs: **5a.1** the whole data model (views, one synced preferences row per member); **5b.1** **Today and tomorrow**, **This week** and peek dates; **5a.2** a filter bar, presets and personal saved views. Shared-view UI, pins, team defaults and the **month calendar** are designed but deferred. No hour grid, Google sync or issue timeline.

```mermaid
---
title: Which group does an issue assigned to me land in? (proposal)
---
flowchart TD
  A[Issue assigned to me, in a team I joined] --> B{Completed, canceled or archived?}
  B -- yes --> X[Not shown]
  B -- no --> C{Due date before today?}
  C -- yes --> O[Overdue]
  C -- no --> D{Due today, or status is started or review?}
  D -- yes --> T[Today]
  D -- no --> E{Due tomorrow?}
  E -- yes --> M[Tomorrow]
  E -- no --> X
```

"Today" is the date in the member's zone: `memberPrefs.timezone`, else the workspace's zone, else `UTC`.

## What changes

| Thing              | Today (on `main`)                                       | After                                                                       |
| ------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| Saved views        | None; a team screen has a fixed list and board          | `views` rows evaluated on the client; the UI saves private views only       |
| Member preferences | `autoStartOnBranchCopy` in each device's `localStorage` | One synced `memberPrefs` row: branch copy, zone, week start, pins, defaults |
| "What's on today"  | None                                                    | Today and tomorrow, across the member's teams, with the agent lease chip    |
| Week planning      | None                                                    | This week view, grouped by day                                              |
| Dates on an issue  | Web peek shows them as text; desktop cannot see them    | Both peeks set and clear start and due dates                                |
| Calendar           | Planned as calendar plus issue timeline layouts         | Month layout designed, deferred after the cutover; issue timeline removed   |
| Last sync time     | Kept in memory, lost on restart                         | Stored locally, shown when offline after a cold start                       |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                           | Why                                                                                                                                         | Reopen when                                                         | Lands in                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------- |
| 1   | Layer 5 ships as three PRs, in order: 5a.1 data and evaluator (whole data model), 5b.1 Today, This week and peek dates, 5a.2 filter bar, presets and personal views. Shared-view UI, pins, team defaults and 5b.2 calendar wait until after the Linear cutover                     | The owner replaces Linear first; 5a.1 keeps every field and rule, so the deferred UI needs no migration. Rejected: four PRs before cutover  | The Linear cutover ships, or a teammate needs shared views          | `docs/features/views.md`         |
| 2   | (Deferred with 5b.2.) No complex calendar: a month grid of issues on `dueDate`, drag changes the date; no hours, week or day grid, no external calendar sync                                                                                                                       | Linear has no issue calendar, Notion's is a database layout, Obsidian's core is the daily note. Rejected: an hour grid or Google sync       | Members ask to schedule work in hours, or meetings become a feature | `docs/features/views.md`         |
| 3   | The issue-level timeline is removed; the `timeline` layout value does not exist                                                                                                                                                                                                    | Bars from `startDate` to `dueDate` plan single tasks, a need nobody stated. Rejected: keeping it "for later" in the layout union            | A project roadmap is needed (projects as bars over time)            | `docs/features/views.md`         |
| 4   | Today and This week are presets in code over the shared evaluator, personal and cross-team, never stored rows and never shared                                                                                                                                                     | "Assigned to me" resolves per viewer and the data is in the replica. Rejected: a server query `issues:myDay` (fails offline on desktop)     | Members want to save or share a variant of Today                    | `docs/features/views.md`         |
| 5   | Today's groups, in precedence: Overdue (due before today), Today (due today, or status category `started` or `review`), Tomorrow (due tomorrow); completed, canceled and archived are hidden                                                                                       | The owner's "qué tenemos hoy y qué hay para mañana"; precedence puts each issue in one group. Rejected: started work under its due day      | Members ask to see what they finished today                         | `docs/features/views.md`         |
| 6   | "Today" uses the viewer's zone: `memberPrefs.timezone`, else `workspaces.timezone`, else `UTC`, through a resolver that skips a name the runtime rejects. Nothing is written on read; settings offer "Use this device's zone". Team zones stay for server jobs                     | Today belongs to the person looking. Rejected: the team's zone (two "todays"), and prefilling the device zone on first read (write on read) | A screen must show a team-wide "today", such as a sprint's last day | `docs/features/views.md`         |
| 7   | The week starts on `memberPrefs.weekStartsOn`, default Monday; it is not derived from the locale                                                                                                                                                                                   | One stored value gives the same week on every device. Rejected: `Intl.Locale` `getWeekInfo` (not in every browser, per MDN)                 | Members complain the default is wrong for their region              | `docs/features/views.md`         |
| 8   | This week, in precedence: Overdue; one group per day from today to the week's last day, by `dueDate`; then "In progress, no date this week" (`started` or `review`, no due date or due after the week). Anything else is hidden                                                    | Past days would only repeat Overdue; a date beats a status, so planned work sits on its day. Rejected: drawing past days                    | Members want a weekly review of finished work                       | `docs/features/views.md`         |
| 9   | The lease comes from 8a's synced `issueLeases` rows (`holder.agentName`, `expiresAt`), passed to the evaluator and screens as a map by issue id, empty until 8a.1 ships. Shown while `expiresAt` is after now, with 8a.2's shared lease chip                                       | 8a removes `issues.lease`, and `agents` never reaches a teammate's feed, so the name must come from the holder snapshot                     | 8a ships a holder without `agentName` or `expiresAt`                | `docs/features/views.md`         |
| 10  | Today, This week and team pins cover warm teams only. On the web, an admin's non-warm team screen reads its team views read-only through `views:listTeamViews`, as `LiveTeam` does for issues; the desktop stays warm-only                                                         | The replica holds only warm scopes, and an admin writes in a team only after joining it. Rejected: live queries inside Today                | Admins are often assigned in teams they have not joined             | `docs/features/views.md`         |
| 11  | A view lives in `user:<memberId>` or `team:<id>`. Only its creator moves it, only into their own user scope or a team they can write. Its creator, the team lead or an admin, each with write access to the team, edits or archives a team view                                    | Reuses `moveIssue`'s `exit`/`enter`. A lead moving a member's view into their own scope would take it from the team                         | The workspace scope gets views (umbrella: "`ws` later")             | `docs/features/views.md`         |
| 12  | `filters` is typed and versioned (`v: 1`) with a closed field list; `display` has closed enums. One pure evaluator in `@rumik/domain`. The server validates every id against the view's team on create, update and move to a team                                                  | Web, desktop and the later CLI must return the same rows, and a team view must not reveal another team's ids. Rejected: free-form JSON      | A filter needs a field the closed list cannot express               | `docs/features/views.md`         |
| 13  | `memberPrefs` is one row per member in `user:<memberId>`, its id equal to the member id; the server upserts it by (`workspaceId`, `memberId`). It holds pins (ordered, at most 50) and default views by team; there are no `pins` or `teamPrefs` tables                            | A singleton with a known id cannot split into two rows. Rejected: pin rows (revive on re-pin, duplicates from two devices)                  | Two devices editing pins at once lose changes members notice        | `docs/features/views.md`         |
| 14  | A pin or default whose target is unreadable is hidden, never removed. Readable means: a view row present and not archived; a team whose scope is warm (or, on the web, the viewer is an admin). A team row in `ws` is not proof                                                    | Access can come back. Every member holds every team row in the `ws` scope, so its presence says nothing about reading the team              | Hidden entries pile up                                              | `docs/features/views.md`         |
| 15  | Deleting a view archives it (`archive` operation); archived views and rows never match or show. There is no hard delete                                                                                                                                                            | `OPERATION_KINDS` has no delete, and adding one changes the protocol for every client. Rejected: a new `delete` operation kind              | Archived views measurably slow a team's bootstrap                   | `docs/features/views.md`         |
| 16  | `autoStartOnBranchCopy` moves into `memberPrefs`. After the `user:` scope is ready, a device copies its old `localStorage` value only when the row has none, and removes the key once the synced row holds it                                                                      | The umbrella places it there, and a per-device copy diverges. The guard keeps one device from overwriting a value set elsewhere             | —                                                                   | `docs/features/views.md`         |
| 17  | (Deferred with 5b.2.) Calendar drag writes `dueDate` through `engine.write`. A due date before `startDate`, or a drop from the tray on a day before `startDate`, moves `startDate` in the same patch. Drag is off where the member cannot write and while desktop draft mode is on | The server rejects out-of-order dates (`validateDateOrder`); a draft-mode drag would not move the card. Rejected: two patches               | —                                                                   | `docs/features/views.md`         |
| 18  | 5b.1 adds start and due date fields to the web and desktop peeks: set, change and clear, through the same write path as status (drafts included)                                                                                                                                   | Today and the calendar are useless if no screen can set a date; today only the web shows them, as text                                      | —                                                                   | `docs/features/issues.md`        |
| 19  | `lastSyncedAt` is persisted as a local-only row (`syncMeta`) in the generic rows store, written when a round ends idle and read when the engine starts                                                                                                                             | An offline cold start must say how old the replica is; the rows store needs no migration. Rejected: widening `ILocalStore` access state     | The engine gains a typed metadata store                             | `docs/features/scoped-sync.md`   |
| 20  | Day math lives in `@rumik/domain`: today from `formatToParts` in the zone, day arithmetic on UTC civil dates. Screens recompute it every minute and on `visibilitychange` and `focus`; nothing schedules local midnight                                                            | Some zones skip midnight on DST days, and a sleeping laptop fires timers late; a minute check is always right within a minute               | A screen needs sub-minute accuracy at midnight                      | `docs/features/views.md`         |
| 21  | Pure logic (evaluator, day groups, month grid) lives in `@rumik/domain`; shared presentational parts in `@rumik/web-ui`; each app wires them to its replica. No SQLite migration                                                                                                   | Both apps read the same engine and generic `rows` store; the desktop parity rule is one logic, two adapters                                 | A screen needs storage the generic rows cannot serve                | `docs/features/desktop-tauri.md` |
| 22  | Preferences (zone, week start, branch copy) get a settings screen every member can open: a new web route, and the existing desktop Settings tab                                                                                                                                    | Web Settings → Members is admin-only today, so members would have nowhere to set their own zone                                             | —                                                                   | `docs/features/views.md`         |
| 23  | An Obsidian-style daily note is not built now; it is recorded as an idea for Layer 7a (docs bank)                                                                                                                                                                                  | A note per day is a document, which 7a models; Today already answers what is due                                                            | 7a ships personal documents                                         | `docs/features/docs-bank.md`     |
| 24  | The v1 filter schema in `@rumik/domain` is also the agents' query language: Layer 8a.1b and 8b reuse it for `issues.list` filters                                                                                                                                                  | One filter language means the CLI, web and desktop return the same rows. Rejected: a separate agent query syntax                            | Agents need a filter the v1 field list cannot express               | `docs/features/views.md`         |

## Layers

| #    | Goal                                                                                                                                                                                                                                                                                                                                                      | Criteria        | Risk      | Depends on                   |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------- | ---------------------------- |
| 5a.1 | Data and evaluator: `views` and `memberPrefs` tables with guard policy, root kinds and bootstrap; view create, update, archive and visibility move; `memberPrefs` upsert; the versioned filter schema, day math and evaluator in `@rumik/domain`; `views:listTeamViews` for the web's admin reads; persisted `lastSyncedAt`; branch-copy preference moved | AC1–AC10        | 🟡 Medium | Umbrella 3b, 4, 9a (shipped) |
| 5b.1 | Today and tomorrow, and This week, on web and desktop; date fields in both peeks; the preferences screen (zone, week start, branch copy); the lease chip when 8a.2 has shipped it                                                                                                                                                                         | AC16–AC26       | 🟡 Medium | 5a.1                         |
| 5a.2 | Views UI on web and desktop, trimmed to the cutover: a filter bar over the v1 fields, the built-in team presets and My active work, personal saved views (create, rename, archive), and the desktop opens a view in a tab; feature docs written and this spec deleted                                                                                     | AC11–AC14, AC31 | 🟢 Low    | 5a.1, 5b.1                   |

Active order: 5a.1, then 5b.1, then 5a.2. 5b.1 does not wait for 8a: if 8a.2 has not merged when 5b.1 is built, the lease map is empty and 8a.2 adds its chip to Today and This week (§7). 5a.2 is last because it writes the feature docs and deletes this spec.

**Deferred after the Linear cutover.** Designed here, not built or checked by this stack. 5a.1 already stores every field they need, so none needs a migration.

- **5b.2, month calendar** (§5, decisions 2 and 17): issues on `dueDate`, an unscheduled tray, drag to change the date, read-only where the member cannot write. Criteria AC27–AC30.
- **Shared views UI**: team visibility and visibility moves from the UI, and the admin's read-only team views on the web. Criteria AC15 and AC32. Workspace views stay out of scope.
- **Sidebar pins** from `memberPrefs.pins`. Criterion AC33.
- **Per-team default view** from `defaultViewsByTeam`. Criterion AC34.
- **View settings editor** (group, order, fields). Until it ships, a saved view stores the screen's current layout (list or board) with the preset's grouping and order.

## Open questions

Each has a default that applies unless the owner changes it.

1. **Unscheduled issues in the calendar** (deferred with 5b.2). Default: a collapsible "No due date" tray beside the grid, as Notion does; dragging from it sets a date.
2. **"My active work" statuses.** The v6 mockup lists Backlog, In Progress and In Review, skipping Todo. Default: categories `unstarted`, `started` and `review`, the same set as Active.
3. **"Ready for agents".** No field says an issue is ready for an agent. Default: the preset does not ship; it returns when 8a or a spec-approval state defines readiness.
4. **Issues an agent works on for me.** 8a's holder has `onBehalfOfMemberId`. Default: Today lists only issues assigned to the viewer, never others' issues my agent holds.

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
- Writing or changing leases (Layer 8a).

## Failures this must protect against

None has been observed; nothing here is built.

1. **Time zone at the day boundary:** a member in `America/Lima` sees tomorrow's issues as today's because the code took the UTC date. Countered by decision 6 and AC20.
2. **Missing midnight and sleep:** on a DST day where 00:00 does not exist, or after a laptop sleeps through midnight, a timer set for "next midnight" never fires or fires hours late. Countered by decision 20 and AC21.
3. **Overdue across midnight:** the app stays open past midnight and an issue due yesterday is still under Today, because no data changed. Countered by AC21.
4. **Teams in different zones:** a member of a team in Tokyo and one in Lima gets two "todays" in one view. Countered by decision 6.
5. **Unknown zone name:** a zone set on a newer device is rejected by an older runtime's `Intl`, and Today throws. Countered by the resolver in decision 6 and AC20.
6. **A view shared to a team the viewer lost:** after removal, the view, its pin or its default still shows the team's rows, or the pin crashes the sidebar. Countered by decision 14 and AC9.
7. **A team view naming another team's ids:** a team view's filter holds a status, label or project of a second team and leaks its names to readers. Countered by decision 12 and AC2.
8. **View taken from the team:** a lead switches another member's team view to private, which moves it into the lead's own scope. Countered by decision 11 and AC3.
9. **Two preference rows:** two devices write `memberPrefs` for the first time at once and create two rows, so each device reads a different one. Countered by decision 13 and AC7.
10. **Migration clobber:** a second device's old `localStorage` value overwrites the branch-copy choice the member made on the first. Countered by decision 16 and AC10.
11. **Stale replica:** the desktop opens offline after days and shows Today from old rows without saying when it last synced, because the time lived in memory. Countered by decision 19 and AC24.
12. **Drag on a read-only team or in draft mode:** the optimistic move shows, then the server rejects it, or the drag goes to a draft and the card snaps back. Countered by decision 17 and AC30 (deferred with 5b.2).
13. **Drag past the start date:** moving the due date, or dropping from the tray, before `startDate` sends one field and the server rejects the patch. Countered by AC29 (deferred with 5b.2).
14. **Expired lease:** a lease that expired an hour ago still shows "Agent · 14m" because the chip never re-checks the clock. Countered by AC22.
15. **Filter from a newer build:** an older client reads a view with `filters.v = 2` and silently shows every issue. Countered by AC6.
16. **Empty first screen:** a first launch before the `ws` and `user:` scopes arrive shows an empty Today, read as "nothing to do". Countered by AC16.

## Acceptance criteria

These refine umbrella AC9 and AC21. Criteria marked _Deferred_ are not checked by this stack.

- [ ] **AC1** A private view never reaches another member, admins included; a team view reaches exactly its team's readers, through the feed and `views:listTeamViews` (three-member test).
- [ ] **AC2** A team view naming another team, or a status, label or project outside its team or `ws` scope, gets `VALIDATION` on create, update and move.
- [ ] **AC3** Only the creator moves a view, into their own user scope or a team they write; another member's move, lead or admin included, gets `FORBIDDEN`.
- [ ] **AC4** A move writes one `exit` and one `enter`; a reader of only the old scope deletes the row; a reader of both keeps one row.
- [ ] **AC5** `views` and `memberPrefs` are in `ROOT_KINDS`, `ENTITY_TABLES` and `BOOTSTRAP_TABLES`; an upgraded client backfills them once per warm scope through the shipped guard.
- [ ] **AC6** A view whose `filters.v` is unknown shows a "made by a newer version" notice and no rows, and cannot be edited.
- [ ] **AC7** Two concurrent first writes of `memberPrefs` from two devices leave one row, whose id is the member id; the server upserts by workspace and member.
- [ ] **AC8** The evaluator matches a golden fixture for every filter field and preset; `me` resolves from the `user:` scope; archived rows and unresolved ids match nothing.
- [ ] **AC9** A pin or default with an unreadable target is hidden, stays stored, and returns with access; a `ws` team row alone never shows a team pin.
- [ ] **AC10** The branch-copy migration waits for the `user:` scope, never overwrites a stored value, and removes the `localStorage` key only once the synced row holds it.
- [ ] **AC11** A filter bar edits every v1 field of §3 on both apps; the switcher draws v6 pills, presets then private views; switching sends no network request.
- [ ] **AC12** A member saves the current filters and layout as a private view, renames and archives it; the other app gets each change.
- [ ] **AC13** A team screen opens, in order: the URL's `view` parameter, the desktop tab's stored view, then All issues when missing or unreadable.
- [ ] **AC14** The desktop opens a view in a tab: `DesktopLocation` gains a view kind, stored tabs migrate by version, and desktop pinned tabs stay local.
- [ ] **AC15** _(Deferred: shared views UI.)_ On the web, an admin's non-warm team screen lists its team views read-only; the desktop shows no team views for non-warm teams.
- [ ] **AC16** Today and This week render only after the `ws` and `user:` scopes are ready; before that they show "Syncing your workspace", never an empty list.
- [ ] **AC17** Today and tomorrow lists only warm-team issues assigned to the viewer, grouped Overdue, Today, Tomorrow by decision 5's precedence; completed, canceled and archived are hidden.
- [ ] **AC18** This week groups by decision 8's precedence, starting on `memberPrefs.weekStartsOn`, default Monday; an issue `started` and due Thursday sits under Thursday.
- [ ] **AC19** An unsynced (`DRAFT`) issue assigned to the viewer appears in its group; private draft issues in changesets do not.
- [ ] **AC20** Tests at 23:30 and 00:30 in Lima, Tokyo and a DST day prove the groups; an unknown stored zone falls back to the workspace zone, then `UTC`.
- [ ] **AC21** With fake timers across local midnight, an issue due that day moves to Overdue within 60 seconds, and at once on `visibilitychange` after a simulated sleep.
- [ ] **AC22** With fake timers, an `issueLeases` holder shows the chip with minutes left and hides within 60 seconds of `expiresAt`; no holder shows nothing.
- [ ] **AC23** Before 8a.1 ships, the lease map is empty: the Agent leases preset shows its empty state and nothing throws.
- [ ] **AC24** Restarted offline, the desktop shows the stored `lastSyncedAt` as "Last synced" while `SyncStatus.state` is `offline` or `error`, else "Never synced on this device".
- [ ] **AC25** Both peeks set, change and clear start and due dates; an out-of-order pair shows an inline error and sends nothing; the other app gets the change.
- [ ] **AC26** Any member sets zone (a valid IANA name, or "Use this device's zone") and week start in settings on web and desktop; the other app gets it.
- [ ] **AC27** _(Deferred with 5b.2.)_ A `calendar` view draws six weeks from the week start, issues on `dueDate`, a "No due date" tray, today highlighted, no hour or timeline option.
- [ ] **AC28** _(Deferred with 5b.2.)_ Dragging an issue to another day writes its `dueDate` optimistically through the outbox; the change survives a reload and reaches other readers.
- [ ] **AC29** _(Deferred with 5b.2.)_ Dragging before `startDate`, or from the tray onto a day before `startDate`, sends both dates in one patch; the server accepts it.
- [ ] **AC30** _(Deferred with 5b.2.)_ Drag is disabled on read-only teams and in desktop draft mode, with the tooltip "You can view this team but not edit it" or "Draft mode is on".
- [ ] **AC31** In 5a.2, the last active PR: `docs/features/views.md` holds the surviving decisions, including the deferred list above; this spec is deleted.
- [ ] **AC32** _(Deferred: shared views UI.)_ A member sets private or team visibility on a view they created and moves it; Workspace shows disabled "Later".
- [ ] **AC33** _(Deferred: pins.)_ Sidebar pins come from `memberPrefs.pins` on both apps.
- [ ] **AC34** _(Deferred: team default.)_ A team screen without a `view` parameter or stored tab view opens `defaultViewsByTeam` before All issues.

---

# Detail

Everything below supports the block above and makes no decision the tables lack.

## 1. What the code has today

Facts from `main` at `0ff370c`, rechecked against the verifier's findings:

- **No view tables.** `packages/convex-api/convex/schema.ts` has no `views` or `memberPrefs`. `ROOT_KINDS` (`convex/lib/rootKinds.ts`) and `ENTITY_TABLES` (`packages/application/src/sync/entity-tables.ts`) list workspace, member, team, teamMember, externalIdentity, status, label, project, issue and changeset.
- **Bootstrap tables per scope kind.** `BOOTSTRAP_TABLES.ws` holds `workspaces`, `members`, `teams`, `externalIdentities`, `labels`, `projects`; `team` holds `teamMembers`, `statuses`, `labels`, `projects`, `issues`; `user` holds `changesets`, `changesetOps`. 5a.1 appends `views` and `memberPrefs` to `user` and `views` to `team`. Every member holds every `teams` row, so a team row says nothing about reading that team.
- **The schema guard is shipped** (PR #38). `reconcileSchema` compares each scope's stored table set with the build's global `syncedTables()`, so a build that syncs new tables backfills those tables in every scope that has a cursor, not only the scope kinds that hold them. The backfill is one snapshot of the new tables per scope.
- **No hard delete.** `OPERATION_KINDS` (`packages/domain/src/scope/operation.ts`) is `create`, `update`, `archive`, `exit`, `enter`, `pointer`. Every root row carries `createdBy` and `archivedAt?` (`rootFields`).
- **No SQLite migration is needed.** Both local stores keep rows generically (`ILocalStore.listRows(table, { scopeKey })`; on the desktop the `rows` table of the Rust replica), so new tables are new `table` values. `syncSchema` rows already ride this store.
- **`lastSyncedAt` is memory only.** `SyncStatus` (`engine.ts`) has `state` (`idle`, `syncing`, `offline`, `error`) and `lastSyncedAt`, set when a round ends idle and reset to `null` when the engine is created.
- **Optimistic writes.** `engine.write({ fn, args, scopeKey, optimistic })` enqueues the call and applies the optimistic `LocalRow`, so an optimistic row needs its final id.
- **Dates.** `issues.startDate` and `issues.dueDate` are optional `YYYY-MM-DD` strings; `updateIssue` accepts `null` to clear either, and validates each and their order after merging the patch with the stored row (`validateDateOrder`).
- **Date UI.** The web peek (`peek-drawer.tsx`) prints `start → due` as text. The desktop peek's `IssuePatch` is `{ statusId?, priority? }`, and its `ItemView` has no date fields. No screen can set a date.
- **Zones.** `workspaces.timezone` is required and validated as an IANA name (`validateTimezone`); `teams.timezone` is optional. Members have no zone. The field name is `timezone`, lowercase.
- **Leases.** On `main`, `issues.lease` exists and nothing writes it. The approved 8a design (open PR #57) removes it and adds `issueLeases`: one row per issue in the team scope, with `holder?: { agentId, agentName, onBehalfOfMemberId, claimedAt, expiresAt, runUrl? }`; `toLogicalRow` strips the token hash. `agents` lives in the delegator's `user:` scope and never reaches teammates. 8a.2 builds the lease chip in `@rumik/web-ui`.
- **Who "me" is on the client.** The desktop finds the member id from the `user:<memberId>` warm scope (`use-desktop-draft.ts`); the same works offline on both apps.
- **Admin reads.** The web team screen (`components/issues/team-issues.tsx`) renders `ReplicaTeam` for a warm team and, for an admin, `LiveTeam` for a non-warm one, through live queries (`issues.listTeamIssues`, `statuses.listStatuses` and others). The desktop renders warm teams only.
- **Settings.** The web sidebar shows Settings (`/w/$slug/settings/members`) only when `isAdmin`; team settings live under `/w/$slug/team/$teamKey/settings`. The desktop has a Settings tab for every member (`DesktopLocation` kind `settings`).
- **Desktop tabs.** `DesktopLocation` has `team-issues` and `settings`; its comment says a saved view extends the union when it ships, and the persisted envelope's `v` migrates older state. Pinned tabs are local to the window state (`tabs-storage.ts`).
- **Draft mode.** The desktop peek sends status and priority changes to the private draft while draft mode is on (`issue-peek.tsx`).
- **Branch-copy preference.** `autoStartOnBranchCopy` is stored per device in `localStorage` under `rumik.autoStartOnBranchCopy` (`packages/sync-react/src/branch-copy.ts`).
- **No clock ticker.** No shared hook re-renders on time; `use-online.ts` polls connectivity every second.
- **Assignee.** `validateAssignee` accepts any active owner or admin, team member or not, so an admin can be assigned in a team they have not joined. Those issues are not in the admin's replica (decision 10).

## 2. Tables (5a.1)

| Table         | Scope        | Fields                                                                                                                                                                                                                                             |
| ------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `views`       | user or team | `rootFields`, `teamId?` (required for a team view, its own team), `name`, `filters` (§3), `display` (§3)                                                                                                                                           |
| `memberPrefs` | user         | `rootFields` with `id = memberId`, `memberId`, `autoStartOnBranchCopy?`, `timezone?` (IANA), `weekStartsOn?` (1 Monday to 7 Sunday), `pins` (array of view refs, at most 50), `defaultViewsByTeam` (map team id to view ref). Index `by_ws_member` |

A **view ref** is `{ kind: "view", id }` or `{ kind: "preset", id, teamId? }`; a team preset (All issues, Active, Needs attention, Agent leases) carries its `teamId`, a personal one (My active work, Today, This week) does not. A pin may also be `{ kind: "team", teamId }`.

`memberPrefs.update(patch)` is the only writer: the server finds the row by `by_ws_member` and inserts it (as `create`) or patches it (as `update`). `pins` is replaced whole; `defaultViewsByTeam` merges by key, `null` removing one. The client's optimistic row uses the same id, so the outbox replay and the server row meet. Two devices editing pins at the same moment keep the last write; pins change rarely, which decision 13 accepts.

Umbrella §3.3 listed `dateFields` in `display` (for the timeline) and separate `pins` and `teamPrefs` tables; both are dropped. A view stores filters, never lists of issue ids.

**Who may do what with a view** (decision 11), server-checked:

| Action                              | Who                                                                                      |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| Create a private view               | Any member, in their own `user:` scope                                                   |
| Create a team view                  | Any member with write access to that team (a non-member admin cannot, as for issues)     |
| Edit or archive a private view      | Its owner                                                                                |
| Edit or archive a team view         | Its creator, the team's lead, or an admin, each with write access to the team            |
| Move private → team                 | The owner, with write access to the target team; the filters are validated for that team |
| Move team → private                 | Only the creator (`createdBy`), only into the creator's own `user:` scope                |
| Read a team view of a non-warm team | An admin, on the web, through `views:listTeamViews`; read-only                           |

`views:listTeamViews` returns `NOT_FOUND` for a team the caller cannot read, so the answer does not reveal that the team has views.

## 3. Filter and display schema v1

A closed list of fields, combined with AND; each takes a set of values (OR inside the field). An absent field does not filter.

| Field            | Values                                                               | Validated on a team view against               |
| ---------------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| `teams`          | team ids (more than one only on private views)                       | exactly `[teamId]`                             |
| `statusCategory` | `backlog`, `unstarted`, `started`, `review`, `completed`, `canceled` | —                                              |
| `statusIds`      | status ids                                                           | statuses of the view's team                    |
| `assignee`       | member ids, `me`, `none`                                             | members of the workspace                       |
| `priority`       | 0 to 4                                                               | —                                              |
| `labels`         | label ids (any of)                                                   | labels in the team's scope or the `ws` scope   |
| `project`        | project ids, `none`                                                  | projects in the team's scope or the `ws` scope |
| `due`            | `overdue`, `today`, `tomorrow`, `thisWeek`, `none`                   | —                                              |
| `lease`          | `active`, `none`                                                     | —                                              |

`statusCategory` and `statusIds` combine with AND, like any two fields: `statusIds` narrows inside the categories. Private views are not validated against a team; an id that no longer resolves (an archived label, a team the viewer left) matches no row and its chip reads "Unknown", and the stored filter is not rewritten. Archived issues never match.

`display`, all closed enums:

- `layout`: `list`, `board`, `calendar`.
- `groupBy`: `status`, `assignee`, `priority`, `project`, `none` (the board requires `status`).
- `orderBy`: `manual` (`sortKey`), `priority`, `dueDate`, `updatedAt`, `createdAt`.
- `fields`: a subset of `key`, `priority`, `status`, `assignee`, `labels`, `project`, `dueDate`, `lease`.

This schema is also the agents' query language: Layer 8a.1b and 8b reuse it for `issues.list` filters (decision 24). `calendar` stays in the `layout` enum so deferred 5b.2 needs no schema change; until then no UI offers it.

Relative tokens resolve with the viewer's zone and week start (decisions 6 and 7). The evaluator is `evaluateView(filters, rows, context)` in `@rumik/domain`; `context` holds the viewer's member id, today's date, the week start and `leasesByIssue` (issue id to `{ agentName, expiresAt, runUrl? }`, built from unexpired `issueLeases` holders, empty before 8a). A test pins every input.

**Built-in presets** (team presets and My active work in 5a.2; Today and This week in 5b.1), as v1 filters (`T` is the team's id):

| Preset             | Scope    | Filter                                                                           | Display                         |
| ------------------ | -------- | -------------------------------------------------------------------------------- | ------------------------------- |
| All issues         | team     | `{ v: 1, teams: [T] }`                                                           | board, group by status, manual  |
| Active             | team     | `{ v: 1, teams: [T], statusCategory: ["unstarted", "started", "review"] }`       | board, group by status, manual  |
| Needs attention    | team     | `{ v: 1, teams: [T], priority: [1, 2], statusCategory: [open categories] }`      | list, group by priority, manual |
| Agent leases       | team     | `{ v: 1, teams: [T], lease: ["active"] }`                                        | list, no grouping, `updatedAt`  |
| My active work     | personal | `{ v: 1, assignee: ["me"], statusCategory: ["unstarted", "started", "review"] }` | list, group by status, priority |
| Today and tomorrow | personal | `{ v: 1, assignee: ["me"], statusCategory: [open categories] }` then decision 5  | its own grouping                |
| This week          | personal | the same filter, then decision 8                                                 | its own grouping                |

"Open categories" are `backlog`, `unstarted`, `started`, `review`. Priority 1 is Urgent and 2 High. "Ready for agents" from the v6 mockup has no backing field (open question 3).

## 4. Day math (5b.1)

- **Today:** `Intl.DateTimeFormat("en-US", { timeZone, year, month, day }).formatToParts(now)` gives the civil date in the zone; the domain builds `YYYY-MM-DD` from the parts, never from the locale's formatted string.
- **Arithmetic:** tomorrow, the week's days and the month grid add days to a civil date through `Date.UTC(y, m, d + n)`, which has no DST. Comparing with `dueDate` is a string comparison.
- **Refresh:** one `useToday()` hook re-reads the clock every 60 seconds and on `visibilitychange` (to visible) and window `focus`, and re-renders only when the date or a lease state changed. It never computes the next local midnight, so a zone whose midnight does not exist on a DST day, or a laptop waking from sleep, is right within a minute.
- **Zone resolver:** try `memberPrefs.timezone`, then `workspaces.timezone`, then `UTC`, keeping the first one `Intl.DateTimeFormat` accepts. A rejected stored name shows a notice in settings.
- **Readiness:** Today and This week wait for the `ws` scope (workspace zone, members) and the `user:` scope (member id, prefs) before computing anything.

## 5. Calendar (5b.2, deferred after the Linear cutover)

A month grid of six weeks starting on the week start. Each day lists its issues by priority, then `sortKey`, with a "+N more" overflow. The grid itself is zone-free (dates only); only the "today" highlight uses the viewer's zone. The layout is one more value of `display.layout`, so it applies the view's filters like list and board. Drag uses the same optimistic `engine.write` path as the status menu:

- Day to day: patch `dueDate`; if the new date is before `startDate`, also patch `startDate` back by the same number of days.
- Tray to day: patch `dueDate`; if the issue has a `startDate` after that day, set `startDate` to the same day.
- Disabled, with a tooltip, on issues of a team the viewer only reads, and on the desktop while draft mode is on.

Layer 6 later draws sprint bands behind the days.

## 6. Persisted last sync (5a.1)

When a round ends with `state: "idle"`, the engine also upserts `{ table: "syncMeta", id: "lastSyncedAt", scopeKey: "ws", data: { at } }` through the store. `createSyncEngine` reads it before its first round and seeds `SyncStatus.lastSyncedAt`. The row is local only: `syncMeta` is not in `ENTITY_TABLES`, so the schema guard and the feed ignore it, and purging the `ws` scope (losing the workspace) removes it with everything else. The footer and both views show it when `state` is `offline` or `error`.

## 7. Coordination with Layer 8a

- 8a.1 adds `issueLeases` to the `team` bootstrap; 5a.1 adds `views` there. Whichever merges second rebases `BOOTSTRAP_TABLES` and `ENTITY_TABLES`; one schema guard backfill covers both.
- 8a.2 builds the lease chip in `@rumik/web-ui` and lists the board, list and peek (its AC16). If 5b.1 merges first, 8a.2 also places the chip in Today and This week; if 8a.2 merges first, 5b.1 places it. The `lease` filter and the Agent leases preset work either way, from the map.
- The umbrella's Layers table is also edited by the 8a design PR; this spec touches only rows 5 and 6, §3.3, §8 and the status lines.

## 8. State of the art consulted

- Linear's My Issues splits assigned, created, subscribed and activity tabs; its Focus grouping orders assigned issues by what to work on first (urgent, then SLA). It is the daily view; Linear documents no issue calendar. <https://linear.app/docs/my-issues>
- Linear custom views are personal or shared; a view scoped to a team is shared only inside that team and listed under Team views. <https://linear.app/docs/custom-views>
- Notion's calendar is a view of a database with a Date property; items without a date sit in a separate section, weeks are a layout option, and the full calendar is the separate Notion Calendar app. <https://www.notion.com/help/calendars>
- Things 3 lists Today (with a This Evening section) and Upcoming, where the next seven days start with tomorrow and dragging a to-do to another day reschedules it. <https://culturedcode.com/things/support/articles/4001304/>
- Todoist's Upcoming shows the next seven days and beyond across all projects; dates are floating by default, and a fixed time zone is opt-in per task. <https://todoist.com/help/articles/plan-ahead-with-upcoming-view-KgKpuaGq>, <https://todoist.com/help/articles/360001450039>
- Obsidian's Daily notes core plugin opens or creates the note for today's date, from a template and folder. <https://obsidian.md/help/plugins/daily-notes>
- `Intl.Locale.prototype.getWeekInfo()` reports a locale's first day of the week, but MDN's compatibility data has flagged it as not available in every major browser. <https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Locale/getWeekInfo>

Not found: how Linear computes "due today" for members in different zones. Decision 6 is this design's own choice.

## 9. Reviews this design had

- **Verifier, one pass (Gemini 4 Neon, 2026-12-12).** 14 findings, each checked against the code; all 14 applied. One premise was off: no 1-minute ticker exists in the code, so 5b.1 builds `useToday()` (§4). What changed: the lease reads 8a's `issueLeases` holder through a map, with 8a.2's chip, and the agent-name open question is gone (decision 9); `lastSyncedAt` is persisted locally (decision 19); both peeks gain date fields (decision 18); the visibility-move and edit rules name who may do each action, and ids are validated against the team (decisions 11 and 12); deletion is an archive, and `memberPrefs` is a server-upserted singleton whose id is the member id, with a guarded branch-copy migration (decisions 13, 15 and 16); presets have exact filters, `display` has closed enums, and "Ready for agents" waits for a field (§3, open question 3); the web admin's live team views, a members' preferences screen, the guard's all-scope backfill and the `timezone` spelling were corrected (decisions 10 and 22, §1); pins check warm scopes, not team rows (decision 14); day math uses `formatToParts`, UTC civil dates and a minute check instead of midnight scheduling, with a safe zone resolver and no write on read (decisions 6 and 20); `pins` and `teamPrefs` fold into `memberPrefs` (decision 13); This week's precedence is explicit (decision 8); the criteria were tightened and a docs criterion added (AC13, AC14, AC21, AC22, AC24, AC30, AC31); umbrella leftovers fixed. The 4-PR split and `v: 1` stay, as the last finding advised, and `due` lost its date range.
