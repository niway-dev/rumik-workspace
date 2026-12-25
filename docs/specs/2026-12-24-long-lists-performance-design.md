# Long lists and boards: what we measured and decided

- **Date:** 2026-12-24. Code audit items `C-M5-4` and `C-M5-12`.
- **Decision:** no list virtualization. Stop re-rendering every row on each edit, then leave lists alone until a reopen condition below is met.

## The question

Does Rumik need to render only the visible rows (virtualization) to stay fast with many issues?

## What we learned

Measured with fake issues on an Apple M5, in Playwright WebKit 26.0 (the closest stand-in for the macOS app) and Chromium 159.

| Finding                                   | Key figure (WebKit)                                                            | What it means                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Scrolling is already smooth               | At 5,000 issues, no frame over 20 ms in the list and one of 23 ms on the board | Virtualization would not fix a scrolling problem, because there is none   |
| Opening a list grows with its size        | List: 136 ms at 500 issues, 420 ms at 2,000, about 1 s at 5,000                | Fine for normal teams; noticeable from about 2,000 expanded issues        |
| Editing one issue renders every row again | About 90 ms at 5,000 issues, about 20 ms at 500                                | Wasted work that grows with the team, although small teams do not feel it |

The edit cost comes from `buildBoard`, which returns new objects for every issue. React then sees every memoized row as changed.

## What we decided

- **Keep unchanged issue objects between builds.** It removes the wasted renders without changing how lists behave.
- **No virtualization.** It would break `Cmd+F` for rows off screen, and complicate keyboard focus, screen readers and board drag.
- **No CSS `content-visibility: auto` for now.** It cuts the opening time at 5,000 issues by over 40% (list: 1,024 to 581 ms), but scrolling gets worse in WebKit. On the board, 45 frames took more than 20 ms, against 1 without it.
- **No drag optimization for now.** The worst drag frame at 5,000 cards was 53 ms. Measuring every card on each pointer move is a possible cause, not a proven one.

## Result: only changed rows render

Unchanged issues now keep their objects (`reuseUnchangedItems` in `packages/sync-react/src/stable-items.ts`), so an edit renders only the rows it changes. Median time from edit to paint in WebKit, before and after:

| Issues | List        | Board       | What it means                                                               |
| -----: | ----------- | ----------- | --------------------------------------------------------------------------- |
|    500 | 19 to 11 ms | 21 to 13 ms | Nobody will notice                                                          |
|  5,000 | 90 to 35 ms | 97 to 59 ms | Keeps very large teams away from the 100 ms where a delay starts to be felt |

Chromium also improves at 5,000 issues (list: 48 to 27 ms) but shows no clear gain in the list at 2,000. Opening a list takes about the same time as before.

## When to look again

- A real team passes 2,000 expanded issues in one view, or 1,000 inbox items or notes.
- Someone reports that opening, scrolling or dragging feels slow.

If opening is the problem, try `content-visibility` first and check scrolling in the packaged macOS app. Consider virtualization only for the list and the inbox, not the board.

## How to measure again

```bash
cd tools/parity-harness
bun run bench:lists
```

Compare two builds in the same session: times change with the machine and its load.

## Not verified

The benchmark mounts the shared components with generated data. The real app screens, the packaged desktop app and slower computers were not measured.
