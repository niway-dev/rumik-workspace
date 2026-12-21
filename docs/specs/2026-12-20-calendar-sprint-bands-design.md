# Sprint bands on the Month Calendar

- **Status:** GSD, one PR (2026-12-20). Tracker: [NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar).
- **Parents:** [views](../features/views.md) and [sprints](../features/sprints.md). Where this spec and a shipped feature doc differ, the feature doc is right.

## Summary (one minute)

The month calendar shows a team's sprints as subtle horizontal bands behind the top of each week's
day cells. Each band is clipped to the visible week: a sprint that starts before Monday fills the
week from column 0, and a sprint that ends after Sunday stops at the last column. The band carries a
state-coded tint, a thin accent bar and a compact label pill on its first visible column. Clicking a
pill opens that team's Sprints screen on the web and on the desktop. Everything reads from the
replica and the placement is pure domain logic, so it works offline and adds no server query or
schema change. The background span layer ignores pointer events (`pointer-events: none`), so the
calendar's pointer-event drag-and-drop keeps finding day drop targets unchanged.

- **Release strategy:** `safe` — additive and read-only on the client; no schema, server, migration
  or permission change. Both new `IssueCalendar` props are optional, so other callers keep their
  current rendering. Rollback is reverting the PR; no data is written.

| #   | Decision                                                                                                                                                                                                                         | Why                                                                                                                                                                                                                     | Reopen when                                                                               | Lands in                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 1   | Sprint placement is one pure domain function, `placeSprintBands(weekDays, sprints)`, exporting `CalendarSprint` and clipped segments (`sprint`, `startCol`, `spanCols`, `startsInWeek`, `endsInWeek`) from `@rumik/domain/views` | Source: AC1. One rule for clipping and column math keeps web and future readers identical. Rejected: placement math inside the component                                                                                | Another calendar layout needs different clipping, or overlapping sprints need lanes       | [views](../features/views.md)                                                        |
| 2   | A replica hook exposes the team's non-archived sprints as `CalendarSprint[]`, deriving state from the team's effective timezone through `useTeamSprints` and `@rumik/domain/sprints`                                             | Source: AC2. `sprints` is already a synced team table, so the calendar works offline with no server query and the same state as the Sprints screen. Rejected: a server query across teams                               | Month calendar spans multiple teams, or sprints stop syncing to the team replica          | [views](../features/views.md), [sprints](../features/sprints.md)                     |
| 3   | Clicking a sprint band opens that team's Sprints screen (`/w/$slug/team/$teamKey/sprints` on web, `{ kind: "sprints", teamId }` on desktop), not an inline sprint detail or a new URL parameter                                  | Your call. The Sprints screen is already the one place to inspect and manage a sprint, and the desktop sprints location only holds `teamId`. Rejected: adding a separate sprint detail route/query parameter in this PR | The Sprints screen accepts a selected sprint, or the calendar grows inline sprint details | [sprints](../features/sprints.md)                                                    |
| 4   | Each week's bands render in one top strip: state-coded tint, thin accent bar, and a compact label pill on the segment's first visible column. The background layer is `pointer-events: none`; only the pill is interactive       | Your call. This keeps the card drag/drop hit-testing (`document.elementsFromPoint`) and day drop targets untouched while making the label clickable. Rejected: a band layer that captures pointer events                | Bands need direct drag/resize, or the visual rail needs a different interaction model     | [views](../features/views.md)                                                        |
| 5   | Bands use v5 tokens so Obsidian dark and Paper light themes both adapt, and `@rumik/web-ui` stays presentational (plain props, importing only the pure placement/type from `@rumik/domain/views`)                                | Source: AC3. Rejected: hard-coded dark colors, or importing Convex/sync-react into web-ui                                                                                                                               | The design system adds dedicated sprint-band tokens, or placement must move out of web-ui | [views](../features/views.md), [web-ui-and-tokens](../features/web-ui-and-tokens.md) |
| 6   | Multiple sprints visible in the same week share the top strip row, placed by their grid columns; no vertical stacking algorithm is added                                                                                         | Your call. Sprints cannot overlap (server validation), so one row is unambiguous and compact. Rejected: stacking bands into multiple lanes now                                                                          | Overlapping or many simultaneous sprints become possible/needed                           | [views](../features/views.md)                                                        |

## Open questions

None blocking. Decisions 3, 4 and 6 are `Your call.` choices recorded so the owner can veto them on
the PR.

## Out of scope

- Creating, editing, closing or dragging sprints from the month calendar.
- Inline sprint detail, sprint-issue filtering by band, or a multi-team month calendar.
- Week or day timeline layouts, external calendar sync, or a server/schema change.

## Acceptance criteria

- **AC1 — Pure sprint-band placement in `@rumik/domain/views`:** In `packages/domain/src/views/calendar.ts` (exported from `@rumik/domain/views`), define `CalendarSprint` (`id`, `label`, `startsOn`, `endsOn`, `state`: `"upcoming" | "active" | "ended" | "closing" | "closed"`) and a pure function `placeSprintBands(weekDays: readonly CalendarDay[], sprints: readonly CalendarSprint[])` returning clipped horizontal band segments for that 7-day week (`sprint`, `startCol` 0..6, `spanCols` 1..7, `startsInWeek`, `endsInWeek`). Handle sprints starting before the week, ending after the week, single-day sprints, and sprints outside the week. Add thorough unit tests in `packages/domain/src/views/`.
- **AC2 — Replica hook wiring in `@rumik/sync-react`:** Expose the team's non-archived sprints as `CalendarSprint[]` (computing state in the team's effective timezone, reusing `@rumik/domain/sprints` & `useTeamSprints` / `issue-calendar.ts`) without extra server queries so it works offline on desktop and web. Add unit tests in `packages/sync-react`.
- **AC3 — Presentational sprint bands in `IssueCalendar` (`@rumik/web-ui`):** Update `packages/web-ui/src/components/rumik/issue-calendar/issue-calendar.tsx` to accept optional `sprints?: readonly CalendarSprint[]` and `onOpenSprint?: (sprintId: string) => void`. Render subtle, v5-styled sprint bands across the top/background of each week's cells (state-coded tint + thin accent bar + compact sprint label pill on the band's first visible column of each week; clickable to call `onOpenSprint` if provided). **CRITICAL:** the background span layer must use `pointer-events: none` so pointer-event drag-and-drop (`document.elementsFromPoint` finding day drop targets) is 100% preserved! Support both Obsidian dark and Paper light themes using `@rumik/tokens/v5.stylex`. Keep `@rumik/web-ui` purely presentational (plain props only, no Convex or sync-react imports). Add tests in `issue-calendar.test.tsx` covering band rendering, multi-week clipping, click callback, and drag-and-drop non-interference.
- **AC4 — Wired on both Web and Desktop:** Pass the team's sprints and `onOpenSprint` (navigating to that team's Sprints screen on web `/w/$slug/team/$teamKey/sprints` and desktop `{ kind: "sprints", teamId }`) in `apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx` and `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`. Add/update app tests.
- **AC5 — Docs, validation & one independent review:**
  - Update `docs/features/views.md`, `docs/features/sprints.md`, and `docs/architecture.md` to record that sprint bands on the month calendar shipped.
  - Rebuild packages (`bun run build --filter='./packages/*'`), run `bun run verify`, and ensure 100% green.
  - Run one independent final review pass per `~/.agents/skills/cs-review-loop/SKILL.md` and `~/.agents/rules/model-roster.md` (via `delegate_task` to the verifier: `codex` `gpt-6.1-sol` at medium/high effort, fallback `claudeAgent` `claude-opus-5-5` — never self-review on OpenCode; findings only, no patches). Apply valid findings, re-run `bun run verify`.
  - Open a non-draft PR on `niway-dev/rumik-workspace` targeting `main`, post the `### Review` comment, and report the PR URL, head SHA, verification output, reviewer/model that ran, and any `Your call.` assumptions or items not verified.

## Validation plan

1. Domain unit tests cover placement inside a week, clipping at both edges, single-day sprints,
   sprints outside the week, and deterministic order.
2. Sync-react tests cover mapping to `CalendarSprint[]`, dropping archived rows, and state in the
   team's effective timezone from the replica.
3. Web-ui tests cover band/pill rendering, multi-week clipping attributes and columns, click
   callback, `pointer-events: none` on the background layer, and drag/drop still reporting the drop
   day while bands are visible.
4. App tests cover the calendar layout on both apps receiving the team's bands and clicking a band
   navigating to that team's Sprints screen/tab.
5. `bun run build --filter='./packages/*'` then `bun run verify`; one independent verifier review,
   fixes applied, and `bun run verify` repeated on the final head.
