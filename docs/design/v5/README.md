# Rumik design v5 (baseline)

## 1. One-minute block

This is the approved design baseline for the Rumik app: a local-first, keyboard-first workspace for docs, specs and issues, for teams of humans and AI agents. It is extracted from a Claude Design canvas whose files are frozen in `canvas/project/`.

- **Status:** approved by the owner on 2026-12-09 as the design baseline; no screen is implemented in the app yet.
- **Live canvas:** `https://claude.ai/artifact/BoQ2J7dQmtBLGfhDhMZWtw` (private to the owner, Version 18).
- **If the link is lost:** publish the files in `canvas/project/` to a new Claude Design canvas at the same `project/...` paths.
- **Nature of the files:** mockups. Each `.dc.html` has a `<style>` block (tokens and classes), a template with `{{holes}}`, `<sc-if>`, `<sc-for>`, and a `class Component extends DCLogic` whose `renderVals()` holds sample data and mock behavior. None of it is app code. The target app is TanStack Start + StyleX with a Tauri v2 desktop shell.
- **How to read it:** everything below is taken from those files. "Inferred" marks the few places where it is not literal.

| File                 | Canvas title                            | Size (w x h) | Shows                                                                             |
| -------------------- | --------------------------------------- | ------------ | --------------------------------------------------------------------------------- |
| `Main.dc.html`       | Dev team · issues board + peek drawer   | 1680 x 1040  | Board of the Dev team with the peek drawer open on RMK-11                         |
| `List.dc.html`       | Dev team · same view as a list          | 1680 x 1040  | Same view in list layout, no panel                                                |
| `Views.dc.html`      | My saved view · filters + view settings | 1680 x 1040  | Private view "My active work" with the filter popover and the View settings panel |
| `ViewsIndex.dc.html` | Dev team · all views                    | 1680 x 1040  | Index of every view (Team, My, Shared with me)                                    |
| `Editor.dc.html`     | Full page · issue and spec editor       | 1440 x 2360  | Full-page editor of the spec `RMK-11-tiered-sync.md` with a details rail          |
| `Components.dc.html` | Design system specimen                  | 1440 x 2680  | Tokens, type, cards, status, priority, sync and lease states, command palette     |

`canvas.json` (title "Rumik Workspace v5", heading note "Rumik v5 — Teams, views, list and agent leases") places Main, List, Views, ViewsIndex in one column at x=0 (y = 0, 1120, 2240, 3360), Editor at x=1760 and Components at x=3280. Every board is `is_interactive: true`, `expand: fill`.

`List`, `Views` and `ViewsIndex` are byte copies of `Main` that differ only in the `<title>` and the initial `this.state = {...}` line (checked with `diff`).

## 2. Integrity

| File                 | sha256                                                             |
| -------------------- | ------------------------------------------------------------------ |
| `canvas.json`        | `936482f557dcfc686d29123728357caf122e0e84e0894749a00ed213c432d16b` |
| `Main.dc.html`       | `969279a5a00e0982c88980b13c94cc611d8e48b8b9930840724a7a6d69306277` |
| `List.dc.html`       | `d342a9629809c4f6c6f23a5b926ead5b9118f9f9c99e97accd2193c4fc114f75` |
| `Views.dc.html`      | `156d99291b98d39e7090e2998b5b4a149e966bc8d7766ef2bd001bc7962737a8` |
| `ViewsIndex.dc.html` | `bf73ab3fe1de7a7a06978bc8e3f3eb9754e3a3cab0d60c76a62ca172066f2bb6` |
| `Editor.dc.html`     | `8e59bab3e5ccafcd3928e9584c9c255816a8502eb22691f257517b85eeac760d` |
| `Components.dc.html` | `e4b7baf5ae944a7fd69d49efe56da7cd7afb7858410003f6925e1966a22c6998` |

These files are frozen. A design change is a new folder (`v6/`), not an edit. The formatter skips this folder (`.oxfmtrc.json`), so the hashes stay valid.

### Screenshots

Static renders of each board in its default state and theme (Deep Obsidian), so the design can be read without Claude Design:

| Board      | Capture                                                      |
| ---------- | ------------------------------------------------------------ |
| Main       | [`screenshots/main.png`](screenshots/main.png)               |
| List       | [`screenshots/list.png`](screenshots/list.png)               |
| Views      | [`screenshots/views.png`](screenshots/views.png)             |
| ViewsIndex | [`screenshots/views-index.png`](screenshots/views-index.png) |
| Editor     | [`screenshots/editor.png`](screenshots/editor.png)           |
| Components | [`screenshots/components.png`](screenshots/components.png)   |

![Dev team issues board with the peek drawer](screenshots/main.png)

How they were made (2026-12-09): the six boards were served from a temporary folder on `127.0.0.1` together with the canvas runtime (`artifact-type/dc-runtime.js` of the canvas, saved as `support.js`; it is not vendored here), and headless Chromium took one screenshot per board at the size in `canvas.json` (`--headless --hide-scrollbars --force-device-scale-factor=1 --window-size=W,H --virtual-time-budget=10000 --screenshot=<file>`). Fonts (Inter, JetBrains Mono) loaded from Google Fonts.

What the captures show that the app should not copy as is:

- The draft bar wraps onto two lines when a side panel is open at 1680 px (Main, Views).
- In Views the open filter popover covers the first two board columns; that is the captured state, not a layout rule.
- In Components the `Technical Paper` (light) card shows light swatches on a dark card, so the light theme is only partly shown. No board was captured in `Paper` or `Pitch`.
- In Editor the slash menu's `Callout` row wraps its description to two lines.

## 3. Design tokens

Tokens are CSS custom properties. A theme class (`.t-obsidian`, `.t-pitch`, `.t-paper`) and an accent class (`.a-slate`, `.a-copper`, `.a-jade`, `.a-mono`) go on the root `.rk` element. The theme prop enum is `obsidian | pitch | paper`, default `obsidian` (Deep Obsidian). The accent prop enum is `slate | copper | jade | mono`, default `slate`. Components.dc.html fixes the page on `t-obsidian` and renders all three themes side by side.

### Theme tokens

| Token                           | Obsidian (default)                    | Pitch                                 | Paper                            |
| ------------------------------- | ------------------------------------- | ------------------------------------- | -------------------------------- |
| `--side` (sidebar)              | `#050505`                             | `#000000`                             | `#F2F1ED`                        |
| `--bg` (canvas)                 | `#0A0A09`                             | `#000000`                             | `#F7F6F3`                        |
| `--col` (board column, toolbar) | `#0E0E0D`                             | `#070707`                             | `#EFECE6`                        |
| `--surf` (card, popover)        | `#131312`                             | `#0E0E0E`                             | `#FFFFFF`                        |
| `--hov` (hover, selected row)   | `#1C1C1B`                             | `#1B1B1B`                             | `#ECEAE4`                        |
| `--chip`                        | `#191918`                             | `#161616`                             | `#F6F5F1`                        |
| `--line` (hairline)             | `rgba(255,255,250,.08)`               | `rgba(255,255,255,.09)`               | `rgba(24,24,22,.10)`             |
| `--line2` (stronger line)       | `rgba(255,255,250,.16)`               | `rgba(255,255,255,.18)`               | `rgba(24,24,22,.20)`             |
| `--ink`                         | `#E6E6E3`                             | `#E6E6E3`                             | `#181816`                        |
| `--ink2`                        | `#A1A19A`                             | `#A1A19A`                             | `#5C5C55`                        |
| `--ink3`                        | `#85857D`                             | `#85857D`                             | `#6A6A63`                        |
| `--cta` (main button)           | `#E6E6E3`                             | `#E6E6E3`                             | `#181816`                        |
| `--cta-ink`                     | `#0A0A09`                             | `#000000`                             | `#F7F6F3`                        |
| `--live`                        | `#3FB984`                             | `#3FB984`                             | `#1D734E`                        |
| `--pub` (Publish button)        | `#3FB984`                             | `#3FB984`                             | `#1D734E`                        |
| `--pub-ink`                     | `#06140D`                             | `#06140D`                             | `#FFFFFF`                        |
| `--dline` (draft line)          | `rgba(217,160,74,.55)`                | `rgba(217,160,74,.55)`                | `rgba(165,105,20,.55)`           |
| `--dbadge` (draft badge fill)   | `rgba(217,160,74,.14)`                | `rgba(217,160,74,.14)`                | `rgba(217,160,74,.16)`           |
| `--dink` (draft text)           | `#E0AE5B`                             | `#E0AE5B`                             | `#8A570C`                        |
| `--dwash` (Editor only)         | `rgba(217,160,74,.045)`               | `rgba(217,160,74,.05)`                | `rgba(217,160,74,.08)`           |
| `--agent`                       | `#56B6C2`                             | `#56B6C2`                             | `#17717D`                        |
| `--agent-bg`                    | `rgba(86,182,194,.12)`                | `rgba(86,182,194,.12)`                | `rgba(23,113,125,.10)`           |
| `--urgent`                      | `#E57343`                             | `#E57343`                             | `#C84B1F`                        |
| `--urgent-ink`                  | `#1B0D06`                             | `#1B0D06`                             | `#FFFFFF`                        |
| `--danger`                      | `#E07A7A`                             | `#E07A7A`                             | `#B93A3A`                        |
| `--sheen` (card top highlight)  | `inset 0 1px 0 rgba(255,255,255,.04)` | `inset 0 1px 0 rgba(255,255,255,.05)` | `0 0 transparent`                |
| `--shadow` (popovers, modal)    | `0 18px 48px rgba(0,0,0,.7)`          | `0 18px 48px rgba(0,0,0,.8)`          | `0 18px 48px rgba(24,24,22,.16)` |

`Editor.dc.html` does not define `--col`, `--cta`, `--cta-ink`. `--dwash` exists only in Editor.

Theme display names: `Deep Obsidian`, `Pitch`, `Paper` in Main and Editor; Components shows `Deep Obsidian` (note "default"), `Pitch` (note "OLED black"), `Technical Paper` (note "light"). Components also states: "the canvas is never lighter than #0A0A09 in a dark theme".

### Accent tokens (`--acc`, `--acc-soft`)

| Accent (display name)  | Dark themes (obsidian, pitch)      | Paper                            |
| ---------------------- | ---------------------------------- | -------------------------------- |
| `slate` (Andean Slate) | `#6C8EEF`, `rgba(108,142,239,.14)` | `#3B5FC0`, `rgba(59,95,192,.10)` |
| `copper` (Copper)      | `#D4825A`, `rgba(212,130,90,.14)`  | `#A2512A`, `rgba(162,81,42,.10)` |
| `jade` (Jade)          | `#3FB984`, `rgba(63,185,132,.14)`  | `#1D734E`, `rgba(29,115,78,.10)` |
| `mono` (Ink Mono)      | `#E6E6E3`, `rgba(230,230,227,.10)` | `#181816`, `rgba(24,24,22,.07)`  |

The accent swatch buttons in Appearance use `slate #6C8EEF`, `copper #D4825A`, `jade #3FB984`, `mono #B9B9B4`. The `mono` swatch (`#B9B9B4`) is not the `--acc` value (`#E6E6E3`).

### Fixed (non-token) colors

| Use                                                | Value                                                                 |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| Status glyph Spec Review / In Progress / In Review | `#4CC38A` / `#7C9BEA` / `#968AC9`                                     |
| Project Core Sync / Kaipu / Desktop Shell          | `#6E93C4` / `#C9A45C` / `#6FA888`                                     |
| Label sync / auth / ux / video / editor / spec     | `#9A8BC4` / `#C98268` / `#6FA888` / `#C9A45C` / `#6E93C4` / `#5EA8B0` |
| Label `architecture` (Editor rail only)            | `#5EA8B0`                                                             |
| Backlog, Todo, Done glyph                          | `var(--ink3)`, `var(--ink2)`, `var(--live)`                           |
| Peek modal backdrop                                | `rgba(0,0,0,.55)`                                                     |

### Radii, spacing, type

There are no radius or spacing custom properties; values are literal. Components says "Everything sits on a 4px grid".

| Radius      | Used by                                                                   |
| ----------- | ------------------------------------------------------------------------- |
| 4px         | `.tok`, `.later`, checkboxes, code spans                                  |
| 5px         | `.chip`, `.mark`                                                          |
| 6px         | `.row`, `.ghost`, buttons, inputs (Main)                                  |
| 8px         | board card, layout/rail tab groups, inputs (Editor), callout, code figure |
| 10px        | board column, list group, `.pop`, draft bar                               |
| 12px        | peek as center modal, command palette                                     |
| 999px / 50% | `.badge` / avatars and color dots                                         |

Fonts (Google Fonts link): Inter 400, 500, 600 for interface and prose; JetBrains Mono 400, 500 for ids, counts, code (`.mono`, tabular numbers). Root `.rk`: Inter 13px, line-height 1.4.

| Role (Components "Type") | Size / line-height / weight | Extra                                |
| ------------------------ | --------------------------- | ------------------------------------ |
| H1                       | 34 / 1.15 / 600             | letter-spacing -.025em               |
| H2                       | 21 / 1.3 / 600              | -.015em                              |
| Doc                      | 15 / 1.65 / 400             |                                      |
| Card title               | 13.5 / 1.4 / 500            |                                      |
| UI                       | 13 / 1.4 / 400              | color `--ink2`                       |
| Mono                     | 11 to 12                    | JetBrains Mono                       |
| Caption (`.cap`)         | 10.5 mono, uppercase        | letter-spacing .08em, color `--ink3` |

Other sizes in use: peek title 18/1.3/600 (-.015em); peek description 14/1.6; chips 12; `.tok` 11.5; `.badge` 10.5/600; avatar initials 9.5 mono (9 in menus); team mark 8.5 mono; code 12.5/1.7; `.later` 9.5 mono uppercase.

## 4. Information architecture

### Sidebar (`nav`, width flex 1 1 240px, max 256px, padding 10px 8px, `--side` background)

Top to bottom:

1. Workspace switcher button `Rumik Core` (mark glyph in `--acc`, chevron).
2. Search button `Search or jump to…` with `⌘K`.
3. Unlabeled section: `Inbox` (2), `My issues` (5), `Agents` (1).
4. `Pinned`: the user's own shortcut list of views from any team. Each item shows the view name, an eye icon, and a right-hand scope label (`DEV` for Dev team views, `ALL` for cross-team). Default pinned: `My active work` (DEV) and `Urgent across teams` (ALL).
5. `Teams`:
   - `Dev` (mark `DV`, open, chevron down). Under it, level 1 (padding 26px, hairline guide at x=16): `Issues` (22), `Projects` (3), `Views` (8), `Docs` (no count, opens the editor).
   - Under `Projects`, level 2 (padding 42px, guides at x=16 and x=32): `Core Sync` (12), `Kaipu` (6), `Desktop Shell` (4), each with a cube icon in the project color.
   - Collapsed teams (chevron right): `Design` (`DS`), `Marketing` (`MR`), `Dev Onboarding` (`DO`), `Dev Finance` (`DF`).
6. `Private drafts`: `Auth & sync refactor` with count 3, pencil icon in `--dink`.
7. Footer (border-top): green 6px dot, mono `Synced · r5 · 0 ms`, and the `Appearance` icon button (28px) that opens the Appearance popover (Theme chips, Workspace accent swatches with the accent name).

In Editor the Dev subtree is: `Issues` 22, `Projects` 3, `Views` 8, `Docs` (level 1, file icon), then level 2 folders `Architecture`, `Specs` (6), `Playbooks`; under `Specs` the files `RMK-11-tiered-sync.md` (selected), `RMK-14-yjs-scope.md`, `RMK-16-draft-overlay.md` at padding 64px with three guides (x=16, 32, 48), mono 11px. Editor's `Pinned` repeats the two defaults.

The selected sidebar row has `--hov` background, `--ink` text, weight 500 and an `--acc` icon. Team mark: `--acc-soft` background and `--acc` text when open, `--hov` and `--ink2` when closed.

### Header (Main family)

- Row 1 (min-height 44): `DV` mark, `Dev`, `/`, page name (`Issues` or `Views`). On the board page: a divider, the `Views` tablist, and a `+` button ("New view from the current filters"). Right side: `My drafts` switch (board page), `New view` button (views index page), and the `New issue` button with `C` hint.
- Row 2, toolbar "This view" (min-height 38, `--col` background; board page only): `Filter` button, the active filter chips, then right-aligned: `Reset`, `Save` or `Save as my view` (only when the filters changed), a vertical divider, the visibility chip, the `Board`/`List` layout toggle, `Display`, and the `···` View settings button.
- View tabs, in order: `All issues`, `Active`, `Needs attention` (count), `Ready for agents` (count), `My active work` (count, lock icon because it is private). A saved-as view appends `Untitled view`.

Editor header: `DV` mark, `Dev` (link to board), `/ Docs / Specs /`, mono file name; the Private draft group (badge, `1 edit`, `Review diff`, `Discard`, `Publish`); a `1 / 4` stepper with up and down arrows; `Peek` link back to the board; and a `Toggle details rail` button.

### Page-level state (the initial `this.state`)

| Key                                                               | Values                                                                                     | Meaning                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `page`                                                            | `'board'`, `'views'`                                                                       | Issues page or views index                                    |
| `panel`                                                           | `'peek'`, `'changes'`, `'view'`, `null`                                                    | Right-hand panel: issue peek, changeset drawer, view settings |
| `layout`                                                          | `'side'`, `'modal'`                                                                        | Peek opens as side drawer or center modal                     |
| `lay`                                                             | `'board'`, `'list'`                                                                        | Board or list                                                 |
| `tab`                                                             | `all`, `active`, `attention`, `agents`, `mine`, `custom`                                   | Selected view                                                 |
| `fmenu`                                                           | `null`, `status`, `assignee`, `priority`, `project`, `labels`, `agent`, `draft`, `updated` | Open filter popover and its property                          |
| `menu`                                                            | `'peek'`, card id, `'who:<id>'`, `'lease:<id>'`, `null`                                    | The one open popover                                          |
| `group`, `order`, `show`                                          | `status/project/assignee`, `manual/priority`, flags prio/proj/label/sub                    | Display options                                               |
| `overlay`                                                         | boolean                                                                                    | `My drafts` switch                                            |
| `openReview`                                                      | boolean                                                                                    | `In Review` rail expanded                                     |
| `released`, `prio`, `who`, `pins`, `saved`, `custom`, `vis`, `ov` | maps                                                                                       | Mock edits                                                    |

Initial states by board:

| Board      | Differences from the defaults (`page: 'board'`, `panel: 'peek'`, `tab: 'all'`, `fmenu: null`, `lay: 'board'`, `sel: 'RMK-11'`, `layout: 'side'`) |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Main       | none (peek open on RMK-11)                                                                                                                       |
| List       | `panel: null`, `lay: 'list'`                                                                                                                     |
| Views      | `panel: 'view'`, `tab: 'mine'`, `fmenu: 'status'`                                                                                                |
| ViewsIndex | `page: 'views'`, `panel: null`                                                                                                                   |

Editor state: `theme`, `accent`, `look: false`, `rail: true`, `rtab: 'details'`, `diff: true`, `block: 0`, `prio: 1`, `menu: null`. Components state: `accent` only.

## 5. Screens

### 5.1 Main: board + peek drawer

Regions: sidebar, header (2 rows), board area, right panel.

- **Board:** columns scroll horizontally (padding 14px 16px 92px, gap 12). Default status columns, in order: `Backlog`, `Todo`, `Spec Review`, `In Progress`, `In Review`, `Done`.
  - Full column: flex 1 1 244px, min 244, max 320, padding 6, radius 10, `--col` background. Header (30px): status glyph, name, mono count, amber `+N draft` when the column has new drafts, `+` add button (aria "Add issue to <name>").
  - Rail: 40px wide, glyph, count, vertical name. `Todo` and `Done` are always rails (counts are synthetic: 7 and 24, scaled by active filters). `In Review` is a rail while the view is a team view and `openReview` is false; clicking expands it. Rails created by hidden statuses collapse into one `Hidden` rail ("Show N hidden columns") that clears the status filter.
- **Floating draft bar** (bottom center, dashed border, radius 10): badge `Private draft`, `Auth & sync refactor`, `+1 new · 2 edited`, `Review diff`, `Discard`, `Publish 3`. Visible when the `My drafts` switch is on.
- **Peek drawer** (see section 6) opens on a card click. The `Open as` group switches Side peek (flex 0 1 480px, left border) and Center modal (720px, top 40px, radius 12, backdrop).
- **Changeset drawer** (`panel: 'changes'`, from `Review diff`): 480px, dashed left border. Content: badge `Private draft`, `base r3 → head r5`, title `Auth & sync refactor`; `+ new issue` (`Rotate device keys on workspace rejoin`, chips `Urgent`, `Core Sync`, `auth`); `~ edited · RMK-19` (`Unsubscribe grace window`, `grace: 15 s → 30 s`); a conflict box with the text "Live moved. Mika K. changed the estimate from 1 pt to 2 pt after you started this draft." and `Keep mine` / `Take live`; `~ edited · doc` (`RMK-11-tiered-sync.md`, "1 block changed in “Subscription lifecycle”"); footer `Discard`, `Publish 3 changes`.
- **View settings panel** (`panel: 'view'`, from `···` or the visibility chip): 400px. Name field; `Visible to` radio list (`Private` / Only you, `Dev team` / Everyone in Dev, `Workspace` / Every team, last one disabled with a `Later` tag); `Copy link` with `Later`; switches `Pin to my sidebar` and `Open Dev issues with this view`; footer `Delete view`, `Duplicate`, `Save`.
- **Filter popover** (432px, two columns): left list with counts of active values: `Status`, `Assignee`, `Priority`, `Project`, `Labels`, `Agent`, `Draft state`, `Updated`; right list of checkbox values. Wired values: all six statuses, `Me`, the five priorities (order Urgent, High, Medium, Low, No priority), `Ready for agents`.
- **Display popover** (300px): `Grouping` (`Status`, `Project`, `Assignee`), `Ordering` (`Manual`, `Priority`), `Properties` (`Priority`, `Project`, `Labels`, `Sub-issues`).
- **Dirty-filter behavior:** editing filters shows `Reset`. On a private view `Save` rewrites the view. On a team view `Save as my view` forks a private `Untitled view` and pins it. The `+` after the tabs does the same fork.
- **Grouping:** by project gives a column per project (`Core Sync`, `Kaipu`, `Desktop Shell`); by assignee gives `Cris S.`, `Mika K.`, `Ana L.` plus a `Claude` column (cards with a lease).

### 5.2 List

Same state as Main with `lay: 'list'` and no panel. Each status is a bordered group (radius 10, `--col`) with a 36px header (glyph, name, count, `+N draft`, `+` button or an expand chevron for rail statuses), then `.lrow` rows. Row order: priority chip, mono id (50px), status glyph, title (flex), Draft/Edited badge, sub-issue chip, label chip, project chip, lease chip, avatar. Selected row: `--acc-soft` background. Popovers open under the row (top 34px).

### 5.3 Views (saved view, filters, settings)

`tab: 'mine'` (`My active work`, private, so the lock icon on its tab). Filter chips shown: `Assignee is Me`, `Status is any of Backlog, In Progress, In Review`. Toolbar chip reads `Private`. Filter popover open on `Status`; View settings panel open with `Private` selected and `Pin to my sidebar` on. Because `In Review` is not a team view here, it is a full column.

### 5.4 ViewsIndex (all views)

Three groups, each with a count, as bordered lists (max width 920px, rows min-height 60px): `Team views` (5), `My views` (2, 3 after a fork), `Shared with me` (1). Each row: board icon, view name, mono issue count (tooltip "N issues"), filter tokens (or `Every issue`), visibility chip, owner avatar (tooltip "Owner: <name>"), pin button, `···` button. Clicking a live view opens it on the board page. The header shows `New view` and `New issue`.

### 5.5 Editor (full page)

- **Article** (max 720px, centered, padding 64px 32px 96px): H1 `Tiered local-first sync over Convex`; then a property line (below); intro paragraph; `Tiers` (definition list HOT / WARM / COLD); an `Invariant` callout (role note, shield icon); `Subscription lifecycle` (4 numbered steps; step 3 is the edited one: dashed left guide, amber wash, inline `Edited` badge, and with `Review diff` on, `15 s` struck through in `--danger` before `30 s` in `--live`); `Delta pull` with a code figure (`convex/sync.ts`, line numbers, `Copy`); `Open questions` (checklist; checked item struck through with a `[[RMK-9]]` link, an unchecked `[[RMK-12]]` link item, and a plain item); the open slash menu `Insert block`; `Sub-issues` (`2 of 4`, `+`); `Activity`; a `Leave a comment…` input.
- **Properties are stated once** (see section 9). With the rail open, a mono meta line shows `RMK-11 · Core Sync · Updated 14m ago`. With the rail closed, a chip strip shows `In Progress`, priority chip (menu), `Core Sync`, `RMK-11`, lease chip `Claude · 14m`, and a `Details` button.
- **Rail** (`aside` flex 0 1 260px) with tabs `Details` / `Outline`:
  - Details: `Properties` (`Status`, `Priority` with menu, `Assignee` as lease chip, `Owner` Cris S., `Estimate` 5 pt), `Labels` (`sync`, `architecture`, add button), `Project` (`Core Sync` chip and `Sync v2` with `3 of 7`), `Related` (`RMK-11 · linked issue`, `RMK-9 · In Review`, `RMK-12 · In Review`, `ADR · Tiered local-first sync`).
  - Outline: `On this page` (`Tiers`, `Subscription lifecycle` with a dashed square marked "Edited in your draft", `Delta pull`, `Open questions`) and `Document` (`Revision` head r5 · base r5, `Tier` HOT · Yjs attached, `Draft` "1 block, only you see it").
- **Slash menu** (`Insert block`, 300px): `Diff block` (`/diff`), `Callout` (`/callout`), `Code block` (`/code`), `Issue link` (`[[`, hint "Reference an issue as [[RMK-N]]"). Clicking an option only moves the highlight.

### 5.6 Components (specimen)

Sections in order: header (mark "twelve-angled stone with a hairline seam", title "Rumik design system", subtitle "v3 · Deep Obsidian Precision. Dense like a tracker, dark like a terminal, calm like a notebook.", accent picker), `Themes`, `Type`, `Accent and signals`, `Cards: live and private draft`, `Status, priority and chips`, `Priority`, `Sync and agent leases`, `Command palette`. Only the accent is interactive.

## 6. Components

Reference is `Components.dc.html`; additions from Main and Editor are marked.

| Component                       | Spec                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Board card                      | padding 10px 12px, radius 8, gap 8, `--surf`, 1px `--line`, `--sheen`. Header row (min-height 24): mono id 11px, optional `› parent` (12px, `--ink3`), avatar at right. Body: status glyph (14px) + title 13.5/500 as a full-card button. Footer chips, wrapping, gap 6. Selected: border `--acc` plus `0 0 0 1px var(--acc)`. Draft: dashed 1px `--dline`, `margin-top: 6px`.                                                                                      |
| List row `.lrow`                | min-height 38, padding 0 10px 0 12px, gap 10, 1px top border; hover `--hov`; last row rounds bottom corners to 9px. Order in 5.2.                                                                                                                                                                                                                                                                                                                                   |
| Status glyphs                   | 14px ring (r 5.5, stroke 1.5): `Backlog` dashed (`2 2.5`) `--ink3`; `Todo` ring `--ink2`; `Spec Review` ring + quarter wedge `#4CC38A`; `In Progress` ring + right half `#7C9BEA`; `In Review` ring + three-quarter `#968AC9`; `Done` ring + check `--live`. Same glyph on cards, rows, column headers, rails, filter values, peek.                                                                                                                                 |
| Priority chip                   | 22px chip, padding 0 5px, 13px glyph, no text on card/row (aria "Priority: <name>"); text added in peek and Editor. `Urgent` filled orange square with `!` (the only filled glyph); `High`/`Medium`/`Low` three bars with 3/2/1 lit (lit `--ink2`, unlit `--line2`); `No priority` three dashes in `--ink3`. Menu title `Change priority to…` with `P` hint, 216px, check on current, index 0 to 4 at right.                                                        |
| Project chip                    | `.chip` with 12px cube icon in the project color + name.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Label chip                      | `.chip` with 6px dot in the label color + name. Sub-issue chip: mono 11px, pie icon + `2/4`.                                                                                                                                                                                                                                                                                                                                                                        |
| Avatar                          | 22px circle (`--hov`, 1px `--line`), mono initials 9.5px, inside a 28px transparent button (`.who`, margin -2px -3px -2px auto) that opens the `Assign to…` menu (212px, `A` hint, options Cris S., Mika K., Ana L., and `Hand to an agent…` with `>_`). Unassigned: dashed circle with a 10px `+`, aria "Unassigned. Assign to someone".                                                                                                                           |
| Draft / Edited badge            | `.badge`: 19px pill, 1px `--dline`, `--dbadge` over `--surf`, 10.5px/600 `--dink`, 10px icon (lock for `Draft`, pencil for `Edited`). Tooltip "Only you can see this until you publish". On a board card: absolute, top -10px, left 10px. In list rows and peek/editor lines: inline. Specimen adds a third, `Agent draft` (terminal icon), not used in Main. Group variant: dashed-border region with badge `Private draft` (draft bar, editor header, changeset). |
| Agent lease chip                | mono 11px chip, `--agent` text on `--agent-bg`, transparent border, terminal icon, text `Claude · 14m`. Replaces the avatar and hides the sub-issue chip on the card. Specimen rule: "One per card". In Main it is a button (aria "Agent lease: <text>. Manage lease").                                                                                                                                                                                             |
| Lease menu                      | 248px: mono header `Claude · 14m in · heartbeat 2m ago`; `Release lease`; `Reassign to a person…`; `Open agent run`. Peek also shows `Claude · 14m left`, "renews on heartbeat" and a `Release` button.                                                                                                                                                                                                                                                             |
| Popover `.pop` / `.opt`         | `--surf`, 1px `--line2`, radius 10, padding 5, `--sheen` + `--shadow`; option height 30, radius 6, hover `--hov`.                                                                                                                                                                                                                                                                                                                                                   |
| Filter chip `.fc`               | 26px, 1px border, radius 6, segments: icon + property, operator (`is`, `is any of`), value button, remove `x`. Operators in `--ink3`.                                                                                                                                                                                                                                                                                                                               |
| Filter token `.tok`             | 20px, radius 4, 11.5px: property in `--ink2`, value in bold-ish `--ink` (weight 500). Used on the views index.                                                                                                                                                                                                                                                                                                                                                      |
| Tabs                            | `.ghost` buttons; selected `--acc-soft` background with `--acc` text. Rail tabs: group with 1px border, radius 8, padding 2, tab height 24, selected `--hov`/`--ink`.                                                                                                                                                                                                                                                                                               |
| Peek drawer                     | Header 44px: `Full page` link, `Open as` group, `n / N`, up/down arrows, `Copy link`, close. Body padding 20: id, `› parent`, badge, title (18px); `dl` with 92px label column: `Status`, `Priority` (menu), `Project`, `Assignee`, `Labels`, `Estimate`, `Spec` (mono link, when present); `Description`; `Sub-issues · N of M`; `Activity` (text left, mono age right).                                                                                           |
| Switch                          | `role="switch"`, track 26x14 radius 7, knob 8px at left 2px (off) or 14px (on). Off: 1px `--line2`, knob `--ink3`; on: `--acc-soft` track, `--acc` knob. `My drafts` switch uses a dashed `--dline` track and `--dink` knob.                                                                                                                                                                                                                                        |
| Buttons                         | `New issue`: 28px, `--cta`/`--cta-ink`, weight 500, `C` hint. `Publish`: 28px, `--pub`/`--pub-ink`, weight 600. `.ghost`: 28px, transparent, `--ink2`, radius 6; outlined variant `1px --line2`, `--ink`. Danger text: `Delete view` in `--danger`.                                                                                                                                                                                                                 |
| Inputs                          | Main `input.fld`: 32px, 1px `--line2`, radius 6, `--surf`. Editor `input.fld`: 34px, 1px `--line`, radius 8, transparent, placeholder `--ink3`.                                                                                                                                                                                                                                                                                                                     |
| Focus                           | `:focus-visible` outline 2px `--acc`, offset 1px.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Team mark `.mark`               | 18x18, radius 5, mono 8.5px.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Later` tag `.later`            | 16px, 1px `--line`, radius 4, mono 9.5px uppercase `--ink3`.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Wiki link `.wl`                 | mono 12.5px, `--acc-soft` background, `--acc` text, as `[[RMK-9]]`. Inline code `.ic`: mono 13px on `--surf`, 1px `--line`.                                                                                                                                                                                                                                                                                                                                         |
| Command palette (specimen only) | 12px radius, 46px input row with `esc` hint, groups `Issues`, `Docs`, `Actions` (`New issue` `C`, `Change priority` `P`, `Publish private draft` `⌘↵`); rows 34px, status glyph + id + title + right meta.                                                                                                                                                                                                                                                          |
| Sync states (specimen only)     | Footer dot + mono label: `Synced · r5 · 0 ms` (green), `Syncing · 3 pending` (accent ring), `Offline · 4 queued` (gray, "working without a connection is normal, not a warning"), `Conflict · live moved` (danger). Lease states: `Claude · 14m`, `Claude · renewing` ("Under two minutes left; the agent is asking for more time."), `Lease released` (neutral chip). Main draws only the Synced state.                                                            |

Specimen color rules (quoted): the accent "marks where you are: selection, focus, links, the active tab. It never fills a button"; main action is "ink on canvas, never the accent"; green means "live: synced, done, published"; amber and dashed mean "only you can see it"; cyan means "an agent holds the lease"; orange "is only the Urgent priority". Glyphs are "13 to 14px vectors with a 1.5 stroke"; "colour is a 6px dot or the icon, never the whole pill".

## 7. Product concepts the design encodes

**Workspace and teams.** Workspace `Rumik Core`. Teams (sidebar order, mark): `Dev` (`DV`), `Design` (`DS`), `Marketing` (`MR`), `Dev Onboarding` (`DO`), `Dev Finance` (`DF`). Only `Dev` has content. Under a team the design shows: `Issues`, `Projects` (with the projects listed beneath), `Views`, `Docs`. Cross-team entries live above the teams: `Inbox`, `My issues`, `Agents`, and the user's `Pinned` views.

**Projects.** `Core Sync`, `Kaipu`, `Desktop Shell`, each with a color and a sidebar count (12, 6, 4). An issue has one project. Projects sit under their team.

**People and agents.** `Cris S.` (`CS`, the current user, "Me"), `Mika K.` (`MK`), `Ana L.` (`AL`), and the agent `Claude`. Editor also shows `Owner` (Cris S.) on a spec.

**Issue.** Id format `RMK-<n>` (e.g. `RMK-11`); an unpublished new issue shows `DRAFT` and "gets its RMK number when you publish". Fields drawn: title; status (6 values); priority (0 to 4); project; labels (one chip on cards; several in the Editor rail); assignee (a person, unassigned, or an agent lease); estimate (`N pt` or `Not estimated`); description; sub-issues (checklist, `2 of 4` / `2/4`); parent (shown on cards as `› Sync v2`, `› Editor`; the entity behind it is not drawn); `Spec` link (a doc file name); related links (Editor rail); activity (text + age); comment input (Editor). No comment thread is drawn.

**Statuses.** `Backlog`, `Todo`, `Spec Review`, `In Progress`, `In Review`, `Done`. Board columns are named after statuses; collapsed columns are "rails" with a vertical name; `Hidden` is the rail for statuses removed by a filter. `Ready for agents` is a view and filter value (`Agent is Ready for agents`), not a column.

**Priority.** `No priority` (0), `Urgent` (1), `High` (2), `Medium` (3), `Low` (4); keyboard hints `P` (change priority), `A` (assign), `C` (new issue).

**Views.** A view is "a saved set of filters plus display options" (code comment). Team views belong to Dev; the others are private to their owner.

| Group          | View (owner)               | Visibility       | Rule tokens as drawn                                                    |
| -------------- | -------------------------- | ---------------- | ----------------------------------------------------------------------- |
| Team views     | `All issues` (CS)          | `Dev team`       | `Every issue`                                                           |
|                | `Active` (CS)              | `Dev team`       | Status is any of 4 statuses (Todo, Spec Review, In Progress, In Review) |
|                | `Needs attention` (MK)     | `Dev team`       | Priority is any of Urgent, High                                         |
|                | `Ready for agents` (AL)    | `Dev team`       | Agent is Ready for agents                                               |
|                | `Agent leases` (AL)        | `Dev team`       | Agent: Leased now (index only, no tab)                                  |
| My views       | `My active work` (CS)      | `Private`        | Assignee is Me; Status is any of Backlog, In Progress, In Review        |
|                | `Urgent across teams` (CS) | `Private`        | Priority: Urgent; Team: Every team (scope `ALL`, count 11; index only)  |
| Shared with me | `Review queue` (MK)        | `Shared by link` | Assignee: Mika K.; Status: In Review (count 2; index only)              |

Filter properties offered: `Status`, `Assignee`, `Priority`, `Project`, `Labels`, `Agent`, `Draft state` (`In my private draft`, `Live only`), `Updated` (`Today`, `Past 7 days`, `Past 30 days`). Assignee values: `Me`, `Mika K.`, `Ana L.`, `Claude · agent`, `Unassigned`. Agent values: `Ready for agents`, `Leased now`, `No agent`. Visibility levels in settings: `Private`, `Dev team`, `Workspace` (`Later`). Pin: per-user, adds the view to `Pinned`. "Default view": the switch `Open Dev issues with this view`. Counts: tab counts shown for `Needs attention`, `Ready for agents`, `My active work`; index rows show a count per view; sidebar `Views` shows 8 (5 + 2 + 1).

**Live vs Private Draft.** Live items are solid and visible to everyone. A private draft is visible only to its author: a `Draft` badge (new issue, lock icon) or `Edited` badge (live issue with unpublished changes, pencil icon) on cards, rows, the peek and the Editor; amber dashed border; amber `+N draft` in column headers; `My drafts` switch to show or hide them; the sidebar `Private drafts` group (a named draft `Auth & sync refactor`, count 3); the draft bar with `Review diff`, `Discard`, `Publish 3`; the changeset drawer (`base r3 → head r5`, new issue, field-level before/after, doc block change). Conflict: when live moved under a draft, the drawer shows "Live moved." with `Keep mine` / `Take live`. Revisions are written `rN` (`r3`, `r5`, `head r5 · base r5`). Activity text for a drafted issue: "You changed this in a private draft".

**Agent leases.** An agent can hold a lease on an issue. The chip shows the agent name and elapsed time (`Claude · 14m`); the menu shows `Claude · 14m in · heartbeat 2m ago`, `Release lease`, `Reassign to a person…`, `Open agent run`. Release removes the chip; the issue falls back to its human assignee or to `Unassigned`, and activity gains "You released the lease". `Reassign to a person…` releases and opens the assignee menu. Peek: "renews on heartbeat". Activity examples: "Claude took the lease", "Claude checked off 2 sub-issues".

**Docs.** The `Docs` tree under a team: folders `Architecture`, `Specs` (6), `Playbooks`; files `RMK-11-tiered-sync.md`, `RMK-14-yjs-scope.md`, `RMK-16-draft-overlay.md`. A spec is named `RMK-<n>-<slug>.md`, is linked from its issue's `Spec` field, and has blocks (heading, paragraph, definition list, callout, numbered list, code with file name, checklist with `[[RMK-N]]` links, diff).

**Appearance.** Per-user app appearance in the sidebar footer: Theme (`Deep Obsidian`, `Pitch`, `Paper`) and `Workspace accent` (`Andean Slate`, `Copper`, `Jade`, `Ink Mono`). The label says "Workspace accent"; whether it is per user or per workspace is not drawn.

**Sample data that defines vocabulary.**

| Id                    | Status      | Prio                 | Project                             | Label              | Notes                                                   |
| --------------------- | ----------- | -------------------- | ----------------------------------- | ------------------ | ------------------------------------------------------- |
| RMK-21                | Backlog     | High                 | Core Sync                           | sync               | Version-hinted wait when localRev < headRev             |
| DRAFT                 | Backlog     | Urgent               | Core Sync                           | auth               | new draft: Rotate device keys on workspace rejoin       |
| RMK-23                | Backlog     | Medium               | Desktop Shell                       | ux                 | ready for agents                                        |
| RMK-19                | Backlog     | Medium               | Core Sync                           | sync               | Edited: Unsubscribe grace window: 30 s                  |
| RMK-27                | Backlog     | Low                  | Kaipu                               | video              | ready for agents                                        |
| RMK-25                | Backlog     | No priority          | Core Sync                           | editor             | Frontmatter schema for spec properties                  |
| RMK-30                | Spec Review | High                 | Core Sync                           | spec               | parent `Sync v2`, 1/3 sub-issues                        |
| RMK-31, RMK-28        | Spec Review | Medium, High         | Kaipu, Desktop Shell                | spec               |                                                         |
| RMK-11                | In Progress | Urgent               | Core Sync                           | sync               | lease `Claude · 14m`, 2/4, spec `RMK-11-tiered-sync.md` |
| RMK-14                | In Progress | High                 | Core Sync                           | editor             | parent `Editor`, 1/2                                    |
| RMK-33, RMK-35        | In Progress | Medium, High         | Kaipu, Core Sync                    | video, sync        | RMK-33 ready for agents                                 |
| RMK-9, RMK-12, RMK-16 | In Review   | High, Medium, Medium | Core Sync, Desktop Shell, Core Sync | sync, editor, spec |                                                         |

Estimates in the sample: `1 pt`, `2 pt`, `3 pt`, `5 pt`, `Not estimated`. Label vocabulary: `sync`, `auth`, `ux`, `video`, `editor`, `spec` (+ `architecture` in Editor). Sync-domain terms appearing in content: HOT, WARM, COLD tiers, `workspaceSeq`, `lastSeq`, `localRev`, `headRev`, `baseRev`, Yjs, a 15 s / 30 s grace window.

## 8. Inert in the mockup

Controls drawn but not wired (no handler, a no-op, or only a visual change). Verified from `renderVals()`; the first nine items are from the owner's list.

- The other four teams (`Design`, `Marketing`, `Dev Onboarding`, `Dev Finance`) and the project rows (`Projects`, `Core Sync`, `Kaipu`, `Desktop Shell`); also `Inbox`, `My issues`, `Agents`, and the `Dev` team chevron.
- Filter properties `Project`, `Labels`, `Draft state`, `Updated` (values render but select nothing). Added from the code: the `Assignee` values other than `Me`, and the `Agent` values `Leased now` and `No agent`.
- `Delete view`, `Open agent run`, `Hand to an agent…`, `Discard` (draft bar, changeset drawer), `Publish` (every one), `Keep mine` / `Take live`.
- Editor stepper arrows (`Previous issue`, `Next issue`, `1 / 4`).
- `Todo` and `Done` rails (no expand).
- Sharing levels change only the visibility chip in the toolbar and the selected radio; `Workspace` visibility and `Copy link` carry a `Later` tag; `Workspace` is disabled.
- Other inert items found: `Switch workspace`, `Search or jump to…`, `New issue`, `New view`, column `+` (add issue), peek `Copy link`, view row `···` (index), the view `Name` field (not saved), the `Open Dev issues with this view` switch, `Add sub-issue`, `Add label`, `Copy` (code), the comment input, slash-menu choices (highlight only), Editor `Discard`.
- Counts are static or synthetic: sidebar numbers, `Todo` 7 and `Done` 24 (scaled by filters), `Urgent across teams` 11, `Review queue` 2.

## 9. Decisions recorded in this design

These are the owner's decisions, stated as given.

1. The Draft/Edited badge sits on the card's top-left corner on board cards (never sharing a corner with the avatar, which is a control) and inline in list rows.
2. Theme and accent are app appearance, in the sidebar footer, not in a view's Display menu.
3. A view's settings hold only name, visibility, link, pin and default.
4. The sidebar has at most two indent levels under a team, with hairline guides.
5. A leased issue can be released or reassigned from its lease chip.
6. View counts exclude unpublished drafts.
7. `Ready for agents` is a view, not a column.
8. Issue properties are stated once in the editor: a quiet meta line when the details rail is open, the chip strip only when it is closed.

Where the files do not match these statements literally:

- Decision 3: the View settings panel also holds `Duplicate`, `Delete view` and `Save`.
- Decision 4: Editor draws doc files at a third level (padding 64px, guides at x=16, 32, 48). Main draws two levels.
- Decision 6: the code excludes only issues that are new drafts (`draft !== 'new'`); an `Edited` live issue is still counted. Column counts exclude new drafts and show them separately as `+N draft`.

## 10. Differences from the earlier brand spec

Source: `docs/specs/2026-12-08-brand-and-design-system.md`. v5 is the newer source. The spec has NOT been updated and is not edited by this change. The spec is a naming and reference bank with a few visual principles; it defines no token table, so differences are limited to what it states.

| Topic            | Spec                                            | v5                                                                                            |
| ---------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Dark base        | warm ink/stone `#111110` / `#181817`            | Obsidian canvas `#0A0A09`, surface `#131312`, sidebar `#050505`                               |
| Light base       | paper `#FAF9F6` / `#FFFFFF` with warm graphite  | Paper canvas `#F7F6F3`, sidebar `#F2F1ED`, column `#EFECE6`, surface `#FFFFFF`, ink `#181816` |
| Raw black/white  | "never `#000` or `#FFF` raw"                    | `Pitch` uses `#000000` for sidebar and canvas; Paper surface is `#FFFFFF`                     |
| Default theme    | light mode listed first ("de primer nivel")     | default is dark Deep Obsidian                                                                 |
| Theme names      | "Warm Obsidian" (and "Papel Técnico" for light) | `Deep Obsidian`, `Pitch`, `Paper` (`Technical Paper` in the specimen)                         |
| Fonts            | Inter or Geist; JetBrains Mono or Geist Mono    | Inter and JetBrains Mono only                                                                 |
| Id example       | `NIW-142`                                       | `RMK-11`                                                                                      |
| Draft badge text | `Private Draft`                                 | `Draft` / `Edited` on items; `Private draft` on the bar, drawer and editor header             |
| Draft tint       | "tinte blueprint/ámbar sutil"                   | amber only (`--dline`, `--dbadge`, `--dink`); no blueprint tint                               |
| Accent           | none defined                                    | four accents (`slate`, `copper`, `jade`, `mono`), accent never fills a button                 |
| Signal colors    | none defined                                    | live green, draft amber, agent cyan, urgent orange, danger red                                |
| Editor blocks    | callouts, checklists, code, `[[ID]]` links      | adds `Diff block` to the slash menu                                                           |

Agreements worth keeping: live items use a solid 1px border and drafts a 1px dashed amber border; mono for ids, `headRev`/revisions and leases; a slash menu and `[[ID]]` links in the editor; a twelve-angled stone as the mark (the Components header draws it with a hairline seam); StyleX with no neobrutalism.
