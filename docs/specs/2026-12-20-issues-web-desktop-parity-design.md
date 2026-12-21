# Issues screen parity between Web and Desktop (empty Board, column +, header/toolbar overflow)

- **Status:** GSD, one PR (2026-12-20). Tracker: [#254](https://github.com/niway-dev/rumik-workspace/issues/254).
- **Kind:** Bug (bounded).
- **Release strategy:** `safe` — client-only layout and rendering changes shared by Web and Desktop; no schema, server, permission or migration change. Rollback is reverting the PR.
- **Parents:** [issues](../features/issues.md) and [web-ui-and-tokens](../features/web-ui-and-tokens.md). Where this spec and a shipped feature doc differ, the feature doc is right.

## Summary (one minute)

The Web and Desktop Engineering / Issues screen disagree on an empty team in Board layout and lose controls at the
desktop default window size (1000×720, minimum 900×600, with the rail and panel leaving roughly 580–680 px of
content). Desktop hides the entire Board when a team has no issues and its columns have no `+` create-in-status
buttons. The shared header clips view tabs mid-word and hides the `+` new-view button, while the shared toolbar
wraps onto a second row with no filter chips and pushes `Search issues` past the right edge. The fix makes the
desktop board branch match Web, wires `onAdd`, lets view tabs scroll horizontally with `+` pinned beside the
scroller, and makes the toolbar fit on one row until real content requires wrapping without ever clipping search.
Web and Desktop share the layout components, so the layout fixes land once.

| #   | Decision                                                                                                                                                                                         | Why                                                                                                                                                                                                                                                                                                                                                                | Reopen when                                                                              | Lands in                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1   | Desktop renders `IssueBoard` in `board` layout regardless of `shownGroups.length`; only `list` shows `emptyText` (and only when no statuses exist for the board, matching Web's column list)     | Source: AC1. Web already branches on `effectiveLayout`; Desktop's earlier `shownGroups.length === 0` check hid the board. Rejected: keeping a separate desktop empty state                                                                                                                                                                                         | A board needs its own empty illustration instead of empty columns                        | [issues](../features/issues.md)                                                        |
| 2   | Desktop passes the same `onAdd` as its list to `IssueBoard`, gated by `canCreate` and opening the New issue dialog in the clicked status                                                         | Source: AC1/AC2. `IssueBoard` already draws a `+` in full columns and strips; Web's `Board` wrapper passes `onAdd`. Rejected: reimplementing a desktop-only add button                                                                                                                                                                                             | The board gets a different create flow than the list                                     | [issues](../features/issues.md)                                                        |
| 3   | View tabs scroll horizontally inside their own clipped track (hidden scrollbar, edge fade when overflowing) with the `+` button pinned outside the scroller, while the header actions stay fixed | Your call. At 580–680 px of content there is no width for six presets, saved views, `+` and the actions; scrolling keeps every label readable and `+` always reachable, and fixed actions never leave the row. Rejected: shrinking labels, truncating with ellipsis (still hides names), or putting `+` at the scroll end (unreachable without discovering scroll) | The product reduces the presets or moves views into a menu                               | [web-ui-and-tokens](../features/web-ui-and-tokens.md)                                  |
| 4   | Toolbar `toolbarStart` grows from its content (`flex: 1 1 auto`) instead of a 320 px basis; `toolbarEnd` may shrink and wrap its controls, and minimal widths keep the search field shrinkable   | Source: AC3. No-chips content is ~55 px (Filter) + ~450 px (end) and fits one row in the desktop width; active chips can still wrap the row. Rejected: fixed search width (clips) or `overflow: hidden` (hides controls)                                                                                                                                           | The toolbar gains so many persistent controls that one row cannot fit the minimum window | [web-ui-and-tokens](../features/web-ui-and-tokens.md)                                  |
| 5   | Keep the desktop's stored-list default and Web's board default; this fix only makes each layout render the same empty state and controls on both apps                                            | Your call. The brief's desired fixes and AC1 scope the empty Board and control parity, not the default layout preference; changing a persisted default would alter existing tabs. Rejected: switching desktop's default to board without an owner decision                                                                                                         | The owner asks for the same default layout on both apps                                  | [issues](../features/issues.md)                                                        |
| 6   | Record the surviving layout choices in the existing issues and web-ui-and-tokens feature docs; keep this spec with its tracker link                                                              | Repo convention for recent feature specs and the GSD workflow. Rejected: a new ADR file (none exist)                                                                                                                                                                                                                                                               | Feature docs need a different home for screen layout rules                               | [issues](../features/issues.md), [web-ui-and-tokens](../features/web-ui-and-tokens.md) |

## Root cause and repro (verified in code)

1. **Desktop empty Board:** `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx:1077` checks
   `shownGroups.length === 0` before `effectiveLayout === "board"` at line 1079, so an empty team in Board layout
   renders only `emptyText`. Web (`apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx:1182-1221`)
   checks `effectiveLayout === "list"` first and renders `<Board columns={boardColumns} ... />` in Board layout.
   The desktop's `boardData` already has one column per status with empty columns included
   (`team-issues-screen.tsx:893-910`), so the branch order is the whole bug.
2. **Desktop column `+`:** `team-issues-screen.tsx:1082-1102` passes `onAdd` to `SharedIssueList` (line 1121) but
   not to `<IssueBoard>`; `IssueBoard`/`BoardColumn` already draw a `+` per column when `onAdd` is supplied
   (`packages/web-ui/src/components/rumik/issue-board/board-column.tsx:150-170`, `issue-board.tsx:616`).
3. **Header tabs:** `packages/web-ui/src/components/rumik/issues-screen-layout.tsx:41` has
   `tabs: { display: "flex", flex: "1 1 auto", minWidth: 0, overflow: "hidden" }`, and `ViewTabs` tabs are
   `flexShrink: 0` with no scrolling container. At the desktop's 580–680 px content width the row is clipped at a
   word boundary (`Ready for agents` → `Read`) and later tabs plus `+` disappear.
4. **Toolbar:** `issues-screen-layout.tsx:60-75` sets `toolbarStart` to `flex: "1 1 320px"` and `toolbarEnd` to
   `flex: "0 0 auto"` with no `minWidth: 0` or wrapping. With Filter (~55 px), end controls (~450 px including the
   180 px search wrapper and gaps) and padding, the 320 px basis forces the end onto a second row in the desktop
   content width, and on narrower widths the end cannot shrink so `Search issues` overflows right.

Audit of related parity areas: Web's local `Board` is only a data adapter over the same `IssueBoard`
(`apps/fullstack-fn-and-convex/src/components/issues/board.tsx:73`), so column collapse and `+` markup are shared;
passing `onAdd` on desktop completes that alignment. Web keeps the list default vs desktop's stored list default
(decision 5); no other board-only difference was found.

## Smallest fix and invariants

- Desktop body ordering: calendar, then board, then list/empty; preserve loading, syncing, search, access-lost and
  existing empty copy.
- Desktop `<IssueBoard>` receives `onAdd={canCreate ? (statusId) => openNewIssue(statusId) : undefined}` and
  existing move/open/peek props unchanged.
- `IssuesScreenLayout.Header`: breadcrumb, divider and actions stay `flexShrink: 0`; only the tabs slot shrinks.
  `ViewTabs` exposes a horizontally scrollable track for the tab buttons and keeps `+` outside it; tab labels are
  never truncated with ellipsis and selected tabs scroll into view. No change to tab selection or count rendering.
- `IssuesScreenLayout.Toolbar`: start and end share one row when their content fits; active filter chips may still
  wrap the toolbar; `toolbarEnd` wraps/shrinks internally and search stays within the viewport. Filter popover,
  chips, toggles and search semantics are unchanged. Web and desktop search wrappers keep their 180 px target width
  as a flex-shrinkable basis.
- No data, server, permission or keyboard behavior changes.

## Acceptance criteria

- **AC1 — Empty Board and desktop column `+` parity:** On Desktop, an empty team in `board` layout renders
  `<IssueBoard>` with every status column and working `+` buttons; `list` still shows `"No issues in this team yet."`
  and filtered empty copy. Desktop column `+` opens the New issue dialog in that status and creates there. Web
  behavior is unchanged.
- **AC2 — Header tabs and actions:** In `IssuesScreenLayout.Header`, view tabs are in a horizontally scrollable
  track with no mid-word clipping; `+` remains pinned and reachable; `My drafts` and `New issue` stay visible at
  900–1200 px desktop widths.
- **AC3 — Toolbar single row and search visibility:** With no active filter chips, `Filter` and the right-hand
  controls (`ScopeChip`, `LayoutToggle`, `Display`, `Search`) sit on one row at desktop widths, and `Search issues`
  never clips off the right edge even when controls wrap at narrower widths.
- **AC4 — Tests, docs and verification:** Tests cover Desktop empty board vs empty list, Desktop `onAdd` per
  column, `ViewTabs` scroll/pinned-plus structure, and toolbar layout behavior; feature docs record surviving
  decisions; `bun run verify` passes on the final head.

## Validation plan

1. Add failing Desktop tests: empty team in Board layout shows the board region and column `+` buttons with no
   empty text; empty List still shows the message; clicking `Add issue to Done` opens the dialog with status Done
   and creates with `statusId: "s-done"`.
2. Add web-ui tests for `ViewTabs` (tab buttons live in the scroll track, `+` is outside it and remains clickable,
   selection still works) and `IssuesScreenLayout` (toolbar structure/roles and the layout contract).
3. Rebuild `@rumik/web-ui`, capture before/after browser renders at 1000×720 and 900×600 from the parity harness for
   header tabs, toolbar, and empty board with `+`; confirm no clipped search/tabs and one-row toolbar.
4. Run `bun run verify` (record exit code), one independent verifier review per `cs-review-loop`, fix findings, and
   repeat verification on the final head.

## Out of scope

- Changing the desktop default list layout or saved-view defaults.
- New issue-board behavior, drag/drop changes, status catalog edits, or view-tab keyboard navigation beyond
  existing buttons and focus/tab behavior.
- Mobile-specific responsive redesign below the desktop minimum window size.
- Server, Convex schema, sync, auth or pricing changes.
