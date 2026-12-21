---
title: Views
description: Saved views, the built-in presets, the filter bar, the month calendar, member preferences and the shared evaluator behind Today and This week
lastVerified: 2026-12-19
paths:
  - packages/domain/src/views
  - packages/domain/src/views/calendar.ts
  - packages/sync-react/src/issue-calendar.ts
  - packages/web-ui/src/components/rumik/issue-calendar
  - packages/convex-api/convex/views.ts
  - packages/convex-api/convex/memberPrefs.ts
  - packages/sync-react/src/views.ts
  - packages/sync-react/src/member-prefs.ts
  - packages/sync-react/src/my-day.ts
  - packages/sync-react/src/use-clock.ts
  - packages/web-ui/src/components/rumik/view-switcher.tsx
  - packages/web-ui/src/components/rumik/filter-bar.tsx
  - apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx
  - apps/desktop-tauri/src/features/issues/team-issues-screen.tsx
  - apps/desktop-tauri/src/features/tabs/desktop-location.ts
---

# Views

## What it does

A view is a saved question over a team's issues: a **filter** (which issues), a **display** (layout, grouping, order) and a name. The team issues screen, on the web and in the desktop app, opens one at a time:

- **Presets in code** — All issues, Active, Needs attention, Agent leases and My active work. They are never stored rows and never shared.
- **Personal saved views** — a member saves the filters on screen under a name, renames it, archives it. They live in the member's `user:` scope, so only that member ever receives them, and the other app gets each change through sync.
- **Today and This week** — presets over the same evaluator, on screens of their own (see [issues](issues.md#today-and-this-week)).
- **Month calendar** — a third layout beside list and board: a six-week grid with each issue on its due date, and a collapsible "No due date" tray beside it. Dragging a card to another day, from the grid or the tray, changes its due date.

The **filter bar** edits every v1 field: status type, status, assignee (`Me`, `Unassigned`, a member), priority, label, project, due (`Overdue`, `Today`, `Tomorrow`, `This week`, `No due date`) and agent lease. A present filter list that is empty is never written; unchecking the last option removes the field. Switching a view or editing the bar is local: it sends no request and no engine write. Only saving, renaming and archiving write.

Shared-team views, pins, a team default view and a view settings editor are designed and deferred (see _Deferred_ below). The data model already stores everything they need.

## How it works

1. **One evaluator, three readers.** `@rumik/domain/views` holds the closed filter schema (`viewFiltersV1Schema`, `v: 1`), `evaluateView`, the day math, the presets, `groupToday`/`groupThisWeek` and the grouping and ordering a team screen uses (`groupViewItems`). The web, the desktop and later the agents' CLI return the same rows because they call the same functions.
2. **Which view opens.** `resolveSelection` takes the candidates in order — the URL's `view` parameter, then the desktop tab's stored view — and opens the first that is a team-screen preset or an existing, unarchived view; otherwise All issues. Today and This week are skipped: they are screens of their own.
3. **Context.** `useViewEvalContext` builds what the evaluator needs from the replica: who "me" is, today in the viewer's zone (a minute clock), the week start, the team's status categories and the lease map. The `user:` scope must have a cursor before `me` or a date can be read, and until then the screen says "Syncing your workspace" instead of showing wrong rows.
4. **Rows are grouped by the view's display.** `groupViewItems` groups by status, priority, assignee, project or nothing and orders by manual position, priority, due date, updated or created time. A board is offered only when the view groups by status.
5. **Saving.** `useViewActions` writes `views:createView` (with a client-made `viewId`), `views:updateView` and `views:archiveView` to the member's `user:` scope through the outbox, each with an optimistic row so the switcher updates at once. A name is trimmed, must not be blank and is at most 80 characters (the server's limit). Rename and archive are offered only on the member's private views; a team's shared view is listed read-only until the shared-views UI ships.
6. **The calendar.** `placeOnCalendar` (in `@rumik/domain/views`) puts the screen's filtered issues on their `dueDate`, by priority and then `sortKey`; issues without a due date go to the tray. `monthGrid` draws six weeks from the member's week start and `calendarDropPatch` builds the patch of a drop. `useIssueCalendar` (`@rumik/sync-react`) holds the month on screen, applies the placement and keeps a dropped card on its new day until the rows show the date, the write fails, or two seconds pass after the write is accepted; a drop on a day that already shows three cards opens that day. `IssueCalendar` (`@rumik/web-ui`) is presentational: it draws the grid, handles the pointer drag and calls `onMove(item, day)`. Each app wires it to its own write path: web `saveEdit`, desktop `write`. A day lists three cards and a "+N more" toggle. The grid is date-only; only the "today" mark uses the viewer's zone.
7. **Which layout opens.** The layout is `?layout=` on the web and a field of the desktop tab location; picking a saved view whose stored layout is `calendar` switches the screen to it. "Save as view" stores `calendar` when made from the calendar screen. Where the team's saved views are not loaded (an admin on a team they have not joined), the calendar is not offered.
8. **Desktop.** A team-issues tab location carries its `view`, so a view opens in a tab, survives a restart, and a pinned tab stays local to its device.
9. **A view from a newer build.** A row whose `filters.v` this build does not know is listed with a notice ("made by a newer version"), shows no rows and cannot be renamed or edited; it can still be archived.

## Contracts

- `views` and `memberPrefs` are synced tables (`ROOT_KINDS`, `ENTITY_TABLES`, `BOOTSTRAP_TABLES`). A view lives in `user:<memberId>` or `team:<id>`; `memberPrefs` is one row per member, its id equal to the member id.
- `@rumik/domain/views`: `monthStartOf`, `shiftMonth`, `monthGrid`, `placeOnCalendar`, `calendarDropPatch`. `@rumik/sync-react`: `useIssueCalendar`, `calendarMoveBlock`, `displayToSave`. `@rumik/web-ui`: `IssueCalendar`. `display.layout` already allowed `calendar`, so no schema, server or migration change.
- Convex: `views:createView`, `updateView`, `archiveView`, `moveView`, `listTeamViews`, and `memberPrefs:updateMemberPrefs`. The server validates every id in a filter against the view's team on create, update and move.
- `@rumik/sync-react`: `useViews(teamId)`, `useViewActions()`, `useViewEvalContext(teamId, statuses)`, `useMemberPrefs()`, `useMyDay`, `useClock`.
- The lease map comes from synced `issueLeases` rows (shipped in Layer 8a, [agents](agents.md)); when no issue has an active lease it is empty and nothing throws.

## Decisions

- **Home's panel holds the "my work" filters (Today, Assigned to me, Created by me) and the member's pins; Home's body shows my open issues in the current sprints, the private block, the unread Waiting on you and Subscribed Inbox blocks, the current sprint card and, on the desktop, a quick-note card.** Home answers "what is mine right now"; Inbox shipped ([inbox](inbox.md)) and the reopened decision now shows the two unread slices on Home with links to the Inbox screen. The screen is described in [workspace-and-teams](workspace-and-teams.md#home-wslug). _Rejected:_ Home without a panel, or waiting for a future Inbox. _Reopen when:_ Home becomes too tall on small screens and the blocks move behind a toggle.
- **Layer 5 shipped in four PRs and defers the rest until after the Linear cutover**: 5a.1 the whole data model and evaluator, 5b.1 Today, This week and the date fields, 5a.2 the filter bar, presets and personal views, 5b.2 the month calendar. Shared-view UI, pins and team defaults wait. 5a.1 keeps every field and rule, so the deferred UI needs no migration. _Rejected:_ four PRs before the cutover. _Reopen when:_ the Linear cutover ships, or a teammate needs shared views.
- **Today and This week are presets in code over the shared evaluator, personal and cross-team**: "assigned to me" resolves per viewer and the data is in the replica. _Rejected:_ a server query `issues:myDay` (it fails offline on the desktop). _Reopen when:_ members want to save or share a variant of Today.
- **Today's groups, in precedence, are Overdue, Today and Tomorrow**: due before today; due today, or status category `started` or `review`; due tomorrow. Completed, canceled and archived issues are hidden. The precedence puts each issue in exactly one group. _Rejected:_ showing started work under its due day. _Reopen when:_ members ask to see what they finished today.
- **This week is Overdue, one group per day from today, then "In progress, no date this week"**: a date beats a status, so planned work sits on its day, and past days would only repeat Overdue. _Rejected:_ drawing past days. _Reopen when:_ members want a weekly review of finished work.
- **"Today" is in the viewer's zone, and nothing is written on read**: `memberPrefs.timezone`, then `workspaces.timezone`, then `UTC`, through a resolver that skips a name the runtime rejects. Settings offer "Use this device's zone". _Rejected:_ the team's zone (a member of two teams gets two "todays"), and prefilling the device zone on first read. _Reopen when:_ a screen must show a team-wide "today", such as a sprint's last day.
- **The week starts on `memberPrefs.weekStartsOn`, Monday by default**: one stored value gives the same week on every device. _Rejected:_ deriving it from the locale (`Intl.Locale` `getWeekInfo` is not in every browser). _Reopen when:_ members say the default is wrong for their region.
- **Day math lives in `@rumik/domain`**: today comes from `formatToParts` in the zone and day arithmetic runs on UTC civil dates. Screens recompute every minute and on `visibilitychange` and `focus`; nothing schedules local midnight. _Rejected:_ a timer for the next midnight (a zone can skip midnight on a DST day and a sleeping laptop fires late). _Reopen when:_ a screen needs sub-minute accuracy at midnight.
- **The lease comes from a map of synced `issueLeases` rows**: the holder snapshot (`agentName`, `expiresAt`) is the only source of the name, because `agents` never reach a teammate's feed. A lease shows while `expiresAt` is after now. When no issue has an active lease, the Agent leases preset shows its empty state, "No issue is held by an agent right now.", and never throws. _Reopen when:_ the agents server ships a holder without `agentName` or `expiresAt`.
- **Today, This week and the view pills cover warm teams only**: the replica holds only warm scopes, and an admin writes in a team only after joining it. On the web, an admin's non-warm team screen stays read-only, as `LiveTeam` does for issues, and gets no switcher. The desktop is warm-only. _Rejected:_ live queries inside Today. _Reopen when:_ admins are often assigned in teams they have not joined.
- **A view lives in `user:<memberId>` or `team:<id>`, and only its creator moves it**: into their own user scope or a team they can write, reusing `moveIssue`'s `exit` and `enter`. A creator, the team lead or an admin with write access edits or archives a team view. _Rejected:_ letting a lead move a member's view (it would take it from the team). _Reopen when:_ the `ws` scope gets views.
- **`filters` is typed and versioned with a closed field list, and `display` has closed enums**: web, desktop and the later CLI must return the same rows, and a team view must not reveal another team's ids. _Rejected:_ free-form JSON. _Reopen when:_ a filter needs a field the closed list cannot express.
- **The v1 filter schema is also the agents' query language**: layers 8a.1b and 8b reuse it for `issues.list`. _Rejected:_ a separate agent query syntax. _Reopen when:_ agents need a filter the v1 field list cannot express.
- **A present empty filter list matches nothing, so the bar never writes one**: unchecking the last option removes the field (`setFilterValues`). A deleted label or member that a saved view still names stays listed in its dropdown so it can be unchecked. _Rejected:_ treating an empty list as "no filter" (a stored `{ labels: [] }` would silently match everything). _Reopen when:_ the schema gains an explicit "any" token.
- **`memberPrefs` is one row per member in `user:<memberId>`, its id equal to the member id**: the server upserts it by workspace and member, and it holds pins (at most 50) and default views by team. There are no `pins` or `teamPrefs` tables. _Rejected:_ pin rows (revive on re-pin, duplicates from two devices). _Reopen when:_ two devices editing pins at once lose changes members notice.
- **A pin or default whose target is unreadable is hidden, never removed**: readable means a view row that is present and not archived, or a team whose scope is warm (on the web, or the viewer is an admin). A team row in `ws` is not proof, since every member holds every team row there. _Reopen when:_ hidden entries pile up.
- **Deleting a view archives it**: `OPERATION_KINDS` has no delete, and adding one changes the protocol for every client. Archived views and rows never match or show. The desktop and web archive after one confirmation click. _Rejected:_ a new `delete` operation kind. _Reopen when:_ archived views measurably slow a team's bootstrap.
- **`autoStartOnBranchCopy` moves into `memberPrefs`**: after the `user:` scope is ready, a device copies its old `localStorage` value only when the row has none, and removes the key once the synced row holds it. _Rejected:_ a per-device copy (it diverges). _Reopen when:_ never expected.
- **Preferences get a screen every member can open**: a web route and the desktop Settings tab, because Settings → Members is admin-only. _Reopen when:_ the preferences outgrow one screen.
- **The view the screen shows is in the URL on the web and in the tab on the desktop**: `?view=<preset id or view id>` and a `view` field on the team-issues tab location. A missing, archived or unreadable view opens All issues, silently. The desktop stored-tabs envelope moved to version 2 and still reads version 1, because a team-issues location changed shape. _Rejected:_ remembering the last view in `localStorage` (two devices disagree, and a link would not open what it was copied from), and a new tab kind for a view (every team location would need two kinds). _Reopen when:_ members expect the last view to come back without a link.
- **Editing the bar never changes a stored view**: the bar edits a draft copy that is dropped whenever the member picks a view (even the one already open), and the switcher offers "Save as view" while the draft differs from the selection. A saved view stores the draft filters with the selection's layout, grouping and order. _Rejected:_ saving on every click (a stray click would rewrite a view other devices already use). _Reopen when:_ the view settings editor ships and a view has settings the bar cannot show.
- **A private draft create shows in a filtered list only when the filter names at most a team**: its status, assignee and labels are not on a synced row yet, so a narrower filter cannot judge it. _Rejected:_ evaluating drafts against filters (a draft would flicker in and out as the member edits it). _Reopen when:_ drafts become synced rows.
- **Pure logic lives in `@rumik/domain`, shared presentation in `@rumik/web-ui`, and each app wires them to its replica**: the evaluator, grouping and the filter bar's option lists are pure; `ViewSwitcher` and `FilterBar` take plain props. No SQLite migration was needed. _Rejected:_ per-app copies of the evaluator. _Reopen when:_ a screen needs storage the generic rows cannot serve.
- **The issue-level timeline is removed, and the `timeline` layout value does not exist**: bars from start to due date plan single tasks, a need nobody stated. _Rejected:_ keeping it "for later" in the layout union. _Reopen when:_ a project roadmap needs projects as bars over time.
- **The month calendar is a grid of issues on `dueDate` with drag to change the date; no hour grid, no week or day grid and no external calendar sync**: Linear has no issue calendar, Notion's is a database layout. It is one more `display.layout` value, so it applies the view's filters like list and board. _Rejected:_ an hour grid or Google sync. _Reopen when:_ members ask to schedule work in hours, or meetings become a feature.
- **A calendar drop is one patch through the normal write path**: the due date moves to the day; a drop before `startDate` moves `startDate` in the same patch, by the same number of days (but never past the new due date), and a card with a start date after the day dropped from the tray gets that day as its start. The server rejects out-of-order dates (`validateDateOrder`), so two patches would fail halfway. The card shows on its new day at once and returns if the write fails; the web app reports the failure in a toast and the desktop app in the same error line as a board move. Opening a saved view that stores list or board never switches the screen away from the calendar, so the member's layout choice stays theirs. _Rejected:_ two patches for one drag. _Reopen when:_ the server accepts a date order that is fixed later.
- **Calendar drag is off where it cannot work, with a tooltip that says why**: for a member who cannot write the team ("You can view this team but not edit it"), for a card still being created in a draft, and, on both apps, while draft mode is on ("Draft mode is on"), because a drafted date would not move the card until the draft is published. The grid still opens and cards still open their issue. _Rejected:_ allowing drag in draft mode on the web (the same snap-back). _Reopen when:_ the grid can show drafted dates.
- **Unscheduled issues sit in a collapsible "No due date" tray beside the grid**: open by default, as in Notion, and dragging from it sets a date. _Rejected:_ hiding them (an issue without a date could not be scheduled from the calendar). _Reopen when:_ teams have so many undated issues that the tray needs paging or a search.
- **Calendar drag uses pointer events, not the HTML5 drag API**: Tauri's file drop handling breaks the HTML5 API on Windows, and one implementation serves both apps. A drag starts after 4px, Escape cancels it, and the drop day is found with `document.elementsFromPoint`. _Rejected:_ a drag-and-drop library (a dependency for one screen). _Reopen when:_ keyboard-only scheduling needs a drag alternative; today a member sets dates in the issue peek.
- **Sprint bands go behind the days later**: Layer 6 adds them as another layer in the day cells, which already receive their issues as a `byDay` map. Nothing about sprints is stored or drawn yet. _Reopen when:_ Layer 6 ships.

### Deferred after the Linear cutover

Designed, not built or checked yet. Stored fields already exist, so none of these needs a migration.

- **Shared views UI**: team visibility and visibility moves from the UI, and the admin's read-only team views on the web. Workspace views stay out of scope.
- **Sidebar pins** from `memberPrefs.pins`, and the **per-team default view** from `defaultViewsByTeam`.
- **View settings editor** (group, order, fields). Until it ships, a saved view stores the screen's current layout with the preset's grouping and order.
- **A daily note** is an idea for the documents layer, not a views feature.
- **Out of scope for good here**: issue timeline, recurring dates, calendar sync, notifications for due dates, writing leases (the agents layer).

## Gotchas

- **A view from a newer build must not read as "every issue"**: an older client that parsed `filters.v = 2` as empty would show every issue. `parseViewFilters` returns `unsupported-version`, the row is kept, and the screen shows the notice and no rows.
- **Day boundaries**: the code must use the viewer's zone, not the UTC date, and a minute clock, not a midnight timer (see the decisions).
- **A team view naming another team's ids leaks their names**: the server checks every id against the view's team on create, update and move.
- **An empty lease map is valid**: when no issue in the team holds an active lease in `issueLeases`, the Agent leases preset shows its empty state rather than an error.
- **Convex rejects an update of a newer-version view** with `CONFLICT` and `reason: "newerVersion"`; the client refuses first, so nothing is queued.
