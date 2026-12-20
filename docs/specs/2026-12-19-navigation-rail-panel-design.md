# Navigation: Rail + Panel

- **Status:** approved by the owner in chat (2026-12-19); revised after one verifier pass (GPT Sol). Tracker: [#226](https://github.com/niway-dev/rumik-workspace/issues/226).
- **Design source:** the canvas page "Navigation proposal · Rail + Panel" in the Rumik design space
  (<https://claude.ai/artifact/9J9M8BwfS9bUzXNwo4HxmT#page-90ce75d1fdba>), artboards Nav-Map, Nav-Home,
  Nav-New, Nav-Work, Nav-Docs, Nav-Notes and Nav-Calendar. Build to that design; this spec records
  where the build departs from it and why.
- **Build:** every layer runs in its own thread on `claudeAgent` / `claude-sonnet-5-5`, effort high, and launches the next layer on the same model and effort.
- **Parent docs:** [workspace-and-teams](../features/workspace-and-teams.md), [docs-bank](../features/docs-bank.md),
  [desktop-tauri](../features/desktop-tauri.md), [views](../features/views.md), [sprints](../features/sprints.md),
  [notes](../features/notes.md), [web-ui-and-tokens](../features/web-ui-and-tokens.md), [architecture](../architecture.md).

## Summary (one minute)

Rumik's web and desktop apps replace today's per-section sidebars with one rule for where things
live: a fixed **rail** (48 px) says where you are, one **panel** (272 px default, resizable, one width
for every area) says what is inside, and the content fills the rest. On desktop, tabs keep only what
you opened. The rail holds Home, Issues, Docs, Notes (desktop only) and Calendar, plus New, Search,
Settings and the account. Teams move inside the Issues panel, the docs explorer becomes that same
panel, one New menu replaces the scattered create buttons, shortcuts move into one registry, Home is
rebuilt around "what is mine now", and a Calendar area lines up every team's sprints and closes them.
Inbox is a separate design.

<!-- visual: canvas "Navigation proposal · Rail + Panel" (link above) -->

```mermaid
flowchart LR
  Tabs["Tabs (desktop): open items"] --- Rail
  Rail["Rail 48px: Home · Issues · Docs · Notes · Calendar | New · Search · Settings · Account"] --> Panel["Panel 272px: area content (filters, teams, folders, notes, sprints, settings)"]
  Panel --> Content["Content: list, doc, note, calendar"]
```

## What changes

| Thing                | Today                                                                             | After                                                                             |
| -------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Shell                | Each app composes `AppShell` + `WorkspaceSidebar`; Docs swaps in a second sidebar | Shared rail + panel shell in `@rumik/web-ui`, used by both apps                   |
| Teams                | Top-level rows of the global sidebar                                              | Inside the Issues panel (team → Issues, Sprints, Views)                           |
| Docs                 | `DocsExplorerSidebar` replaces the global sidebar (256 px)                        | The explorer is the Docs panel, same width as every panel                         |
| Notes                | Desktop sidebar row after Docs                                                    | Desktop rail area, amber; hidden on web until a web Notes screen exists           |
| Create               | Compose button, Home button, Docs header, Notes header                            | One New menu (Issue, Doc, Note, Record a meeting) from the rail                   |
| Shortcuts            | Spread over five files, `C` is the only global letter                             | One registry with per-platform defaults                                           |
| Sprints across teams | Per-team Sprints screen only                                                      | Calendar area: every team's sprints on the same dates, close and start from there |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                      | Reopen when                                                 | Lands in                               |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| 1   | The rail lists areas, not teams; Home, Issues, Docs, Notes (desktop), Calendar; New, Search, Settings and the account sit in the rail's foot                                                                                                                                                                                                                                                                                                                                                  | The owner named Issues, Docs, Notes and Settings as the main areas and kept Home and Calendar from the design; a team is a filter on work, not a place. Rejected: teams as top-level rows (today)                                                        | A team needs a home page of its own beyond its issues       | `docs/architecture.md` (Invariants)    |
| 2   | Inbox is not in this work; no rail item, no "Waiting on you" block on Home                                                                                                                                                                                                                                                                                                                                                                                                                    | Notifications are their own subsystem (what creates an event, read state, agent runs). Rejected: building the notification model inside the shell work                                                                                                   | The Inbox design is approved                                | `docs/features/workspace-and-teams.md` |
| 3   | One panel, resizable, one stored width for every area (default 272 px, 220–480), replacing the separate workspace (240) and docs (256) preferences                                                                                                                                                                                                                                                                                                                                            | Keeps "one panel, one width" from the design without taking away resizing. Rejected: fixed 272 (loses a shipped preference); one width per area (two sources of layout)                                                                                  | Members ask for a different width per area                  | `docs/features/web-ui-and-tokens.md`   |
| 4   | On desktop the area follows the active tab's location. A rail click is today's guarded sidebar `go` action (focus a tab already at the destination, else navigate the active tab; a pinned tab stays put and the destination opens in another tab; the 20-tab cap refuses as today; a dirty editor asks Stay/Discard); ⌘-click (Ctrl-click off macOS) opens a new tab                                                                                                                         | No second source of truth beside tab state, and the rail inherits the tested dedup, pin and guard rules. Rejected: a global area independent of tabs (two states to reconcile)                                                                           | Members want the rail to keep its area while switching tabs | `docs/features/desktop-tauri.md`       |
| 5   | Shortcuts live in one registry in `@rumik/web-ui` with defaults per app (web, desktop) and per OS (macOS, other). Areas use `G` chords on both apps (`G H` Home, `G I` Issues, `G D` Docs, `G N` Notes on desktop, `G C` Calendar, `G S` Settings). Desktop keeps `⌘1`–`9` for tabs. Deliberate replacements: desktop `⌘N` (today New issue) and web `C` (today New issue, New doc or New note by screen) open the New menu; desktop `C` is removed                                           | `G` chords collide with no browser or OS binding (Chrome on Linux takes `Alt+1`–`8`, browsers take `⌘1`–`9` and `⌘N`, desktop tabs take `⌘1`–`9`). Rejected: digit chords for areas; renaming letters one by one. A customization screen is out of scope | The owner settles final keys, or members ask to rebind      | `docs/features/web-ui-and-tokens.md`   |
| 6   | One New menu in the rail replaces the global create buttons (sidebar compose, Home, Docs header, Notes header); contextual creates stay (per-folder `+`, New sprint)                                                                                                                                                                                                                                                                                                                          | One entry point to create anything, prefilled from where you are. Rejected: keeping a different button per section                                                                                                                                       | A section needs a create flow the menu cannot prefill       | `docs/features/workspace-and-teams.md` |
| 7   | The user-facing word is **Issue** (no "ticket", including Notes formalize) and **Sprint** stays (the design's "Cycle" labels render as "Sprint")                                                                                                                                                                                                                                                                                                                                              | Code, docs and shipped screens use `issue` and `sprint` (sprints decision "the name is sprint"). Rejected: renaming to Cycle in this work                                                                                                                | The owner prefers Cycle                                     | `docs/features/sprints.md`             |
| 8   | Calendar is its own rail area, replica-driven: one lane per team the member belongs to, sprints as bars on shared dates; a team with no sprint shows "No sprints planned" (teams have no sprints-off flag); the due-date month calendar stays a layout of issue lists                                                                                                                                                                                                                         | Sprints are a team-scope synced table, so the replica already holds every lane. Rejected: a server query across teams; merging with the due-date calendar                                                                                                | Calendar needs events that are not sprints                  | `docs/features/sprints.md`             |
| 9   | Closing a sprint asks where the unfinished issues go: the next open sprint or no sprint. `sprints:closeSprint` gains optional `carryTo: "next" \| "none"` (default `"next"`). The first close that marks the sprint `closing` stores the policy on the sprint row beside the fixed target; later batches, the watchdog and the cron read it from the row; a second close with a different choice is refused, the same choice is a no-op; the cron never sets a policy (absent means `"next"`) | Batches and recovery carry only the actor today, so an argument alone would be lost on retry. Rejected: a separate "move to backlog" pass after closing; passing the choice through batch arguments                                                      | Teams want to split unfinished issues between targets       | `docs/features/sprints.md`             |
| 10  | Only a started sprint (`startsOn` ≤ the team's civil today) can be closed by hand. When it closes on or before its last day, its `endsOn` becomes `max(startsOn, today − 1)` in the team's zone, written as a revisioned sprint patch in the same mutation that marks it `closing`. "Start <next> now" appears once the close finished (`closedAt` set) and moves the next sprint's `startsOn` to the first free day (today, or tomorrow when the closed sprint started today)                | Dates are inclusive and closed sprints count for overlap, so a same-day handoff needs the closed sprint to end the day before. Rejected: excluding closed sprints from the overlap check; exclusive end dates (a contract change for every client)       | Teams want planned and actual dates kept apart              | `docs/features/sprints.md`             |
| 11  | Home's panel holds "my work" filters (Today, Assigned to me, Created by me) and the member's pins; Home's body shows my open issues in the current sprints, the private block (drafts, plus notes on desktop), the current sprint card and, on desktop, a quick-note card                                                                                                                                                                                                                     | Home answers "what is mine right now". "Subscribed" and "Waiting on you" wait for Inbox. Rejected: Home without a panel                                                                                                                                  | Inbox ships (add Waiting on you and Subscribed)             | `docs/features/views.md`               |
| 12  | The tab bar shows open items only; areas never auto-pin; existing pinned tabs keep working                                                                                                                                                                                                                                                                                                                                                                                                    | The design removes Home and Inbox from pinned tabs; today nothing is pinned by default already. Rejected: deleting pinning                                                                                                                               | Members stop using pinned tabs                              | `docs/features/desktop-tauri.md`       |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                                         | Criteria                         | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | --------- | ---------- |
| 1   | Shared contracts and components in `@rumik/web-ui`, not yet mounted by the apps' shells: rail, panel, area model, the ordered route/location → area matrix as a pure function, area panel builder, single panel width preference, and the shortcut registry with every existing binding moved in unchanged (command menu and onboarding read labels from it) | AC1, AC5, AC10, AC11, AC22, AC20 | 🟡 Medium | —          |
| 2   | The **web** app mounts the rail shell: Home, Issues (teams in panel), Docs (explorer in panel), Settings; old `WorkspaceSidebar`/`DocsSidebar` composition removed; `G` area chords                                                                                                                                                                          | AC2, AC3, AC4, AC20              | 🔴 High   | 1          |
| 3   | The **desktop** app mounts the shell inside the window chrome: area follows the active tab, rail actions through the guarded `go` action, Notes area (amber), docs explorer in panel, Settings area                                                                                                                                                          | AC6, AC7, AC8, AC9, AC20         | 🔴 High   | 2          |
| 4   | The rail New menu on both apps with context prefill and the deliberate key replacements (desktop `⌘N`, web `C`); global create buttons removed                                                                                                                                                                                                               | AC12, AC13, AC20                 | 🟡 Medium | 3          |
| 5   | Home rebuilt to the design on both apps: panel filters and pins, my issues in current sprints, private block, sprint card, desktop quick-note card                                                                                                                                                                                                           | AC14, AC15, AC20                 | 🟡 Medium | 4          |
| 6   | Sprint server: `closeSprint` `carryTo` with the policy stored on the sprint row, early-close `endsOn` trim, started-only manual close; the Sprints screen's close confirmation offers the choice                                                                                                                                                             | AC17, AC18, AC23, AC20           | 🔴 High   | 5          |
| 7   | Calendar area on both apps: team lanes, sprint detail, close dialog, start next sprint now, lead/admin gating. Last layer: absorb decisions into feature docs and `docs/architecture.md`, delete this spec                                                                                                                                                   | AC16, AC19, AC20, AC21           | 🟡 Medium | 6          |

## Open questions

None. Owner answers (2026-12-19): Inbox in a separate design; main areas Issues, Docs, Notes,
Settings, keep Home and Calendar; panel width, shortcut registry and Calendar per the
recommendation; Issue and Sprint as terms; Notes hidden on web; otherwise follow the design.

## Out of scope

- Inbox, notifications, "Waiting on you", "Subscribed" (separate design).
- A web Notes screen.
- A shortcut customization screen and final key choices beyond the defaults in decision 5.
- Renaming Sprint to Cycle.
- Mobile layouts; the narrow-window collapse of the rail (the desktop minimum stays 900×600).
- New server data for Home or Calendar beyond decisions 9 and 10.

## Failures this must protect against

- A deep link (`/w/$slug/team/$teamKey/issues?view=…`, `/w/$slug/docs/...`, `rumik://notes/...`) lands
  in the wrong area or loses its view, peek or doc selection.
- Desktop tab state persisted as envelope v2 fails to load after the update (tabs vanish or crash).
- The panel width preference resets on every launch, or the old 240/256 values break the layout.
- A shortcut fires while typing in an input, the editor or a dialog, or two registry entries bind the
  same key on one platform.
- The web build registers `⌘N` or `⌘1`–`9` and fights the browser.
- New → Issue opened outside a team has no team to prefill and creates the issue nowhere.
- Notes, Record a meeting or the quick-note card appear on web, where there is no Notes screen.
- Calendar shows teams the member is not in, or a team with sprints off renders an empty broken lane.
- Closing with `carryTo: "none"` moves finished issues, or the hourly cron starts passing a carry
  choice (it must keep today's behavior).
- Trimming `endsOn` on early close makes the closed sprint overlap check refuse the close itself, or a
  close on the sprint's last day changes nothing it should not.
- A second close request (double click, two members, retry) after the first marked the sprint `closing` changes the stored carry policy or the target.
- Area chords (`G` …) fire inside an input, the editor, an open dialog, the shortcut-capture field in Settings, or while a dirty-editor guard is showing.
- Starting the next sprint while the previous close is still `closing` leaves issues moved into a sprint whose dates were then refused.
- StyleX: new rail/panel components under `packages/web-ui/src/components` render unstyled in an app
  whose PostCSS `include` misses them.

## Acceptance criteria

- [ ] **AC1** `@rumik/web-ui` exports the rail + panel shell, an area model (`home`, `issues`, `docs`, `notes`, `calendar`, `settings`) and a panel builder; the panel content per area matches the design's Nav artboards, with "Cycle" rendered as "Sprint".
- [ ] **AC2** On web, every route under `/w/$slug` renders inside the rail shell with the area given by the AC22 matrix, and a direct load or Back/Forward keeps the `view`, `peek`, `doc` and layout search values (tests).
- [ ] **AC3** The Issues panel lists Workspace (Agents) and the member's teams, each expandable to Issues, Sprints and Views; teams are no longer top-level rows anywhere. ("All issues" waits for a workspace-wide issues list, which does not exist.)
- [ ] **AC4** The Docs panel is the existing docs explorer (search, workspace and team folders, My drafts in amber), rendered in the shared panel; no second sidebar replaces the first.
- [ ] **AC5** One panel width preference (default 272, clamp 220–480) drives every area on web and desktop; stored old workspace/docs widths are ignored without errors.
- [ ] **AC6** On desktop, the rail and panel render below the tab bar; the active area always matches the active tab's location kind.
- [ ] **AC7** A rail click runs the guarded `go` action (tests: a tab already at the destination is focused; a pinned active tab stays put and the destination opens in another tab; the 20-tab cap refuses; a dirty editor asks Stay/Discard); ⌘-click (Ctrl-click off macOS) opens a new tab; Back/Forward restore the previous area.
- [ ] **AC8** Desktop tab state saved by the previous build (envelope v2: tabs, pinned tabs, per-tab history and the closed-tab stack) loads unchanged after the update (test on a v2 fixture); a new `calendar` location kind persists and restores.
- [ ] **AC9** The desktop Notes area renders the notes list in the panel with the amber private styling; the web rail has no Notes item.
- [ ] **AC10** Every shortcut that exists today (`C` variants, `/`, `J`/`K`, `B`/`L`, tab chords including `⌘1`–`9`, `⌘N`, `⌘K`) is defined in the one registry with defaults per app and OS and works as before at layer 1; the command menu and the onboarding keyboard lesson read their labels from it.
- [ ] **AC11** The registry rejects (test) two entries bound to the same key on one app and OS; no single-key or `G`-chord shortcut fires while focus is in an input, textarea, contenteditable, an open dialog, the shortcut-capture field or a dirty-editor guard.
- [ ] **AC12** The rail New button and its shortcut (desktop `⌘N`/`Ctrl+N`, web `C`) open the New menu with Issue, Doc, and on desktop Note and Record a meeting; desktop `C` no longer creates; web registers neither `⌘N` nor any `⌘`/`Alt` digit chord.
- [ ] **AC13** New → Issue opens the composer with team and current sprint prefilled from the current team context, or the member's first team (asking for a team when they have several and no context); the sidebar compose, Home, Docs header and Notes header create buttons are gone, contextual creates remain.
- [ ] **AC14** Home's panel shows Today, Assigned to me, Created by me with counts, and the member's pins; selecting a filter changes Home's list.
- [ ] **AC15** Home's body shows my open issues in current sprints (opening the peek in place), the private block (my drafts; plus my notes on desktop), the current sprint card with progress, and on desktop the quick-note card; no "Waiting on you" block.
- [ ] **AC16** The Calendar area shows one lane per team the member belongs to, sprint bars on shared dates with today marked, "No sprints planned" for a team with none, a loading state while the team's sprints are not hydrated, the replica's lanes when offline, and a team/sprint list in the panel; a team whose scope is revoked disappears.
- [ ] **AC17** Closing asks, with the count of unfinished issues, whether to move them to the next open sprint or to no sprint; the choice reaches `closeSprint` as `carryTo` and is stored on the sprint row. Convex tests: more than 50 unfinished issues with `"none"` across batches; a failed batch resumed by the watchdog and by the cron keeps `"none"`; a second close with a different choice is refused and with the same choice is a no-op; omitted `carryTo` and the cron behave as today; completed and canceled issues never move; leases are still ignored.
- [ ] **AC18** Convex tests in the team's zone: closing an active sprint mid-way, on its last day and on its first day sets `endsOn` to `max(startsOn, today − 1)`; closing an upcoming sprint is refused; after `closedAt`, moving the next sprint's `startsOn` to the first free day succeeds; the trimmed `endsOn` reaches the replica as a revisioned sprint patch; a duplicate close emits no extra operation.
- [ ] **AC19** Close and start in Calendar are offered only to a team lead or admin, as today on the Sprints screen; others see the lanes read-only.
- [ ] **AC20** `bun run verify` passes; each layer's PR carries screenshots of the changed screens on web and desktop.
- [ ] **AC22** One ordered, exhaustive matrix maps every web route and desktop location kind to an area, with tests: index, `today`, `this-week` → Home; `team/$teamKey` (overview), `team/$teamKey/issues`, `team/$teamKey/sprints`, `settings/agents` → Issues; `docs`, `team/$teamKey/docs` → Docs; desktop `notes` → Notes; `calendar` → Calendar; `team/$teamKey/settings`, other `settings/*`, `preferences`, `workspace`, `teams` → Settings.
- [ ] **AC23** The per-team Sprints screen's close confirmation offers the same carry choice and refuses to close an upcoming sprint.
- [ ] **AC21** The last layer moves the surviving decisions into the "Lands in" docs (rewriting the workspace-and-teams navigation decision and the docs-bank explorer decision in place) and deletes this spec.

---

## Detail

### Code map (origin/main e0b44d3b)

- Web product app: `apps/fullstack-fn-and-convex`. Shell at `src/routes/_authenticated/w/$slug.tsx:94-146`
  (`AppShell` + `WorkspaceSidebar`, or `DocsSidebar` when `docsLocationOf()` matches; command menu at `:146`).
  Sidebar `src/components/workspace-sidebar.tsx` (`buildWorkspaceNav` `:155`, resolver `:181-244`,
  compose `:268`). Docs sidebar `src/components/docs/docs-sidebar.tsx`.
- Desktop: `apps/desktop-tauri/src/features/issues/desktop-shell.tsx` (chrome tab bar slot `:435-437`,
  inline sidebar `:441-476`, nav options `:382-390`, notes resolution `:411-412`, Notes screen `:606`).
  Tabs: `features/tabs/{desktop-tab-bar.tsx,tabs-reducer.ts,tabs-storage.ts,desktop-location.ts,shortcuts.ts}`.
  Docs explorer inside `features/docs/docs-screen.tsx:401` (shell passes `sidebar={null}` at `:442`).
  Notes `features/notes/notes-screen.tsx` (fixed 300 px list at `:62`).
- Shared (`packages/web-ui/src`): `components/rumik/app-shell.tsx`, `sidebar.tsx`, `sidebar-nav.tsx`,
  `workspace-nav.ts` (`buildWorkspaceNav` `:185-298`), `sidebar-resize-handle.tsx`,
  `lib/sidebar-width-preferences.ts:12-15`, `docs/docs-explorer-sidebar.tsx`, `issue-peek/*`,
  `new-issue-dialog`, `command-menu.tsx`, `command-registry.tsx`, `home-view.tsx`, `sprints-panel.tsx`.
- Shortcuts today: `command-registry.tsx:4,87`, desktop `features/tabs/shortcuts.ts:22-51`,
  `desktop-shell.tsx:86-107`, web `components/command-menu/workspace-commands.tsx:15-23`,
  onboarding `components/onboarding/flow-model.ts:225,243`; OS-global quick-note shortcuts stay in
  `src-tauri/src/shortcuts.rs` and are not part of the registry (they are OS-level, owned by notes).
- Sprints server: `packages/convex-api/convex/sprints.ts` (`closeSprint` `:52`), `model/sprints.ts`,
  `model/sprintRollover.ts`.

### Recorded decisions this rewrites

- workspace-and-teams: "Navigation is the workspace name plus the team rows of the sidebar" — its
  _Reopen when_ ("the sidebar is redesigned") is met. Rewritten by decision 1.
- docs-bank: "Docs replaces the global sidebar with a 256 px explorer". Rewritten by decision 3/AC4.
- web-ui-and-tokens: "Sidebar widths are a per-device preference (240 and 256)". Rewritten by decision 3
  (still per device, now one value).
- sprints: "The sidebar Sprints row is opt-in (`options.sprints`)". Superseded: Sprints lives under each
  team in the Issues panel on both apps.

### State of the art

- Slack's 2023 redesign moved to a rail (Home, DMs, Activity, Later, a Create button) with a panel per
  area; narrow windows fold rail items into "More"
  ([Slack help](https://slack.com/intl/en-au/help/articles/16764236868755-An-overview-of-Slacks-new-design),
  [Stanford IT](https://uit.stanford.edu/service/slack/redesign2023/sidebar)).
- VS Code's Activity Bar picks a container and one Primary Side Bar shows it; the side bar is
  resizable and shared across containers
  ([activity bar](https://code.visualstudio.com/api/ux-guidelines/activity-bar),
  [sidebars](https://code.visualstudio.com/api/ux-guidelines/sidebars.md)).
- Linear keeps one customizable sidebar with nested teams and `G`-chord navigation
  ([personalized sidebar](https://linear.app/changelog/2024-12-18-personalized-sidebar),
  [shortcuts help](https://linear.app/changelog/2021-03-25-keyboard-shortcuts-help)).
