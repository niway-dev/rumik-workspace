# Navigation: Rail + Panel

- **Status:** approved by the owner in chat (2026-12-19). Tracker: [#226](https://github.com/niway-dev/rumik-workspace/issues/226).
- **Design source:** the canvas page "Navigation proposal · Rail + Panel" in the Rumik design space
  (<https://claude.ai/artifact/9J9M8BwfS9bUzXNwo4HxmT#page-90ce75d1fdba>), artboards Nav-Map, Nav-Home,
  Nav-New, Nav-Work, Nav-Docs, Nav-Notes and Nav-Calendar. Build to that design; this spec records
  where the build departs from it and why.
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

| #   | Decision                                                                                                                                                                                                                                                                  | Why                                                                                                                                                                                               | Reopen when                                                 | Lands in                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| 1   | The rail lists areas, not teams; Home, Issues, Docs, Notes (desktop), Calendar; New, Search, Settings and the account sit in the rail's foot                                                                                                                              | The owner named Issues, Docs, Notes and Settings as the main areas and kept Home and Calendar from the design; a team is a filter on work, not a place. Rejected: teams as top-level rows (today) | A team needs a home page of its own beyond its issues       | `docs/architecture.md` (Invariants)    |
| 2   | Inbox is not in this work; no rail item, no "Waiting on you" block on Home                                                                                                                                                                                                | Notifications are their own subsystem (what creates an event, read state, agent runs). Rejected: building the notification model inside the shell work                                            | The Inbox design is approved                                | `docs/features/workspace-and-teams.md` |
| 3   | One panel, resizable, one stored width for every area (default 272 px, 220–480), replacing the separate workspace (240) and docs (256) preferences                                                                                                                        | Keeps "one panel, one width" from the design without taking away resizing. Rejected: fixed 272 (loses a shipped preference); one width per area (two sources of layout)                           | Members ask for a different width per area                  | `docs/features/web-ui-and-tokens.md`   |
| 4   | On desktop the area follows the active tab's location; a rail click navigates the active tab, ⌘/Ctrl-click opens the area in a new tab                                                                                                                                    | No second source of truth beside tab state; Back and Forward keep working. Rejected: a global area independent of tabs (two states to reconcile)                                                  | Members want the rail to keep its area while switching tabs | `docs/features/desktop-tauri.md`       |
| 5   | Shortcuts live in one registry in `@rumik/web-ui` with per-platform defaults; desktop `⌘1`…`⌘5` areas, `⌘N` New menu, `⌘K` search; web `⌥1`…`⌥5` areas and `C` New menu (browser owns `⌘1`–`9` and `⌘N`)                                                                  | One place to read, display and change keys; single letters stay only where the owner kept them. Rejected: renaming letters one by one. A customization screen is out of scope                     | The owner settles final keys, or members ask to rebind      | `docs/features/web-ui-and-tokens.md`   |
| 6   | One New menu in the rail replaces the global create buttons (sidebar compose, Home, Docs header, Notes header); contextual creates stay (per-folder `+`, New sprint)                                                                                                      | One entry point to create anything, prefilled from where you are. Rejected: keeping a different button per section                                                                                | A section needs a create flow the menu cannot prefill       | `docs/features/workspace-and-teams.md` |
| 7   | The user-facing word is **Issue** (no "ticket", including Notes formalize) and **Sprint** stays (the design's "Cycle" labels render as "Sprint")                                                                                                                          | Code, docs and shipped screens use `issue` and `sprint` (sprints decision "the name is sprint"). Rejected: renaming to Cycle in this work                                                         | The owner prefers Cycle                                     | `docs/features/sprints.md`             |
| 8   | Calendar is its own rail area, replica-driven: one lane per team the member belongs to, sprints as bars on shared dates; the due-date month calendar stays a layout of issue lists                                                                                        | Sprints are a team-scope synced table, so the replica already holds every lane. Rejected: a server query across teams; merging with the due-date calendar                                         | Calendar needs events that are not sprints                  | `docs/features/sprints.md`             |
| 9   | Closing a sprint from Calendar asks where the unfinished issues go: the next open sprint or no sprint; `sprints:closeSprint` gains optional `carryTo: "next" \| "none"` (default `"next"`, today's behavior)                                                              | The design asks; the rollover already moves them, it only lacks the choice. Rejected: a separate "move to backlog" pass after closing                                                             | Teams want to split unfinished issues between targets       | `docs/features/sprints.md`             |
| 10  | A sprint closed before its last day gets `endsOn` set to the team's civil date of the close, so "Start next sprint now" can move the next sprint's `startsOn` to today without breaking the no-overlap rule                                                               | Closed sprints count for overlap (sprints decision); trimming keeps history true to what happened. Rejected: excluding closed sprints from the overlap check                                      | Teams want planned and actual dates kept apart              | `docs/features/sprints.md`             |
| 11  | Home's panel holds "my work" filters (Today, Assigned to me, Created by me) and the member's pins; Home's body shows my open issues in the current sprints, the private block (drafts, plus notes on desktop), the current sprint card and, on desktop, a quick-note card | Home answers "what is mine right now". "Subscribed" and "Waiting on you" wait for Inbox. Rejected: Home without a panel                                                                           | Inbox ships (add Waiting on you and Subscribed)             | `docs/features/views.md`               |
| 12  | The tab bar shows open items only; areas never auto-pin; existing pinned tabs keep working                                                                                                                                                                                | The design removes Home and Inbox from pinned tabs; today nothing is pinned by default already. Rejected: deleting pinning                                                                        | Members stop using pinned tabs                              | `docs/features/desktop-tauri.md`       |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                   | Criteria                           | Risk      | Depends on |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------- | ---------- |
| 1   | Shared rail + panel shell in `@rumik/web-ui` (rail, panel, area model, area panel builder replacing `buildWorkspaceNav`, single panel width preference) and the **web** app adopts it: Home, Issues (teams in panel), Docs (explorer in panel), Settings (sections in panel); old `WorkspaceSidebar`/`DocsSidebar` composition removed | AC1, AC2, AC3, AC4, AC5, AC20      | 🔴 High   | —          |
| 2   | The **desktop** app adopts the shell inside the window chrome: area follows the active tab, rail click navigates the tab, ⌘-click opens a new tab, Notes area (amber), docs explorer in panel, Settings area                                                                                                                           | AC6, AC7, AC8, AC9, AC20           | 🔴 High   | 1          |
| 3   | One shortcut registry (every existing shortcut moved in, per-platform defaults, menu and onboarding read from it) and the rail New menu on both apps with context prefill; global create buttons removed                                                                                                                               | AC10, AC11, AC12, AC13, AC20       | 🟡 Medium | 2          |
| 4   | Home rebuilt to the design on both apps: panel filters and pins, my issues in current sprints, private block, sprint card, desktop quick-note card                                                                                                                                                                                     | AC14, AC15, AC20                   | 🟡 Medium | 3          |
| 5   | Calendar area on both apps: team lanes with sprint bars, sprint detail, close dialog with carry choice, start next sprint now; `closeSprint` `carryTo` and early-close `endsOn` trim on the server. Last layer: absorb decisions into feature docs and `docs/architecture.md`, delete this spec                                        | AC16, AC17, AC18, AC19, AC20, AC21 | 🔴 High   | 4          |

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
- StyleX: new rail/panel components under `packages/web-ui/src/components` render unstyled in an app
  whose PostCSS `include` misses them.

## Acceptance criteria

- [ ] **AC1** `@rumik/web-ui` exports the rail + panel shell, an area model (`home`, `issues`, `docs`, `notes`, `calendar`, `settings`) and a panel builder; the panel content per area matches the design's Nav artboards, with "Cycle" rendered as "Sprint".
- [ ] **AC2** On web, every route under `/w/$slug` renders inside the rail shell with the right area active: index → Home, `team/*`, `today`, `this-week` → Issues, `docs` → Docs, `settings/*`, `preferences`, `workspace`, `teams` → Settings.
- [ ] **AC3** The Issues panel lists Workspace (All issues, Agents) and the member's teams, each expandable to Issues, Sprints and Views; teams are no longer top-level rows anywhere.
- [ ] **AC4** The Docs panel is the existing docs explorer (search, workspace and team folders, My drafts in amber), rendered in the shared panel; no second sidebar replaces the first.
- [ ] **AC5** One panel width preference (default 272, clamp 220–480) drives every area on web and desktop; stored old workspace/docs widths are ignored without errors.
- [ ] **AC6** On desktop, the rail and panel render below the tab bar; the active area always matches the active tab's location kind.
- [ ] **AC7** A rail click navigates the active tab to that area; ⌘-click (Ctrl-click off macOS) opens it in a new tab; Back/Forward restore the previous area.
- [ ] **AC8** Desktop tab state saved by the previous build (envelope v2, including pinned tabs) loads unchanged after the update; a test covers a v2 fixture.
- [ ] **AC9** The desktop Notes area renders the notes list in the panel with the amber private styling; the web rail has no Notes item.
- [ ] **AC10** Every shortcut that exists today (`C` variants, `/`, `J`/`K`, `B`/`L`, tab chords, `⌘K`) is defined in the one registry and still works; the command menu and the onboarding keyboard lesson read their labels from it.
- [ ] **AC11** The registry rejects (test) two entries bound to the same key on one platform, and no single-key shortcut fires while focus is in an input, textarea, contenteditable or open dialog.
- [ ] **AC12** The rail New button and its shortcut (desktop `⌘N`, web `C`) open the New menu with Issue, Doc, and on desktop Note and Record a meeting; web registers neither `⌘N` nor `⌘1`–`9`.
- [ ] **AC13** New → Issue opens the composer with team and current sprint prefilled from the current team context, or the member's first team (asking for a team when they have several and no context); the sidebar compose, Home, Docs header and Notes header create buttons are gone, contextual creates remain.
- [ ] **AC14** Home's panel shows Today, Assigned to me, Created by me with counts, and the member's pins; selecting a filter changes Home's list.
- [ ] **AC15** Home's body shows my open issues in current sprints (opening the peek in place), the private block (my drafts; plus my notes on desktop), the current sprint card with progress, and on desktop the quick-note card; no "Waiting on you" block.
- [ ] **AC16** The Calendar area shows one lane per team the member belongs to, sprint bars on shared dates with today marked, "Sprints are off for this team" for a team without sprints, and a team/sprint list in the panel.
- [ ] **AC17** "Close sprint…" from Calendar asks, with the count of unfinished issues, whether to move them to the next open sprint or to no sprint; the choice reaches `closeSprint` as `carryTo`; omitted `carryTo` and the hourly cron keep today's behavior (tests on the rollover).
- [ ] **AC18** Closing a sprint before its last day sets its `endsOn` to the team's civil date of the close; after that, "Start <next sprint> now" moves the next sprint's `startsOn` to today and succeeds (convex test).
- [ ] **AC19** Close and start in Calendar are offered only to a team lead or admin, as today on the Sprints screen; others see the lanes read-only.
- [ ] **AC20** `bun run verify` passes; each layer's PR carries screenshots of the changed screens on web and desktop.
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
