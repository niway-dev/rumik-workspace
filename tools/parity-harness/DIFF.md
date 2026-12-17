# Parity diff: shared issue screen vs v5 design

Compared: `shots/board.png`, `shots/list.png`, `shots/filters.png` (harness, 1400x866) against
`docs/design/v5/screenshots/main.png`, `list.png`, `views.png` (design, 1680 wide as displayed).
Values are read by eye from the screenshots, not measured in pixels. Where a width depends on the
viewport, the note says so. Ordered by visual impact.

Run: `cd tools/parity-harness && bun run shoot` (starts Vite on a free port, writes the three PNGs).

## Layout and chrome

- **Sidebar is 208px, design is 240px.** `packages/web-ui/src/components/rumik/sidebar.tsx`, `styles.nav`:
  `maxWidth: "208px"`. The design (and the `AppShell` doc comment in `app-shell.tsx`, "240px, max 256px")
  sets the sidebar at 240px. Every column of the content shifts 32px left.
- **Sidebar nav content differs.** `packages/web-ui/src/components/rumik/workspace-nav.ts`, `buildWorkspaceNav`.
  Observed: top section is Today, This week, Workspace Docs, Agents (no count). Design: Inbox 2, My issues 5,
  Agents 1; then a PINNED section (My active work `DEV`, Urgent across teams `ALL`); the Dev team expands to
  Issues 22, Projects 3 (Core Sync 12, Kaipu 6, Desktop Shell 4), Views 8, Docs. Observed Dev children: Issues and Docs only.
- **Header row is 36px, design about 44px.** `issues-screen-layout.tsx`, `styles.header.minHeight: "36px"`.
  Design row-1 centre is y=22 and the rule under it is near y=44. Estimated from the screenshot centres.
- **Toolbar row is 34px, design about 38-40px.** `issues-screen-layout.tsx`, `styles.toolbar.minHeight: "34px"`.
  Design row-2 centre is y=63, its rule near y=83.
- **Peek column is 400px, design is 480px.** `issues-screen-layout.tsx`, `styles.peek` (`flex: "0 0 400px"`,
  `width: "400px"`). Design peek spans x=1200 to 1680. The 400px is fixed, so this is not a viewport effect.
  At 400px the peek title is clipped (see the title bullet below).
- **Filter trigger has a border when closed.** `issues-toolbar/filter-menu.tsx`, `styles.trigger` (border 1px
  `v5.line`, radius 6px). Design closed state: plain icon and "Filter" text, no border. The bordered look is the open state in `views.png`.

## Issue peek (RMK-11)

- **Dates row is always shown.** `issue-peek/issue-peek.tsx`, `IssuePeekProperties` renders `dates` (around line 380).
  Design has no Dates row: rows are Status, Priority, Project, Assignee, Labels, Estimate, Spec.
  Harness shows "Start None Due None". Either the component should hide the row when no dates are set,
  or the desktop caller should not pass `dates`.
- **Property values are borderless; design uses bordered chips.** `issue-peek/issue-peek.tsx`, `IssuePeekProperties`
  via `chip-picker.tsx` `variant="property"`. Design: "Urgent" (priority), "Core Sync" (project) and "sync" (label)
  sit in bordered, tinted pills. Harness shows plain text with the icon or dot only.
- **Property row pitch is about 30px, design about 32px.** Design Status y=230, Priority y=262, Project y=294,
  Labels y=366. Harness Status y=219, Priority y=249, Project y=339. Same component as above.
- **Label column is about 97px wide, design about 104px.** Design label x=1221, value x=1325. Harness label x=1021, value x=1118.
- **Peek title is indented and clipped.** `issue-peek/issue-peek.tsx`, `IssuePeekTitle`. The title input starts
  7px right of the key (harness x=1028, key x=1021). Design aligns both at x=1221. At 400px the title is cut
  to "...COLD sub" on one line; the design title fits on one line at 480px.
- **Peek header lacks the view-mode switch.** `issue-peek-header.tsx`. Design has a two-icon segmented control
  (split / full) between "Full page" and the "10 / 16" stepper. Harness has no equivalent.
- **Sub-issue heading copy and rows differ.** `issue-sub-issues.tsx`. Design heading "SUB-ISSUES · 2 OF 4", harness
  "SUB-ISSUES · 2/4". Design rows show no key; harness rows show a key (the harness keys are invented, so
  decide whether rows should show a key at all before changing this).
- **Lease row lacks "renews on heartbeat" and the Release button.** Design Assignee row: lease chip, then
  "renews on heartbeat", then "Release". Harness passes only `<LeaseChip>`; the Release button is app-provided,
  so this is partly a harness omission (see the caveats).

## Board

- **Column count includes the draft create.** `issue-board/issue-board.tsx`, around line 598:
  `count={items.length}`. Design Backlog shows "5 +1 draft"; harness shows "6 +1 draft". Count should exclude draft creates.
- **No collapsed rail for non-empty columns.** `issue-board/board-column.tsx`: only `count === 0` collapses
  (a 40px strip). Design collapses In Review (3) into a rail in team views by default, and shows Todo (7) and
  Done (24) as rails. Harness shows In Review as a full column. The fixture has no Todo or Done items, so
  those two rails show 0 in the harness; the design's 7 and 24 are mock placeholders.
- **Spec Review glyph colour.** `status-glyph.tsx`: category colours. Design Spec Review is a green half-ring;
  harness maps Spec Review to the `review` category, which renders purple like In Review. Either the status
  needs its own colour or the category map needs another value (`STATUS_CATEGORY` in `tools/parity-harness/src/fixtures.ts`).

## Toolbar and filters

- **Filter fields and status options have no icons.** `issues-toolbar/types.ts` (`FilterMenuGroup` has no icon)
  and `issues-toolbar/filter-menu.tsx`. Design: each field has a glyph (status half-ring, person, bars, cube, tag,
  terminal, lock, clock), and status options show their status glyph.
- **Popover has a "Clear filters" footer the design does not show.** `issues-toolbar/filter-menu.tsx`.
  Design popover ends at the last option row.
- **Active filter chips have no property icon.** `issues-toolbar/active-filter-chips.tsx`. Design chip starts
  with a person icon for Assignee and a half-ring for Status before the property name.
- **Popover width.** Design popover spans x=252 to 682 (430px); harness spans x=221 to 669 (448px); the top is
  at y=84 in design and y=72 in harness. Measured from the screenshots, so treat as approximate.

## Draft bar and header

- **Draft bar shows a "Draft mode" switch.** `draft-bar.tsx` (around line 158). Design's bar has no switch;
  "My drafts" appears only in the header row.
- **Draft bar lacks "Review diff" and the publish count.** `draft-bar.tsx`. Design: "Review diff", "Discard",
  "Publish 3" in a two-row card (draft name and summary on top). Harness: "Discard", "Publish" in one row.
  The harness summary text is "+1 new · 2 edited", so the draft name "Auth & sync refactor" is missing too
  (fixture choice, see caveats).
- **"New issue" has no shortcut badge.** `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`, around
  line 911. Design shows a "C" kbd hint inside the button. Not a web-ui component.

## List layout

- **No shared list component.** web-ui has `IssueRow` but no `IssueList`. The design's list groups are bordered
  panels with a header bar, a count, a "+" and a collapse chevron for Todo and Done. `list.png` in the harness
  uses plain headings, so group-container differences cannot be judged from the harness. The group styles live
  in `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`, so this needs a look there.

## Caveats (harness, not product diffs)

- Design screenshots are 1680 wide and the harness is 1400, as the brief asks. Widths that depend on the
  viewport (board column width, how far the board runs under the peek) are not comparable 1:1.
- The sidebar switcher has no RumikMark logo (design shows it), because `RumikSidebarSwitcher` is given a name only.
- ViewActions ("Private" visibility chip and the "..." menu, both in the design's toolbar right side) is not composed.
- The peek's assignee row shows "Unassigned" because the fixture passes an empty value; design shows only the lease chip for RMK-11.
- Sub-issue keys (RMK-40 to RMK-43) and the spec candidate are invented. The mock shows neither.
- Todo and Done have no fixture items; the mock's counts (7, 24) are placeholders.
- The DraftBar summary has no draft name.
- No pixel tool was used; all measurements above are read from the PNGs.
