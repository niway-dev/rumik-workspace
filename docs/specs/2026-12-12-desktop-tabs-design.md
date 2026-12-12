# Desktop in-app tabs (Tauri)

- **Status:** proposed (2026-12-12). Tracker: [#47](https://github.com/niway-dev/rumik-workspace/issues/47).

## Summary (one minute)

Rumik Desktop adds window-level in-app tabs over the single SQLite replica and `DesktopSyncProvider`, while Web keeps native browser tabs and URLs. Each tab owns a `DesktopLocation`, independent history, layout, `peek` target, and in-memory scroll. Only the active tab mounts views and editors, preventing idle editors and background reads. Tabs persist synchronously per profile, guard unsaved description edits, bridge macOS `Cmd+W` with hide-to-tray, and fit macOS `Overlay` chrome.

```mermaid
flowchart LR
  Web["Web app"] --> BrowserTabs["Browser tabs + URL"]
  Desktop["Desktop window chrome (App.tsx)"] --> TabBar["Desktop tab bar"]
  TabBar --> Active["Active tab (mounted)"]
  TabBar --> Inactive["Inactive tabs (location + history)"]
  Active --> Engine["Single DesktopSyncProvider"]
  Engine --> SQLite["Single SQLite replica"]
```

## What changes

| Thing                   | Today                                              | After                                                           |
| ----------------------- | -------------------------------------------------- | --------------------------------------------------------------- |
| Window top chrome       | Two-tab header (`Issues`, `Settings`) in `App.tsx` | Always-on chrome strip; tab bar slotted when signed in          |
| Team & layout state     | Single `useState` + global `rumik.desktop.view`    | Per-tab `DesktopLocation` + independent history stack           |
| Draft mode & dirty text | Screen-local `draftMode`; private editor refs      | Workspace-level `draftMode`; explicit editor flush/dirty handle |
| Settings screen         | Outer tab outside `AccountGate`                    | Tab when signed in (`Cmd/Ctrl+,`); chrome button signed out     |
| `Cmd/Ctrl+W` & close    | macOS `Cmd+W` hides window; Win/Linux unbound      | Closes unpinned tab; hides to tray on last tab                  |
| macOS titlebar          | Standard OS titlebar above renderer                | `titleBarStyle: "Overlay"` + deep drag region + inset           |

## Decisions

| #   | Decision                                                 | Why                                                                                                                    | Reopen when                                | Lands in                         |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------- |
| 1   | Desktop-only tabs; Web keeps browser tabs                | Browser owns shortcuts, URLs, and IndexedDB outbox. Rejected: web tabs (double chrome, broken shortcuts).              | Never                                      | `docs/features/desktop-tauri.md` |
| 2   | Unmount inactive tabs; keep metadata only                | Avoids idle Tiptap editors and background body/comment reads. Rejected: hidden LRU DOM pool (extra RAM/subscriptions). | Users need 0 ms unmounted editor state     | `docs/features/desktop-tauri.md` |
| 3   | Sync `localStorage` persistence by profile context       | Rust never acts on open tabs; sync writes avoid wipe races. Rejected: Rust settings or debounced flush.                | Rust tray/launch needs tab list            | `docs/features/desktop-tauri.md` |
| 4   | Independent history stack per tab                        | Back/forward stays inside one tab (Linear 2026 lesson). Rejected: global history jumping across tabs.                  | Never                                      | `docs/features/desktop-tauri.md` |
| 5   | Deduplicate sidebar/search opens; mod-click duplicates   | UX coherence without cluttering identical tabs; board clicks stay in-tab. Rejected: unconditional new tab.             | Users prefer duplicate tabs by default     | `docs/features/desktop-tauri.md` |
| 6   | Pinned tabs compact, persistent, non-overwritable        | Anchors daily views across restarts without accidental loss. Rejected: ephemeral or overwritable pins.                 | Never                                      | `docs/features/desktop-tauri.md` |
| 7   | `Cmd/Ctrl+W` closes tab; last tab hides to tray          | Matches native tabs while preserving close-to-tray contract. Rejected: quitting app or blocking close.                 | Multi-window desktop launches              | `docs/features/desktop-tauri.md` |
| 8   | Always-on root chrome; macOS `Overlay`, native Win/Linux | Keeps drag/inset on signed-out screens without fragile Win/Linux buttons. Rejected: `decorations: false` everywhere.   | Custom Win/Linux window buttons are funded | `docs/features/desktop-tauri.md` |
| 9   | Release strategy: `safe` across Layers 1–5               | Additive slices; Layer 2 adds dirty guard before Layer 3 exposes switching; Layer 5 gates macOS `Overlay`.             | Rollout needs runtime kill-switch          | `docs/features/desktop-tauri.md` |

## Layers

| #   | Goal                                                                                                                                                                  | Criteria            | Risk      | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------- | ---------- |
| 1   | Pure `DesktopLocation` (`team-issues` \| `settings`), tab reducer, per-tab history, hard cap, `DesktopProfileContext`, and wipe-safe sync storage                     | AC4                 | 🟢 Low    | —          |
| 2   | Active-only `DesktopShell`/`TeamIssuesScreen`, workspace `draftMode`, scroll memory, `DescriptionEditorView` dirty/flush handle, and `ACCESS_LOST`/`moveIssue` guards | AC2, AC3, AC11      | 🟡 Medium | Layer 1    |
| 3   | Always-on `App.tsx` chrome (signed-out Settings), StyleX tab bar (v6 layout), `@rumik/web-ui` click/`onAuxClick` passthrough, pins, and ARIA                          | AC1, AC8, AC9, AC10 | 🟡 Medium | Layer 2    |
| 4   | Desktop shortcuts, modal suppression guard, macOS `menu.rs` (`CloseTabRequested` when visible+focused, full Edit menu), and `hide_main_window` command                | AC5, AC6, AC7       | 🔴 High   | Layer 3    |
| 5   | macOS `titleBarStyle: "Overlay"`, `trafficLightPosition`, full-screen inset toggle, deep drag region, and `allow-start-dragging` + `allow-internal-toggle-maximize`   | AC12                | 🟡 Medium | Layer 3    |

## Open questions

- Offline dirty description edits: default prompts Stay / Discard before leaving the tab (confirm or override).

## Out of scope

Web tabs, multi-window sync, multi-workspace tabs, split panes, custom Win/Linux window buttons, offline body saves, and tray `Quit` dirty flush.

## Failures this must protect against

- **Lost description edits on tab switch/close:** `DescriptionEditorView` saves on blur via private refs; without an awaited `flush()` handle (handling `inFlight`/`again` and `readOnly`), unmounting drops typed text.
- **Silent `draftMode` reset on tab switch:** screen-local `draftMode` resetting to `false` on remount would send a member's next edit live instead of to their private draft.
- **Broken macOS `Overlay` on signed-out / splash / failure screens:** placing drag/inset chrome inside `DesktopShell` leaves `SignInScreen`, `WorkspacePicker`, splashes, and failure cards undraggable under traffic lights.
- **Sign-out data wipe race:** debounced or unmount-triggered writes re-creating `rumik.desktop.tabs:v1:<key>` after "Sign out and remove local data" removes it.
- **macOS `Cmd+W` double-close or hidden-window close:** firing both custom menu and webview keydown closes two tabs; emitting `CloseTabRequested` while hidden to tray closes unseen tabs; rebuilding macOS menu without Edit items breaks Copy/Paste.
- **Modal/dialog data loss on global chords:** `Cmd/Ctrl+W` or `Cmd/Ctrl+1..9` firing while `NewIssueDialog` or `RejectedDrawer` is open unmounts typed input.
- **Background editor/query leaks:** inactive tabs staying mounted with `hidden` keep Tiptap instances and live body/comment hooks active.
- **Double-click zoom permission missing:** `data-tauri-drag-region` double-click requires `core:window:allow-internal-toggle-maximize` alongside `core:window:allow-start-dragging`.
- **Full-screen dead inset on macOS:** keeping the ~78 px traffic-light left padding when macOS hides traffic lights in full screen leaves a broken gap.
- **Pinned tab overwrite or accidental close:** clicking a sidebar item or pressing `Cmd/Ctrl+W` replaces or closes a pinned tab.
- **Invalid ARIA / lost keyboard focus:** nesting close `<button>` inside `role="tab"`, setting `aria-controls` on unmounted panels, or dropping focus to `document.body` on tab close.
- **OS shortcut clashes:** `Ctrl+Alt+←/→` hijacked by GNOME/Windows drivers; `Alt+←/→` triggering webview history without `preventDefault`.
- **Corrupted persisted state or dangling titles:** malformed JSON in `localStorage` crashing launch, or a rejected/purged `peekIssueId` rendering a broken tab title.

## Acceptance criteria

- [ ] **AC1** Desktop renders tabs above `AppShell`; web renders no in-app tabs.
- [ ] **AC2** Tabs keep independent history, layout, `peek`, and scroll; `draftMode` is workspace-wide.
- [ ] **AC3** Only the active tab mounts views, editors, and body readers.
- [ ] **AC4** Tabs and pins persist synchronously per profile and wipe on data removal.
- [ ] **AC5** `Cmd/Ctrl+T` opens a search-focused tab; `Cmd/Ctrl+Shift+T` reopens last closed.
- [ ] **AC6** `Cmd/Ctrl+W` closes unpinned active tab; last tab hides to tray.
- [ ] **AC7** Tab switching (`Cmd/Ctrl+1..9`, `Cmd+Opt+←/→` / `Ctrl+Tab`) and history respect modals.
- [ ] **AC8** Sidebar/search clicks focus matching tabs; mod/middle-click or Duplicate opens another.
- [ ] **AC9** Pinned tabs stay compact, resist overwrite or close, and survive restarts.
- [ ] **AC10** `Settings` opens as a tab signed in, via chrome signed out.
- [ ] **AC11** Dirty descriptions flush or prompt before unmount; revoked/moved tabs degrade cleanly.
- [ ] **AC12** macOS uses `Overlay` titlebar (drag, zoom, full-screen inset); Win/Linux keep native frame.

---

## Detailed design

### 1. Architecture & boundaries

- **Web (`apps/fullstack-fn-and-convex`)** is unchanged. TanStack Router owns URLs and browser tabs own tabbing and shortcuts. Shared `@rumik/web-ui` components (`DescriptionEditorView`, `IssueCard`, `IssueRow`, `SidebarItem`) receive purely **optional** additive props so existing web callers require zero edits.
- **Desktop (`apps/desktop-tauri`)** introduces two clean layers in `App.tsx`:
  1. **Always-on window chrome strip (`WindowChrome`)** rendered at the root of `App.tsx` above `AccountGate`. It owns the draggable titlebar strip (`data-tauri-drag-region="deep"` in Layer 5), the macOS traffic-light inset (0 px on Windows/Linux and in macOS full screen), a slot (`ChromeTabsSlot` via React portal/context) where `DesktopShell` mounts the tab bar once signed in, and a local **Settings** trigger when signed out (or on splash/failure screens) so `SettingsPage` stays reachable without authentication (`docs/features/desktop-tauri.md`).
  2. **Per-profile tab provider (`DesktopTabsProvider`)** mounted inside `DesktopSyncProvider`, keyed by `DesktopProfileContext` (`{ deploymentUrl, userId, workspaceId }`). All tabs share the single `TauriLocalStore`, `createSyncEngine`, `ReplicaReader`, and Convex client.
- **Body prefetch & memory clarification:** The desktop sync engine continues prefetching up to 20 missing bodies per sync pass (`desktop-sync-provider.tsx`) independently of UI tabs; unmounting inactive tabs guarantees zero idle Tiptap editor instances, zero active `useIssueBody` / future comment hooks, and zero background reads for inactive tabs while keeping bodies off the live feed (`docs/architecture.md`).
- **Visual baseline (`docs/design/v6/`):** Layer 3 consumes the v6 desktop tab bar hierarchy and tokens (prepared in parallel under `docs/design/v6/`, falling back to matching v5 StyleX tokens if Layer 3 starts before v6 merges).

### 2. Core data model & persistence (Layer 1)

Lives in `apps/desktop-tauri/src/features/tabs/` as pure TypeScript (no React, Tauri, or Zod — uses manual type guards matching `apps/desktop-tauri/src/features/account/account-storage.ts`):

```ts
export type DesktopLocation =
  | {
      kind: "team-issues";
      teamId: string;
      layout: "list" | "board";
      peekIssueId: string | null;
    }
  | {
      kind: "settings";
    };

export type ScrollPosition = { top: number; left: number };

export type TabEntry = {
  id: string;
  pinned: boolean;
  /** Independent back/forward stack (bounded to 50 entries). */
  history: DesktopLocation[];
  historyIndex: number;
};

export type ClosedTabSnapshot = {
  history: DesktopLocation[];
  historyIndex: number;
  pinned: boolean;
  closedAt: number;
};

export type TabsState = {
  tabs: TabEntry[]; // invariant: pinned tabs occupy [0..pinnedCount); length >= 1
  activeTabId: string;
  closedStack: ClosedTabSnapshot[]; // bounded to 20
};
```

- **No speculative variants:** Future `viewId` or `doc` kinds will extend `DesktopLocation` when the scoped data model's Layers 5 and 7 ship (`docs/specs/2026-12-09-scoped-data-model-design.md`, not this spec's layers); the `v: 1` envelope allows forward migration without carrying unrenderable dead variants today.
- **In-memory scroll map:** `scrollByTabId: Map<string, ScrollPosition>` lives purely in memory (captured on tab deactivation, never persisted to `localStorage`), restoring both vertical list scroll (`scroll`) and horizontal board scroll (`board`).
- **Hard cap (`MAX_TABS = 20`):** Opening a 21st tab refuses cleanly with an inline status notice (no silent LRU eviction complexity; pinned tabs are never evicted).
- **Deduplication key & scope:**
  - `dedupKey(loc)` is `issue:${loc.peekIssueId}` when `loc.kind === "team-issues" && loc.peekIssueId !== null`, `team:${loc.teamId}` when `peekIssueId === null`, and `"settings"` for settings.
  - Deduplication applies **only** to explicit navigation entry points: sidebar team clicks, global header search results, and Settings triggers. Clicking an issue card/row inside a team board or list always updates the _active_ tab's `peekIssueId` (never jumps away to another tab).
  - `Cmd/Ctrl+Click`, middle-click (`onAuxClick`, button `1`), or context menu "Duplicate tab" bypasses deduplication and opens a new tab immediately after the active tab (or right after pinned tabs if the active tab is pinned).
- **Pinned tab rules:**
  - Pinned tabs stay sorted in `[0..pinnedCount)` and render compactly on the left with no close button.
  - Clicking another team or search result while on a pinned tab **never overwrites** the pinned tab's root team/location: it focuses a matching existing tab (if any) or opens a new unpinned tab. Changing `layout` or opening/closing `peekIssueId` within the pinned team stays inside that tab.
  - Closing a pinned tab requires unpinning first (or "Unpin & close" in context menu).
- **Profile key & wipe-safe synchronous persistence:**
  - `DesktopSyncProvider` provides `DesktopProfileContext` (`{ deploymentUrl, userId, workspaceId }`) immediately upon mount — no waiting for replica rows.
  - Storage key: `rumik.desktop.tabs:v1:${encodeURIComponent(deploymentUrl)}|${encodeURIComponent(userId)}|${encodeURIComponent(workspaceId)}`.
  - Every committed reducer action persists **synchronously** (`localStorage.setItem`) — no debounce timer and **no unmount flush effect**.
  - On "Sign out and remove local data", `AccountMenu` marks the tab store disposed (`clearTabsForProfile(profileKey)` adds the profile key to a module-level `disposed` set and removes `rumik.desktop.tabs:v1:<key>` + legacy `rumik.lastTeam:<workspaceId>`) before calling `onClosed()`, guaranteeing unmount can never rewrite wiped tabs. The set lives for the page session (it is not persisted): writes for a disposed key are refused until `openTabsProfile(profile)` removes the key, which `DesktopSyncProvider` calls once when it mounts for a profile (a new sign-in). Reading tabs (`loadTabs`) never lifts it. Regular "Sign out" keeps persisted tabs on disk (matching the replica).
  - First-run migration: when no `v1` entry exists for the profile, seed one tab using `rumik.lastTeam:<workspaceId>` (or first warm team) and `rumik.desktop.view`. Corrupted JSON or invalid structure falls back safely to that single default tab.

### 3. Active-only mounting, workspace `draftMode`, & dirty-description guard (Layer 2)

- **Active-only rendering:** `DesktopShell` mounts **only** the active tab's screen (`TeamIssuesScreen` or `SettingsPage`). The legacy `[hidden]` guards in `team-issues-screen.tsx` (the `b`/`l`/`c` window keydown listeners) **stay in Layer 2**: until Layer 3 removes the `Issues | Settings` header, `app.tsx` still hides the whole signed-in subtree while the outer Settings tab shows, and without the guards `c` would open the new-issue dialog on a screen nobody sees. Layer 3 removes them together with the header, rewrites the `[hidden]` rationale comment in `app.tsx` to say that only the active desktop tab mounts a screen, and updates the "hidden, not unmounted" line in `docs/features/desktop-tauri.md`.
- **State ownership across tab switches:**
  - **Per-tab:** `teamId`, `layout`, `peekIssueId`, independent `history`/`historyIndex`, and in-memory `{ top, left }` scroll position.
  - **Workspace-wide (`DesktopShell`):** `draftMode` (lifted out of `TeamIssuesScreen` so switching tabs never silently resets Draft mode and causes a live write!).
  - **Reset on tab switch:** transient `SearchField` text and transient `writeError` alerts.
  - **Live-derived tab titles:** derived reactively from replica rows (`team.name` + `issue.key ?? "DRAFT"` when peek is open, falling back gracefully to team name or `"Unavailable"` if an issue was rejected or a team scope was revoked).
- **Render-time `ACCESS_LOST` & `moveIssue` resilience:**
  - Do **not** run background mutators rewriting inactive tabs' `teamId` or deleting `peekIssueId` (preserves `DesktopShell`'s latching invariant so teams never jump under the member's hands).
  - When a revoked or moved tab is reactivated, `TeamIssuesScreen`'s existing warm-scope checks render "You no longer have access to this team" or cleanly omit an unreachable peek without calling `openBody` on a purged scope.
- **Dirty-description guard (ships in Layer 2, before switching UI in Layer 3):**
  - Extend `DescriptionEditorView` in `packages/web-ui/src/components/rumik/description-editor-view.tsx` with two optional props (ignored by web callers):
    - `editorHandleRef?: Ref<{ isDirty(): boolean; flush(): Promise<"clean" | "saved" | "blocked"> }>`
    - `onDirtyChange?: (dirty: boolean) => void`
  - Semantics of `flush()`:
    1. If not dirty and no save in flight → returns `"clean"`.
    2. If `conflict` or (`readOnly` && dirty) → returns `"blocked"` immediately (cannot save offline or over a conflict).
    3. If `inFlight` → awaits the active save **and** any chained `again` retry promise until settled, then checks if still dirty or failed/conflicted → returns `"saved"` or `"blocked"`.
    4. Otherwise runs `save()` and returns `"saved"` or `"blocked"`.
  - `DesktopTabsProvider` exposes a `TabDirtyRegistry` where `DescriptionSection` registers its `isDirty` flag (driving the tab's dirty indicator dot) and `flush` handler.
  - Before any action that unmounts the description editor (`unmountsEditor` in `DesktopTabsProvider`): a tab switch, tab close, history back/forward, a team change, or a change of the peeked issue (clicking another card, closing the peek, a sidebar or search click that navigates the active unpinned tab). Layout-only changes keep the editor mounted and are not guarded. Hide-to-tray keeps the webview mounted, so it needs no flush and is not part of the trigger set:
    1. Call `await flush()`. If `"clean"` or `"saved"`, proceed immediately.
    2. If `"blocked"` (conflict, save error, or **offline with unsaved edits**), keep the current tab mounted so typed text stays visible, and show an inline non-destructive confirmation bar (**"Unsaved description changes — Stay / Discard & leave"**). Choosing **Discard & leave** completes the pending navigation/close; choosing **Stay** cancels it.

### 4. Root chrome, tab bar UI, `@rumik/web-ui` passthrough, & ARIA (Layer 3)

- **Root `WindowChrome` (`App.tsx`):** Always renders a fixed-height top bar above `AccountGate`. When signed out (or during splash/failure states), it renders the draggable bar plus a compact **Settings** button that toggles `SettingsPage` locally (preserving the unauthenticated Settings contract). `AccountGate` stays mounted, hidden (`hidden`) and not unmounted, while that signed-out Settings shows, so leaving Settings never resets the sign-in screen and never stops the sync engine or closes the replica. That `hidden` wrapper is the only one that remains; inside the shell, Settings is a tab. Once signed in, `DesktopShell` portals/slots the `DesktopTabBar` into `WindowChrome` and removes the legacy `Issues | Settings` starter header.
- **Shared `@rumik/web-ui` additive event props (Web unchanged):**
  - `IssueCard.onOpen?: (event?: React.MouseEvent) => void` + optional `onAuxClick`
  - `IssueRow.onOpen?: (event?: React.MouseEvent) => void` + optional `onAuxClick`
  - `SidebarItem.onClick?: (event?: React.MouseEvent) => void` + optional `onAuxClick`
  - Desktop handlers inspect `event?.metaKey || event?.ctrlKey || event?.button === 1` to open in a new tab; existing zero-arg web callbacks keep compiling and behaving identically.
- **Tab bar UX & WAI-ARIA APG compliance:**
  - `role="tablist" aria-label="Workspace tabs"`, back/forward buttons (`<` `>`), compact pinned tabs on the left, standard tabs with dirty dot indicator, `+` new tab button, and context menu (**Pin / Unpin**, **Duplicate**, **Close**, **Close others**).
  - Each unpinned tab wraps `<button role="tab" aria-selected={active} aria-controls={active ? panelId : undefined} tabIndex={active ? 0 : -1}>` next to a **sibling** `<button type="button" aria-label="Close <title>">` (never nested inside `role="tab"`; `aria-controls` set only on the active tab since inactive panels are not in the DOM).
  - Arrow Left / Right / Home / End navigate focused tabs via roving tabindex. Closing a tab moves focus deterministically to the previous tab (or next tab if index 0).

### 5. Keyboard model, modal suppression, & Tauri/macOS `Cmd+W` bridge (Layer 4)

| Action                                              | macOS                                         | Windows / Linux                                                          |
| --------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| New tab (opens active team + focuses `SearchField`) | `Cmd+T`                                       | `Ctrl+T`                                                                 |
| Close active tab / hide to tray on last             | `Cmd+W` (via macOS menu event)                | `Ctrl+W` (webview `keydown`)                                             |
| Reopen last closed tab                              | `Cmd+Shift+T`                                 | `Ctrl+Shift+T`                                                           |
| Switch to tab 1–8 / last tab                        | `Cmd+1`..`Cmd+8`, `Cmd+9`                     | `Ctrl+1`..`Ctrl+8`, `Ctrl+9`                                             |
| Next / previous tab                                 | `Cmd+Opt+→/←` & `Ctrl+Tab` / `Ctrl+Shift+Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` (avoids GNOME/Win `Ctrl+Alt+Arrows` clash) |
| Active tab history back / forward                   | `Cmd+[` / `Cmd+]`                             | `Alt+←` / `Alt+→` (`preventDefault`) & `Ctrl+[` / `Ctrl+]`               |
| Open Settings tab                                   | `Cmd+,`                                       | `Ctrl+,`                                                                 |

- **New tab target (`Cmd/Ctrl+T`):** Creates a new unpinned tab at `{ kind: "team-issues", teamId: currentTeamId ?? firstWarmTeamId, layout: "list", peekIssueId: null }` and triggers an imperative focus signal on `SearchField` (`issue-search.tsx`) so the member can immediately type to jump to any warm issue.
- **Modal / dialog suppression guard:** Before executing any tab switch, history navigation, or close action (including macOS `CloseTabRequested`), check `document.querySelector('[role="dialog"], [aria-modal="true"]') !== null`. If a modal (`NewIssueDialog`, `RejectedDrawer`, confirmation dialog) is open, suppress the tab action so typed input is never lost.
- **`Cmd/Ctrl+W` truth table:**

| Active tab | Other tabs?                                 | Action                                                             |
| ---------- | ------------------------------------------- | ------------------------------------------------------------------ |
| Unpinned   | Yes (any, pinned or not: `tabs.length > 1`) | Run dirty guard → close active tab, focus neighbor                 |
| Unpinned   | No (`tabs.length === 1`)                    | Run dirty guard → keep tab, call `hide_main_window` (tray)         |
| Pinned     | Yes (an unpinned tab exists)                | No-op (never closes a pinned tab or hides active work)             |
| Pinned     | No (only pinned tabs exist)                 | Run dirty guard → keep pinned tabs, call `hide_main_window` (tray) |

- **macOS Rust menu (`src-tauri/src/menu.rs`, `#[cfg(target_os = "macos")]`):**
  - Rebuilds the full standard macOS menu (App, File, Edit with Undo/Redo/Cut/Copy/Paste/SelectAll so clipboard stays intact, View, Window), removing `PredefinedMenuItem::close_window` from **both** File and Window submenus and adding custom `Close Tab` (`CmdOrCtrl+W`).
  - On `Close Tab`, Rust checks `window.is_visible()` and `window.is_focused()` on `main`; only if both are true does it emit typed `tauri-specta` event `CloseTabRequested`.
  - Webview registers `Ctrl+W` `keydown` **only** when `!isMac` (prevents macOS double-close).
  - Add typed command `hide_main_window` in `bindings.rs` → regenerate `src/bindings.ts`. Native red traffic light / OS close button still routes through `WindowEvent::CloseRequested` → hide to tray. Run `bun run verify:rust` on Linux and macOS.

### 6. Integrated macOS `Overlay` titlebar & cross-OS chrome (Layer 5)

- **Window config:** Add `"titleBarStyle": "Overlay"`, `"hiddenTitle": true`, and `"trafficLightPosition": { "x": 14, "y": 18 }` (tuned to v6 bar height) directly to the `main` window entry in `apps/desktop-tauri/src-tauri/tauri.conf.json` (Tauri ignores macOS-only fields on Windows/Linux, avoiding `tauri.macos.conf.json` array replacement duplication).
- **Capabilities (`apps/desktop-tauri/src-tauri/capabilities/default.json`):** Grant `"core:window:allow-start-dragging"` and `"core:window:allow-internal-toggle-maximize"` (required by Tauri 2.12 `drag.js` for double-click-to-zoom) alongside `"core:default"`.
- **Drag region & full-screen inset:** Apply `data-tauri-drag-region="deep"` on `WindowChrome` (Tauri 2.12 automatically excludes `<button>`, `role="tab"`, and focusable controls). On macOS, reserve ~78 px left padding while windowed and dynamically collapse it to `0 px` whenever `getCurrentWindow().isFullscreen()` becomes `true` (listening to window resize events). Windows and Linux render `0 px` inset under their native OS frame.
