# Rumik design v6 (baseline)

## 1. One-minute block

v6 is the next design baseline for the Rumik app. It is v5 plus one flagship change: **the desktop app gets in-app tabs**. A window-level tab bar sits at the very top of the Tauri window, above both the sidebar and the page, and each tab holds a whole page with its own back and forward history. The web app stays tab-free: the browser owns tabs.

- **Status:** proposed baseline, created 2026-12-11. No screen is implemented in the app yet. v5 stays frozen in [`../v5/`](../v5/README.md) and is not edited.
- **Live canvas:** `https://claude.ai/artifact/11cCgDz2gEUfqELxWdsYxP` (private to the owner, Version 2). It holds the files in `canvas/project/` byte for byte (the sha256 values in section 2 match). The v5 canvas is a separate artifact and was not changed.
- **What is unchanged:** the design language ("Deep Obsidian Precision. Dense like a tracker, dark like a terminal, calm like a notebook"), Inter and JetBrains Mono, the three themes, the four accents, every v5 token, screen, component and product concept. For all of that, [the v5 README](../v5/README.md) is still the reference. This file documents only what v6 adds or changes.
- **Nature of the files:** mockups in the same `.dc.html` format as v5: `<style>`, a template with `{{holes}}`, `<sc-if>` and `<sc-for>`, and a `class Component extends DCLogic` whose `renderVals()` holds sample data and mock behavior. None of it is app code.

| File                 | Canvas title                                 | Size (w x h) | Shows                                                                                         |
| -------------------- | -------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------- |
| `Main.dc.html`       | Desktop window · tab bar + Dev board + peek  | 1680 x 1040  | Desktop window: tab bar with the `Dev · Issues` tab active, board, peek drawer open on RMK-11 |
| `List.dc.html`       | Desktop window · Dev issues as a list        | 1680 x 1040  | Same window and tab, list layout                                                              |
| `Views.dc.html`      | Desktop window · pinned saved view + filters | 1680 x 1040  | The pinned `My active work` tab active, with the filter popover and View settings open        |
| `ViewsIndex.dc.html` | Desktop window · Dev team views              | 1680 x 1040  | The `Dev · Views` tab: index of every view                                                    |
| `Editor.dc.html`     | Desktop window · spec editor in a tab        | 1440 x 2400  | The spec `RMK-11-tiered-sync.md` open in its own (dirty) tab, full-page editor                |
| `Components.dc.html` | Design system specimen + desktop tabs        | 1440 x 4140  | The v5 specimen plus a new "Desktop tabs and window chrome" section                           |

`canvas.json` (title "Rumik Workspace v6", heading note "Rumik v6 — Desktop tabs, teams, views, list and agent leases") keeps the v5 layout: Main, List, Views, ViewsIndex in one column at x=0 (y = 0, 1120, 2240, 3360), Editor at x=1760, Components at x=3280. Editor grew from 2360 to 2400 (the 40 px tab bar) and Components from 2680 to 4140 (the new section).

As in v5, `List`, `Views` and `ViewsIndex` are byte copies of `Main` that differ only in the `<title>` and the initial `this.state = {...}` line (checked with `diff`: 4 changed lines each).

### Decisions

| #   | Decision                                                                                                                     | Why                                                                                                                           | Reopen when                                                                  | Lands in                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------- |
| 1   | Desktop tabs live in one window-level bar above the sidebar and the page, in the title bar row (`titleBarStyle: "Overlay"`). | A tab holds a whole page (sidebar selection included), so its chrome must sit above everything it swaps; one row saves 40 px. | Users want split panes or several pages side by side in one window.          | `docs/features/desktop-tauri.md` |
| 2   | The web app draws no tab bar.                                                                                                | The browser already gives tabs, back and forward; a second strip would duplicate them.                                        | The web app becomes an installable PWA window without browser tabs.          | `docs/features/desktop-tauri.md` |
| 3   | Each tab keeps its own back/forward history; the arrows sit in the bar and act on the active tab only.                       | Matches how browser tabs behave; a global history would jump between tabs.                                                    | Testing shows users expect back to cross tabs.                               | `docs/features/desktop-tauri.md` |
| 4   | Pinned tabs are icon-only, sit far left, cannot be closed with ⌘W, and a jump from one opens in a regular tab.               | A pinned tab is a fixed home (Inbox, a pinned view); overwriting it would lose that.                                          | Users ask to navigate inside a pinned tab.                                   | `docs/features/desktop-tauri.md` |
| 5   | The tab close button is a sibling of `role="tab"`, never nested in it (WAI-ARIA APG).                                        | A button inside a tab is invalid ARIA and breaks screen readers' tab navigation.                                              | The APG pattern changes.                                                     | `docs/features/desktop-tauri.md` |
| 6   | A dirty dot means "this page holds unpublished private-draft changes"; closing never asks.                                   | Drafts are local and survive the tab (v5 private drafts), so a close prompt protects nothing.                                 | An editor gains unsaved state that is not a private draft.                   | `docs/features/desktop-tauri.md` |
| 7   | A tab whose team access was revoked stays, struck through, and its page says why.                                            | Matches the recorded rule that a team leaving access keeps its screen and says so; silent closing loses context.              | The access model gains a redirect target for revoked scopes.                 | `docs/features/desktop-tauri.md` |
| 8   | Saved views become a subordinate pill switcher: no accent when selected (`--hov` fill and a `--line2` hairline).             | Two accented tab rows competed; the accent now marks only the active window tab.                                              | Saved views move out of the page header (for example into the sidebar only). | `docs/features/desktop-tauri.md` |

### Open questions

- Should ⌘-click on a sidebar row open a new tab in the background (browser habit) or focus it? The mockup documents "new tab" only.
- Tab restore on launch is a setting (on by default in the mockup). Does a revoked tab restore struck through, or is it dropped at launch?
- Is there a tab limit or overflow menu? The mockup only shrinks tabs to their 96 px minimum.

### Out of scope

- Keyboard wiring: shortcuts are documented in Components, not bound in the mockups.
- Drag-to-reorder and drag-out-to-new-window: the spacer is a drag region, but tab dragging is not drawn.
- Multiple windows, and per-window tab sets.
- Any app code: this is a design baseline, not an implementation.

## 2. Integrity

| File                 | sha256                                                             |
| -------------------- | ------------------------------------------------------------------ |
| `canvas.json`        | `708a94f93b52deb17345420856d2f6f1199002e907ba4d6775a8eb1f910ab34f` |
| `Main.dc.html`       | `57a671d8dfac685ec9b4d540c4ea25eb7d610012eb8b43b8ba5e1568e1eeeb27` |
| `List.dc.html`       | `3847eab610cb001ea178848cfd08565ffc8579d7382d23bbea8b2678c0d243ac` |
| `Views.dc.html`      | `2fd27a9ece0fa90925f0e43882254e91cfbadc8d2e456471a55be9c043bfe334` |
| `ViewsIndex.dc.html` | `f41b19bf17b69ab7e2b539c3d0c5b8ec8e046138960276728a1bc58c72188ffe` |
| `Editor.dc.html`     | `2e12b0bfcece040e723ba305e17fee1616126ec15d6a88a014e99ab5f85598c1` |
| `Components.dc.html` | `f663d256bb56936e281575bcf7349c6de23cef0550d10a286f224b131951ed07` |

Check with `sha256sum docs/design/v6/canvas/project/*`. Once approved, these files are frozen like v5: a later change is a new folder (`v7/`), not an edit. The formatter skips this folder (`"docs/design/v6/canvas/**"` in `.oxfmtrc.json`), so the hashes stay valid.

### Screenshots

Static renders of each board in its default state and theme (Deep Obsidian, desktop shell, macOS):

| Board      | Capture                                                      |
| ---------- | ------------------------------------------------------------ |
| Main       | [`screenshots/main.png`](screenshots/main.png)               |
| List       | [`screenshots/list.png`](screenshots/list.png)               |
| Views      | [`screenshots/views.png`](screenshots/views.png)             |
| ViewsIndex | [`screenshots/views-index.png`](screenshots/views-index.png) |
| Editor     | [`screenshots/editor.png`](screenshots/editor.png)           |
| Components | [`screenshots/components.png`](screenshots/components.png)   |

![Desktop window with the tab bar, the Dev board and the peek drawer](screenshots/main.png)

How they were made (2026-12-11), the same pipeline as v5: the six boards were served from a temporary folder on `127.0.0.1` together with the canvas runtime (saved as `support.js`; not vendored here), and headless Chromium took one screenshot per board at the size in `canvas.json` (`--headless --no-sandbox --hide-scrollbars --force-device-scale-factor=1 --window-size=W,H --virtual-time-budget=12000 --screenshot=<file>`). Fonts loaded from Google Fonts. Every capture was inspected after rendering.

The tab behavior was also exercised in the same headless browser, by injecting clicks and reading the resulting state from the DOM: switching to the spec tab, opening the context menu, closing a tab and pressing `+`, Back and Forward, a jump from the pinned tab, pin then close then reopen, the web shell (no bar), the Windows shell (native strip, no inset), and turning a New tab into a page. All behaved as described in section 4.

What the captures show that the app should not copy as is (carried from v5 unless marked new):

- The draft bar wraps onto two lines when a side panel is open at 1680 px (Main, Views).
- In Views the open filter popover covers the first two board columns; that is the captured state.
- New: with `os: 'windows'` or `'linux'` the window is 30 px taller (the native frame strip), so at 1040 px the bottom of the draft bar is clipped. No screenshot uses that variant; it is reachable through the props.

## 3. Tokens added

One token, per theme, on the same theme classes as v5:

| Token      | Obsidian  | Pitch     | Paper     | Used by                                                         |
| ---------- | --------- | --------- | --------- | --------------------------------------------------------------- |
| `--chrome` | `#080808` | `#000000` | `#EAE8E2` | The tab bar background: between the sidebar and the canvas tone |

No other token changes. The active tab reuses `--surf`, `--line2` and `--sheen`; its 2 px indicator is `--acc`; the dirty dot is `--dink` (the v5 draft amber); a revoked tab uses `--ink3`.

## 4. The desktop tab bar

### Anatomy (left to right)

| Part                | Size                                                                   | Behavior                                                                                                 |
| ------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Bar                 | 40 px tall, full window width, `--chrome`, bottom hairline, z-index 30 | `data-tauri-drag-region`; the whole strip drags the window except its controls                           |
| Traffic-light inset | 78 px (macOS only)                                                     | Keeps the native buttons clear (`titleBarStyle: "Overlay"`); the mockup draws 12 px dots at their place  |
| Back / Forward      | 26 px icon buttons                                                     | Walk the active tab's own history; `aria-disabled` (45 % opacity) when that history is empty             |
| Pinned tabs         | 34 px wide, icon only                                                  | Protected: no close button, ⌘W ignored; an accent dot marks unread (Inbox)                               |
| Regular tabs        | 28 px tall, 212 px wide, shrink to 96 px; radius 7 px                  | Type mark first (team mark, file icon, gear), title (12.5 px; 11.5 px mono for files), close button last |
| `+`                 | 26 px                                                                  | Opens a New tab with quick open focused                                                                  |
| Spacer              | flex 1                                                                 | Drag region; double-click zooms, as the OS does                                                          |

On Windows and Linux the app keeps the native frame: a 30 px native strip on top (title and caption buttons) and the same tab bar under it, with no inset. One tab bar, never two.

### Tab states

| State      | Look                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active     | Raised on `--surf` with a `--line2` hairline and `--sheen`, plus a 2 px `--acc` bar at the bottom; × always visible. The only accent in the window chrome. |
| Inactive   | Flat on the strip, `--ink2`; × appears on hover only.                                                                                                      |
| Hover      | `--hov` fill; × visible.                                                                                                                                   |
| Dirty      | A `--dink` dot in the close slot; on hover the dot yields to ×.                                                                                            |
| Scope lost | `--ink3`, title struck through; its page explains the lost access and offers "Close tab".                                                                  |
| Pinned     | Icon only, 34 px; same active styling; unread accent dot.                                                                                                  |
| Focus      | 2 px `--acc` outline, 1 px offset.                                                                                                                         |

### Behavior (mocked in `renderVals()`)

- **Per-tab history.** Changing page, saved view or tab target, or opening an issue, pushes onto the active tab's back stack and clears its forward stack. Changing layout does not.
- **Pinned protection.** A navigation that starts in a pinned tab goes to the first regular board tab, or opens a new one; the pinned tab is never overwritten.
- **Close.** The next active tab is the right neighbor among regular tabs, else the left. Closing the last regular tab opens a New tab rather than leaving the window empty. Closed tabs go on a stack (last 12) and "Reopen closed tab" puts one back at its old index.
- **New tab.** A quick-open page titled "Open in this tab" with recent pages; picking one turns the New tab into that page (with an empty history).
- **Context menu** (right-click a tab, `role="menu"`): Pin tab / Unpin tab, Duplicate tab, Close tab ⌘W (disabled on a pinned tab), Close other tabs, Close tabs to the right, Reopen closed tab ⇧⌘T. Disabled rows are `aria-disabled` in `--ink3`.
- **Settings** opens as a tab (⌘,), with Theme, Accent and three tab preferences: "Restore tabs on launch" (on), "Open links from other apps in a new tab" (on), "Close the window with the last tab" (off).

### Accessibility

- The tab row is `role="tablist"` named "Open tabs". Each tab is a `<button role="tab">` with `id="wtab-<id>"`, `aria-selected` and `aria-controls="wpanel"`; the page column is `id="wpanel"` with `role="tabpanel"` on desktop (and `role="region"` on web, where there are no tabs).
- The close button is a **sibling** of the tab button inside the tab's wrapper, `tabindex="-1"`, labelled "Close <title>". Arrow keys move between tabs, Delete closes the focused tab (documented).
- Back and Forward are labelled "Back in this tab" and "Forward in this tab", with `title` tips naming the shortcut.

### Shortcuts (documented in Components, not wired)

| Keys (macOS)          | Action                      | Note                    |
| --------------------- | --------------------------- | ----------------------- |
| ⌘T                    | New tab, quick open focused |                         |
| ⌘W                    | Close tab                   | Ignored on a pinned tab |
| ⇧⌘T                   | Reopen closed tab           | Last 12                 |
| ⌘⌥← / ⌘⌥→             | Previous / next tab         | Also ⌃Tab, ⌃⇧Tab        |
| ⌘[ / ⌘]               | Back / forward in this tab  | Alt+← / Alt+→ on PC     |
| ⌘1–8                  | Go to tab 1 to 8            | Pinned tabs count first |
| ⌘9                    | Go to the last tab          |                         |
| ⌘,                    | Settings                    | Focuses the tab if open |
| ⌘-click, middle-click | Open a link in a new tab    |                         |
| Del                   | Close the focused tab       | In the tab list         |

Ctrl replaces ⌘ on Windows and Linux.

## 5. Visual hierarchy: window tabs vs saved views

v5 drew the saved-view switcher in the page header as tabs whose selected item used `--acc-soft` and `--acc`. Under a window tab bar that read as a second, competing tab row. v6 keeps the window bar as chrome and demotes saved views:

- **Window tab:** chrome strip, 28 px rounded rectangle, type mark, close ×, accent bar when active. Holds a whole page.
- **Saved view (`.vtab`):** 24 px pill inside the page header, 12.5 px, no icon, no close, no accent; selected is `--hov` fill, `--ink` text and a `--line2` hairline. Filters one page.

Components shows both rows stacked in the "Hierarchy" specimen.

## 6. Web vs Desktop

All six boards take two new props in `data-props`, next to `theme` and `accent`:

| Prop    | Values                          | Default   | Effect                                                                                          |
| ------- | ------------------------------- | --------- | ----------------------------------------------------------------------------------------------- |
| `shell` | `desktop` \| `web`              | `desktop` | `web` removes the tab bar; the page is the v5 page                                              |
| `os`    | `macos` \| `windows` \| `linux` | `macos`   | `macos` draws the 78 px traffic-light inset; the others add the native strip and drop the inset |

Layout: the root `.rk` is now a column. On desktop the tab bar comes first and the v5 shell (sidebar + page) fills the rest, which is `AppShell fill` (the existing note in [`docs/features/desktop-tauri.md`](../../features/desktop-tauri.md) already sizes the desktop shell this way because of a tab header). On web the shell takes the whole viewport, as in v5. The Components "Shell" specimen draws the three cases side by side.

## 7. Per-board initial state

Every desktop board opens the same six tabs, so the canvas reads as one window: **Inbox** (pinned, unread), **My active work** (pinned saved view), **Dev** board tab, **RMK-11-tiered-sync.md** (spec, dirty), **Design · Issues** (team tab), **Settings**.

| Board      | Active tab              | History                | Page state                                           |
| ---------- | ----------------------- | ---------------------- | ---------------------------------------------------- |
| Main       | Dev · Issues            | Back → Dev · Views     | Board, peek open on RMK-11                           |
| List       | Dev · Issues            | Back → Dev · Views     | List layout                                          |
| Views      | My active work (pinned) | none                   | Saved view `mine`, View settings, Status filter open |
| ViewsIndex | Dev · Views             | Back → board with peek | Views index                                          |
| Editor     | RMK-11-tiered-sync.md   | none                   | Full-page spec editor                                |

Tabs whose page the board does not draw natively show a compact pane: a spec preview with its private-draft note (links to Editor), board skeleton columns (links to Main), the Design team empty state, Settings, Inbox, the New-tab quick open, and the scope-lost page. In Editor the sidebar highlights the spec file only while the spec tab is active.

## 8. Other changes from v5

- Components subtitle: "v3 ·" became "v6 ·".
- Components gains the `.mark` class (team mark chip) used by the tab specimens.
- Editor height 2360 → 2400; Components 2680 → 4140.
- Board titles in `<title>` and `canvas.json` now name the desktop window.

## 9. Inert in the mockup

Everything inert in v5 ([section 8 there](../v5/README.md#8-inert-in-the-mockup)) is still inert. New:

- Keyboard shortcuts (documented, not bound), ⌘-click and middle-click.
- The traffic lights and the Windows caption buttons (drawn only).
- Tab drag-to-reorder; the spacer's double-click zoom.
- The Inbox pane rows, the board skeleton cards and the Design empty-state action.
- Tab preference switches toggle visually; nothing reads them.

## 10. How this was built

The v6 files were generated from the frozen v5 files by a script that inserts the tab bar markup, its CSS and its logic into each board and changes only the lines listed above, so the v5 screens are unchanged apart from the edits listed in sections 4 to 8 (the saved-view restyle and the sidebar highlight following the active tab are the only changes inside a v5 screen). The script is not kept: the files in `canvas/project/` are the source of truth, and git holds the diff against `../v5/`.
