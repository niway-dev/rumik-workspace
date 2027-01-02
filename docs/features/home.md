---
title: Home
description: The workspace Home on Web and Desktop, one screen for deciding what to do next, with its sections, fit rules, Take and the decisions behind them
lastVerified: 2027-01-01
paths:
  - packages/web-ui/src/components/rumik/home
  - packages/web-ui/src/components/rumik/issue-list-rows.tsx
  - packages/domain/src/views/home.ts
  - packages/sync-react/src/home.ts
  - packages/convex-api/convex/issues.ts
  - apps/fullstack-fn-and-convex/src/components/home
  - apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx
  - apps/desktop-tauri/src/features/home
  - apps/desktop-tauri/src/features/issues/desktop-shell.tsx
---

# Home

## What it does

Home (`/w/$slug` on the web, the `home` tab on the desktop) answers "what do I do next". An issue can be opened, taken and written without leaving it. It has no area panel. It has:

- **Header:** greeting and date, sync state with the rejected-changes drawer, **Setup done/total** while [Getting started](workspace-and-teams.md#getting-started) has items left, New doc and New issue (`C`).
- **Issues:** the tabs **Today**, **Assigned** and **Created**. Under them, **Unassigned** (with Take), **Updated in your teams**, and one sprint strip that opens the Calendar on that sprint or offers to plan one.
- **Inbox:** the [Inbox](inbox.md) items that need the member and changes in what they follow, unread first, and the agent leases.
- **Private and Pinned:** the quick note; the **Private** tab (staged changes first, then private drafts and notes, at most 5 notes) with a link to Notes; **Recent docs**; and the **Pinned** tab (the member's pins, with Unpin).
- **Start here** replaces the issue lists only when there are no issues and no list to show.

## How it works

Everything is read from the local replica (`useHome`); there is no Home query or index. `@rumik/domain/views/home` holds the section rules, so both apps agree:

- **Today:** open issues assigned to me that are in a running sprint, due today or earlier, or taken today in my time zone. Order: due date (none last), priority (none last), id.
- **Unassigned:** issues of my teams with no assignee and an unstarted status. Order: priority, then oldest.
- **Updated in your teams:** issues of my teams last changed by someone else or by an agent, newest first.
- **Sprint strip:** one running sprint, the one with the most of my Today issues, then the earliest end date. A sprint end date is a civil date: it is formatted in UTC so a local time zone never shifts the day.

## Take

**Take** calls `issues:takeIssue` online. The row moves to Today at once with a 5 second Undo, and **taken** counts from the server's time. If someone else got there first, the row goes back and says who has it. Undo writes nothing when the issue is no longer mine. An Undo pressed while the call is still in flight is sent once the server answers. Until the replica shows an assignee, a local entry stands in: the row is in Today, is pending in Unassigned, or stays there naming who has it. The call and its Undo outlive the render and the screen, so they read refs, never state.

## Opening and creating

A row opens the peek over Home; New issue opens the form over Home, and Home registers its own `new-issue` handler for `C` and the command menu. The open issue lives in the route search (`?peek=<issueId>`, updated with `replace`) on the web and in the tab's `home` location (`peekIssueId`) on the desktop, so opening a document from the peek and pressing Back returns to the issue with its peek open; a saved tab without the field still loads. With several teams the New menu picks the team first; with no team it opens and says why an issue cannot be created. Clicking Home in the rail while on Home returns to Today and closes the peek. An Inbox item is marked read and opened; one from a team that is not loaded opens the Inbox screen.

`?filter=assigned|created` (web) and `home.filter` (a desktop tab) open that tab, and so does the My active work pin. Changing tabs does not write it back. `?peek` is only the open issue, not the list tab.

On the web the Workspace overview page, linked from the panel elsewhere, is reached from the workspace switcher on Home.

## Fit rules

`fitHome` decides what fits from the width, the height and the root font size:

- **Only whole rows** are drawn, and the page never scrolls at 800×540 and larger.
- **Below 800 px wide or 460 px tall** the screen is one scrolling column of up to 5 rows per section; the peek takes the full width.
- **From 800 px** there are two columns, and **from 1240 px with data** three.
- **"N more"** expands the tab over the left column; "Show less" or `Esc` returns.
- A section with room for fewer than 2 of its rows is left out. Rows are 36 px when the screen is 676 px tall or more, otherwise 32 px.

## Decisions

- **Home is one shared screen with no area panel, on both apps.** What the panel held moved onto the screen (pins, private drafts, sync, Setup), so nothing was lost and the screen gets the width. _Rejected:_ keeping the panel beside the new sections (its filters duplicate the tabs); a screen per app (they drift). _Reopen when:_ Home needs navigation that does not fit on the screen.
- **Take counts when it reaches the server, never from the device clock, and it is online only.** Two people taking one issue must end with one owner and no rejected change later. _Rejected:_ queuing Take in the outbox (the loser finds out hours later). _Reopen when:_ members need to claim work offline.
- **`issues.updatedBy` and `issues.takenAt` are optional fields, with no backfill.** "Updated in your teams" and "taken today" cannot be read from the bounded history. _Rejected:_ deriving both from operations. _Reopen when:_ Home needs per-field attribution.
- **Start here shows only with no issues and no list; otherwise Getting started is a "Setup done/total" header button.** Once there is work, the work comes first. _Rejected:_ the card above the lists; the sidebar chip. _Reopen when:_ members hide it and need a way back.
- **The desktop minimum window stays 900×600 and must never get smaller, although Home already fits 800×540.** Issues, Docs and Settings have not adapted. _Rejected:_ lowering it for Home alone. _Reopen when:_ those screens fit 800×540.
- **Stacked below 800 px wide or 460 px tall.** Two columns under that cut titles and rows. _Rejected:_ shrinking text or scrolling each column. _Reopen when:_ phones become a target with their own design.
- **"N more" expands the tab over the left column instead of leaving Home.** The member keeps their place. _Rejected:_ a link to the Issues screen; scrolling inside the section. _Reopen when:_ a tab needs filters or grouping.
- **The expanded list draws only the rows near the screen.** "N more" on a long Assigned or Created tab built every row and re-rendered all of them each minute. It reuses the team list's window ([issues](issues.md#decisions), "The list draws only the rows near the screen") with the height Home draws, `fit.rowHeight` (32 or 36 px times the font scale), passed in rather than measured: `offsetHeight` rounds a scaled height and the error adds up per row. The row last focused or pressed stays drawn, and so do the first and last, so Tab and Shift+Tab still enter the list at its ends. A minute tick or a replica change now re-renders only the drawn rows (a whole-screen re-render took 4 to 5 ms in jsdom with 60 and with 2,000 issues, 2027-01-02), so the rows are not memoised. The collapsed list and the other sections draw a handful of rows and are not windowed. _Rejected:_ `memo` on the row alone (every row is still built, and its props are new on every render). _Cost:_ the browser's find in page and a screen reader see only the drawn rows. _Reopen when:_ a row of the expanded list can have another height, or `useHome` re-sorting every issue each minute shows in a profile.
- **One sprint strip, not a card per team.** Home says what to do next; the Calendar compares teams. _Rejected:_ a card per running sprint. _Reopen when:_ members work in several sprints at once and miss one.
- **The peek over Home lives in the route search (web) and the tab location (desktop), not in component state.** Closing it returns to the same Home without a history entry (`replace`), while opening a document from the peek pushes a history entry, so Back returns to Home with the issue's peek still open. Old saved tabs without `peekIssueId` load as the plain Home. _Rejected:_ keeping the peek in local state (Back would show Home with it closed), navigating to the team screen and back, and a nested route just for Home's peek. _Reopen when:_ Home peeks need to be shared as their own link or reload without the issue id.
- **The rail keeps an unread dot on Inbox and an amber count on Docs, and Inbox keeps `G B`.** They carry what Home no longer repeats. _Rejected:_ a count on Inbox; moving the chord. _Reopen when:_ members cannot tell urgent from unread.
- **"Don't forget to publish" is not a Home section; the unpublished strip shows on Home like elsewhere.** One reminder in one place ([docs-bank](docs-bank.md#unpublished-changes-reminder)). _Rejected:_ both. _Reopen when:_ drafts go unpublished because the strip is missed.

## Gotchas

- **A hidden Getting started list has no way back.** Hiding it removes the header button, and nothing on either app shows it again.
- **The screen skeletons until `useHome()` leaves `syncing`** (`ws`, `user:` and every `team:` scope have a cursor), never on "zero rows".
- **Unassigned and Updated keep 12 rows**; their counts are the real totals.
- **Out of scope:** pinning docs, doc comments or mentions in Inbox, and an Account menu redesign.
