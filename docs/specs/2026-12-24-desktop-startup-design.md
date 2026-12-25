# Desktop app startup and code splitting (`C-M5-10`)

- **Status:** proposed (2026-12-24). Code audit item: `C-M5-10` (`docs/plans/code-audit.md`, Module 5).
- **Release strategy:** `direct` — renderer bundle splitting in `apps/desktop-tauri` only; no Rust core, IPC binding, schema, or server contract changes.
- **Risk:** low — all chunks are local static files bundled into `apps/desktop-tauri/dist/`; requires keeping dictation/tray ownership in `DesktopShell` and adding a chunk error boundary.

## Result first

**Split `main.tsx` from `bootstrap.tsx` and lazy-load the five heavy screen groups inside `DesktopShell`.** Measuring the production `apps/desktop-tauri` bundle and running two throwaway local code-splitting experiments (fully reverted afterward) in Playwright WebKit 26.0 and Chromium 159 shows:

1. **Today's desktop frontend loads 3,404.40 kB raw (1,060.40 kB gzip, 1,571 modules) of JS before first paint for _both_ the main window and the menu-bar recorder panel.** `DesktopShell` statically imports every screen, and `main.tsx` statically imports `App`, `ConvexBetterAuthProvider`, and `ServerSessionProvider` at the top of the file before branching on `?window=recorder`.
2. **Accidental `main.tsx` coupling penalizes the menu-bar recorder panel by +2,443 kB (+247%).** Moving main-window startup behind `import("./app/bootstrap")` drops total JS loaded by `?window=recorder` from **3,404.40 + 26.16 = 3,430.56 kB raw (1,067.71 kB gz)** to **987.76 kB raw (313.18 kB gz, −71.2%)**, cutting recorder first app paint from **97 ms (95–98) → 42 ms (42–42) (−57%) in WebKit 26.0** and **106.9 ms (103.5–111.0) → 39.0 ms (36.3–41.4) (−64%) in Chromium 159** (Chromium JS heap **7.25 → 3.69 MB**).
3. **Lazy-loading screens inside `DesktopShell` (Experiment 1, `DesktopHomeScreen` eager) cuts total JS loaded for the main window from 3,404.40 kB → 2,150.85 kB raw (−36.8%) / 1,060.40 → 680.62 kB gzip (−35.8%)**, cutting cold first app paint of the real signed-out `SignInScreen` from **94 ms (93–102) → 67 ms (67–76) (−29%) in WebKit** and **107.5 ms (101.8–116.3) → 82.1 ms (73.4–87.4) (−24%) in Chromium**.
4. **Almost all savings come from five screen groups (not all ten screens):** `DesktopNotesScreen` (**397.44 kB**, pulls `@tanstack/ai`), `TeamIssuesScreen` (**210.88 kB**), `DesktopDocsScreen` (**155.96 kB**), `DesktopSprintsScreen` (**9.48 kB**, _must_ be lazy alongside `TeamIssuesScreen` to unlock the **78.27 kB** `react-day-picker`/`date-fns` chunk), and `DesktopSettingsTab` (**44.61 kB**). Making Notes, Docs, and Team Issues all lazy simultaneously unlocks the **280.18 kB** shared Tiptap/ProseMirror/`highlight.js` editor chunk (`description-editor-view.es`). The other six screens (`Home`, `Calendar`, `Inbox`, `Team`, `Workspace`, `MyDay`) are only **1.81–15.76 kB raw each**.
5. **Splitting `DesktopShell` itself (Experiment 2) gave an additional gain on Chromium (`82.1 → 55.0 ms`) for signed-out boot, but on WebKit `main` its range overlapped Experiment 1 (`67 (67–76)` vs `62 (62–68) ms` — not conclusive)** and adds an extra `<Suspense>` layer in front of `DesktopDictationProvider` / `RecorderPanelBridge` once signed in.
6. **Dictation and the tray stay completely unaffected** because `DesktopDictationProvider`, `RecorderPanelBridge`, `RecordingAnnouncer`, `DictationIndicator`, `useOpenNoteRequests`, `useNoteActionRequests`, and `MirrorSyncProvider` live inside `DesktopShell` (`apps/desktop-tauri/src/features/issues/desktop-shell.tsx`), never inside `DesktopNotesScreen`.

7. **In absolute terms the measured gain is small:** about 27 ms on the main window and 55 ms on the recorder panel (WebKit, Apple M5). The panel webview is created on its first open and then hidden and reused (`recorder_panel.rs`, `ensure_window` / `close`), so its load-time gain applies once per app run. Total native startup was not measured, so this does not show that a user would notice it.

## Measurements

### Machine, engines, and harness disclosure

- **Machine:** Apple M5, 24 GB RAM (`hw.memsize=25769803776`), macOS 26.6.2 (Build `25G83`, Darwin 25.6.0 arm64).
- **Runtimes:** Bun `1.4.5`, Node `v24.21.0`, Vite `7.3.1`, React `19.2.3`, `apps/desktop-tauri/vite.config.ts` (`target: "safari13"`, `minify: "esbuild"`).
- **Target vs. substitute engine:** The real macOS desktop target is **Tauri's native `WKWebView`** (and `WebView2` on Windows / `WebKitGTK` on Linux). **This benchmark did NOT run inside Tauri's `WKWebView`.** It served the real production `vite build` output over `http://127.0.0.1` (~1–2 ms local transfer) and measured **7 cold runs** (fresh `BrowserContext`, cache disabled) in:
  - **Playwright WebKit `26.0`** (`webkit-2272`, JavaScriptCore / WebCore — closest available substitute for macOS `WKWebView`, not native `WKWebView` inside Tauri; `performance.now()` rounds to 1 ms).
  - **Chromium `159.0.8154.113`** (Blink / V8 — proxy for Windows `WebView2`; includes CDP `ScriptDuration` and `JSHeapUsedSize`).
- **What "first paint" rendered in the harness:** A minimal `window.__TAURI_INTERNALS__` init script answered `settings_get` with `{ locale: "en", theme: "dark" }` and `auth_session_get` with `{ status: "ok", data: null }`, with non-routable `https://bench.invalid` Vite env URLs:
  - On `/` (`main` window): `#root` rendered the **real signed-out `SignInScreen` + `WindowChrome`** ("Sign in to Rumik / Welcome back. / Email / Password / Sign in…"), verified via DOM inspection (`data-boot` was `null`; no `BootSplash` wait because `hasSession()` was false).
  - On `/?window=recorder&frame=flush`: `#root` mounted `RecorderPanelWindow`, which renders its container awaiting either a `recorder-panel:snapshot` from the main window or the 800 ms signed-out fallback card (hence `fcpMs` is `null` in the first 100 ms; `firstAppPaintMs` marks the first painted frame after `#root` mounts `RecorderPanelWindow`).
- **Distinction between entry shim and total JS loaded before first useful paint:** In Experiment 2, `index-*.js` is a **2.11 kB** bootstrapper that immediately dynamically imports `bootstrap-*.js` + `native-window-*.js` (**1,820.76 kB total**) for `main`, or `panel-entry-*.js` + `native-window-*.js` + `recording-glyphs-*.js` (**987.76 kB total**) for `recorder`. The table below always reports **total JS loaded before first useful paint**, never the 2.11 kB shim alone.
- **Units & raw files:** Sizes are SI `kB` (`bytes / 1,000`, matching Vite CLI) with Node `zlib.gzipSync`. Raw results: [baseline](data/2026-12-24-performance/desktop-baseline.json), [experiment 1](data/2026-12-24-performance/desktop-exp1-lazy-screens.json) and [experiment 2](data/2026-12-24-performance/desktop-exp2-full-split.json). The rerun command reproduces only the baseline; the experiments were temporary edits. All throwaway edits in `apps/desktop-tauri` were reverted cleanly.
- **Exact rerun command (baseline):**

```bash
bun tools/parity-harness/bench-desktop-startup.ts --runs=7
```

### Measured bundle & startup comparison (harness, 7 cold runs each; median and min–max range)

| Variant                                                                                | Window              |    Entry-chunk JS (raw / gz) |                                                                           **Total JS loaded before first useful paint (raw / gz)** | WebKit 26.0 DCL / parse+eval\* (ms) |                    WebKit 26.0 FCP / appPaint (ms) |           Chromium 159 DCL / ScriptDuration (ms) |                       Chromium 159 FCP / appPaint (ms) | Chromium JS heap (MB) |
| -------------------------------------------------------------------------------------- | ------------------- | ---------------------------: | ---------------------------------------------------------------------------------------------------------------------------------: | ----------------------------------: | -------------------------------------------------: | -----------------------------------------------: | -----------------------------------------------------: | --------------------: |
| **Baseline** (`origin/main`)                                                           | `main`              |       3,404.40 / 1,060.40 kB |                                                                                        **3,404.40 / 1,060.40 kB** (+153.47 kB CSS) |             85 (84–89) / 81 (80–85) |                  **94 (93–102)** / **94 (93–102)** |           98.2 (95.6–99.5) / 64.62 (62.48–68.21) |            **124 (108–132)** / **107.5 (101.8–116.3)** |      8.25 (8.24–8.25) |
| **Baseline** (`origin/main`)                                                           | `recorder`          |       3,404.40 / 1,060.40 kB |                                                                               **3,430.56 / 1,067.71 kB** (`index` + `panel-entry`) |             84 (83–85) / 81 (80–82) |                               n/a / **97 (95–98)** |           97.0 (94.2–98.0) / 57.58 (56.92–58.38) |                          n/a / **106.9 (103.5–111.0)** |      7.25 (7.25–7.26) |
| **Exp 1** (lazy screens in `DesktopShell`, `Home` eager)                               | `main`              |         2,150.85 / 680.62 kB |                                                                                **2,150.85 / 680.62 kB** (`−36.8% raw / −35.8% gz`) |             61 (60–69) / 57 (57–60) |           **67 (67–76)** / **67 (67–76)** (`−29%`) |           67.8 (67.2–69.9) / 47.79 (47.17–48.45) |        **96 (92–100)** / **82.1 (73.4–87.4)** (`−24%`) |      6.54 (6.51–6.54) |
| **Exp 1**                                                                              | `recorder`          |         2,150.85 / 680.62 kB |                                                                                 **2,177.01 / 687.93 kB** (`index` + `panel-entry`) |             60 (60–61) / 57 (57–58) |                      n/a / **71 (70–72)** (`−27%`) |           66.8 (66.3–67.9) / 41.07 (40.58–41.21) |                    n/a / **74.3 (73.7–89.8)** (`−30%`) |      6.30 (6.30–6.31) |
| **Exp 2** (Exp 1 + lazy `DesktopShell` + lazy `Home` + `main.tsx` dynamic `bootstrap`) | `main` (signed out) | 2.11 / 1.08 kB _(shim only)_ | **1,820.76 / 578.78 kB** (`−46.5% raw / −45.4% gz`; signed-in `Home` adds `desktop-shell` + `home` + helpers ≈ **2,139 / 682 kB**) |                 4 (4–9) / 1 (1–1)\* | **62 (62–68)†** / **62 (62–68)†** (`−34%` vs Base) |         5.5 (4.8–6.5) / **43.23 (42.75–47.18)†** | **76 (60–80)** / **55.0 (54.3–58.5)** (`−49%` vs Base) |      6.89 (6.88–6.90) |
| **Exp 2**                                                                              | `recorder`          | 2.11 / 1.08 kB _(shim only)_ |                  **987.76 / 313.18 kB** (`−71.2% raw / −70.7% gz`: `index` + `native-window` + `panel-entry` + `recording-glyphs`) |                 4 (4–6) / 1 (1–3)\* |              n/a / **42 (42–42)** (`−57%` vs Base) | 5.5 (4.5–5.7) / **19.54 (19.36–22.47)** (`−66%`) |            n/a / **39.0 (36.3–41.4)** (`−64%` vs Base) |  **3.69 (3.68–3.69)** |

\* _In Exp 2, `DOMContentLoaded` fires right after the 2.11 kB `index.js` shim evaluates, while the dynamic `bootstrap` / `panel-entry` chunks execute asynchronously afterward — so `appPaint`, `FCP`, and Chromium `ScriptDuration` are the meaningful end-to-end startup metrics for Exp 2, not `DCL`._  
† _Overlaps Exp 1: WebKit `main` Exp 2 `62 (62–68) ms` overlaps Exp 1 `67 (67–76) ms` (not conclusive between Exp 1 and Exp 2 on WebKit `main`, though both are strictly disjoint from Baseline `94 (93–102) ms`). Chromium `ScriptDuration` Exp 2 `43.23 (42.75–47.18) ms` touches Exp 1 `47.79 (47.17–48.45) ms`._

### Exact per-screen and shared chunk contributions (measured from Exp 1 & Exp 2 Vite builds)

| Emitted chunk                                    |      Raw size |     Gzip size | Modules | Contents & coupling                                                                                                                                                             |
| ------------------------------------------------ | ------------: | ------------: | ------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native-window-*.js` (Exp 2 shared core)         |     954.37 kB |     302.39 kB |     253 | React, ReactDOM, `@base-ui/react`, StyleX runtime, core `@rumik/web-ui`, `@tauri-apps/api`, `zod`                                                                               |
| `bootstrap-*.js` (Exp 2 main-only core)          |     864.28 kB |     275.31 kB |     500 | `convex`, `better-auth`, `@rumik/sync-react`, `@rumik/application`, `@rumik/domain`, `effect`, `AccountGate`, `ServerSessionProvider`, `PreSessionScreens`, `DesktopOnboarding` |
| `notes-screen-*.js`                              | **397.44 kB** | **114.13 kB** |     128 | `DesktopNotesScreen`, `NoteAiPanel`, **`@tanstack/ai`** (608.3 kB unminified), `@cfworker/json-schema`, note audio                                                              |
| `desktop-shell-*.js` (Exp 2)                     | **294.68 kB** |  **94.75 kB** |     130 | `DesktopShell`, `NavShell`, `CommandMenu`, `DesktopDictationProvider`, `RecorderPanelBridge`, `MirrorSyncProvider` (`@rumik/markdown`)                                          |
| `description-editor-view.es-*.js` (shared async) | **280.18 kB** |  **93.79 kB** |      88 | **`@tiptap/*`**, **`prosemirror-*`**, **`lowlight` + 14 `highlight.js` grammars**, `linkifyjs` — unlocked **only** when Notes, Docs, AND Team Issues are all lazy               |
| `team-issues-screen-*.js`                        | **210.88 kB** |  **67.95 kB** |     142 | `TeamIssuesScreen`, `IssueBoard`, `IssueList`, `IssueCalendar`, `NewIssueDialog`, `IssuePeek`, `CommentsView`, `DraftBar`                                                       |
| `docs-screen-*.js`                               | **155.96 kB** |  **51.53 kB** |      74 | `DesktopDocsScreen`, `DocsPageEditor`, `DocsExplorerSidebar`, `KnowledgeBankTable`, `DocInspectorDrawer`, `DocMergeView`, `MarkdownImportDialog`                                |
| `date-picker.es-*.js` (shared async)             |  **78.27 kB** |  **23.45 kB** |     166 | **`react-day-picker`** + **`date-fns`** — unlocked **only** when BOTH `TeamIssuesScreen` AND `DesktopSprintsScreen` are lazy                                                    |
| `desktop-settings-tab-*.js`                      |  **44.61 kB** |  **13.77 kB** |      15 | `SettingsPage` + 7 settings cards (Preferences, ADE, AI providers, Shortcuts, Dictation, Mirror, Members)                                                                       |
| `panel-portal-*.js` (shared async)               |  **32.31 kB** |  **10.49 kB** |       8 | Shared Docs + Notes panel portal and offline-merge helpers                                                                                                                      |
| `panel-entry-*.js`                               |      26.16 kB |       7.31 kB |       4 | `RecorderPanelWindow` (`?window=recorder`)                                                                                                                                      |
| `desktop-home-screen-*.js` (Exp 2)               |      15.76 kB |       5.21 kB |       5 | `DesktopHomeScreen` + `HomeView`                                                                                                                                                |
| `desktop-sprints-screen-*.js`                    |       9.48 kB |       3.66 kB |       4 | `DesktopSprintsScreen` (**imports `DatePicker` — keeps 78.27 kB `date-picker` out of entry when lazy**)                                                                         |
| `desktop-calendar-screen-*.js`                   |       9.37 kB |       3.62 kB |       3 | `DesktopCalendarScreen` + `SprintCalendar`                                                                                                                                      |
| `desktop-inbox-screen-*.js`                      |       8.07 kB |       3.10 kB |       4 | `DesktopInboxScreen` + `InboxView`                                                                                                                                              |
| `desktop-team-page-*.js`                         |       7.08 kB |       2.30 kB |       2 | `DesktopTeamPage`                                                                                                                                                               |
| `desktop-workspace-page-*.js`                    |       6.40 kB |       2.54 kB |       3 | `DesktopWorkspacePage`                                                                                                                                                          |
| `my-day-screen-*.js`                             |       1.81 kB |       0.93 kB |       2 | `MyDayScreen` + `DayView`                                                                                                                                                       |

_(Plus ~16 kB of tiny shared helper chunks across the 10-screen split.)_

### Top unminified package contributors in Baseline (7,776.9 kB rendered across 1,571 modules)

`@rumik/web-ui` (1,318.7 kB, 17.0%), `@tanstack/ai` (608.3 kB, 7.8%), `react-dom` (548.2 kB, 7.0%), `@base-ui/react` (426.4 kB, 5.5%), `@rumik/sync-react` (305.9 kB, 3.9%), `zod` (254.2 kB, 3.3%), `prosemirror-view` (245.4 kB, 3.2%), `effect` (230.7 kB, 3.0%), `@tiptap/core` (220.9 kB, 2.8%), `highlight.js` (190.8 kB, 2.5%), `convex` (164.0 kB, 2.1%), `react-day-picker` (146.8 kB, 1.9%), `prosemirror-model` (122.4 kB, 1.6%), `date-fns` (117.3 kB, 1.5%), `@tauri-apps/api` (113.9 kB, 1.5%), `micromark-core-commonmark` (107.1 kB, 1.4%).

Note: `MirrorSyncProvider` (`apps/desktop-tauri/src/features/mirror/mirror-sync-provider.tsx`) statically imports `mirrorCodec` (`@rumik/markdown` + `micromark` + `mdast-util-to-markdown`, ~236 kB unminified) inside `DesktopShell` even when the local `.md` mirror is off. Deferring `mirror-ports.ts` until `mirrorRoot !== null` is a clean optional follow-up (_estimate:_ ~70 kB minified; not tested in Exp 1/2).

## Measured later: the `main.tsx` split alone

The experiments above never timed the split without lazy screens. It was measured afterwards on the implementation (branch `perf/recorder-panel-split`), 40 cold loads per build, alternating old and new, same machine and engines. The raw output was not kept.

| Window     | JS requested (raw kB) | WebKit first app paint (ms) | Chromium first app paint (ms) |
| ---------- | --------------------: | --------------------------: | ----------------------------: |
| `main`     |         3,404 → 3,396 |                    97 → 101 |                  109.6 → 89.7 |
| `recorder` |           3,431 → 988 |                     96 → 42 |                  109.2 → 41.1 |

- **Recorder:** the split alone gives the whole gain; lazy screens add nothing to it.
- **Main window:** WebKit gets about 4 ms slower (from −6 to +15 ms across shorter runs, some under heavy load), probably because it now finds its chunks only after the entry script has run.

## Options and trade-offs

**The Option B column is not a measured build.** Its `main` figures come from Experiment 1, which had no `main.tsx` split, so they leave out the extra import step above. Its `recorder` figures come from Experiment 2 and match the later measurement of the split. Time the combination before using ~67 ms as an acceptance bar.

| Aspect                                             | Option A: Do nothing       | Option B: Split `main.tsx` → `bootstrap.tsx` + lazy-load the 5 heavy screen groups (keep `Home`, `DesktopShell`, and 5 tiny screens eager) | Option C: Full split (Option B + lazy `DesktopShell`, lazy `Home`, lazy all 10 screens) |
| -------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| **Total JS before first paint — `main`**           | 3,404 kB raw / 1,060 kB gz | **~2,190 kB raw / ~695 kB gz** (`−36%`; Exp 1 measured 2,151 kB with the 5 tiny `<10 kB` screens split, which total 33 kB)                 | Signed-out: **1,821 kB / 579 kB** (`−47%`); signed-in `Home`: **~2,139 kB / ~682 kB**   |
| **Total JS before first paint — `recorder`**       | 3,431 kB raw / 1,068 kB gz | **988 kB raw / 313 kB gz (`−71%`)**                                                                                                        | **988 kB raw / 313 kB gz (`−71%`)**                                                     |
| **WebKit `appPaint` (`main` / `recorder`)**        | 94 ms / 97 ms              | **~67 ms (−29%) / 42 ms (−57%)**                                                                                                           | **62 ms† (−34%) / 42 ms (−57%)** (†overlaps Exp 1 on WebKit `main`)                     |
| **Chromium `appPaint` (`main` / `recorder`)**      | 107.5 ms / 106.9 ms        | **~82 ms (−24%) / 39 ms (−64%)**                                                                                                           | **55.0 ms (−49%) / 39.0 ms (−64%)**                                                     |
| **First-launch Home Suspense flash**               | None                       | **None** (`DesktopHomeScreen` stays eager)                                                                                                 | Extra async chunk import (~5 ms) on first launch                                        |
| **Dictation / tray / `RecorderPanelBridge` mount** | Immediate on sign-in       | **Immediate on sign-in** (`DesktopShell` stays eager)                                                                                      | Deferred by one 295 kB chunk import after `AccountGate` authenticates                   |
| **Chunk count**                                    | 2 JS chunks                | **~10 JS chunks** (only meaningful boundaries)                                                                                             | ~26 JS chunks (includes 10+ micro-chunks under 2 kB)                                    |

## Operational design details

### 1. Which screens to load on demand

- **Load on demand:**
  1. **`main.tsx` → `app/bootstrap.tsx`** (dynamic branch at boot so `?window=recorder` never loads `App`, `Convex`, `BetterAuth`, or `DesktopShell`).
  2. **`DesktopNotesScreen`** (`397.44 kB` + unlocks shared `description-editor-view` `280.18 kB`).
  3. **`TeamIssuesScreen`** (`210.88 kB` + unlocks `description-editor-view` `280.18 kB` and `date-picker` `78.27 kB`).
  4. **`DesktopDocsScreen`** (`155.96 kB` + unlocks `description-editor-view` `280.18 kB` and `panel-portal` `32.31 kB`).
  5. **`DesktopSprintsScreen`** (`9.48 kB`, required to unlock `date-picker` `78.27 kB`).
  6. **`DesktopSettingsTab`** (`44.61 kB`, grouping `SettingsPage` + the 7 settings cards in `desktop-shell.tsx`).
- **Keep eager:** `DesktopHomeScreen` (`15.76 kB`, default first-launch tab), `DesktopCalendarScreen` (`9.37 kB`), `DesktopInboxScreen` (`8.07 kB`), `DesktopTeamPage` (`7.08 kB`), `DesktopWorkspacePage` (`6.40 kB`), `MyDayScreen` (`1.81 kB`), and `DesktopShell` (`294.68 kB`, under Option B).

### 2. Preloading after first paint

Maintain a small `lazy-screens.tsx` loader registry (exporting both retryable `load*()` functions and `React.lazy` components):

- **Post-paint idle preload:** Once `DesktopShellBody` mounts and `shellLoading === false`, schedule sequential preloads of `TeamIssuesScreen` → `DesktopDocsScreen` → `DesktopNotesScreen` so the first tab switch is already warm in the module cache (**0 ms** wait).
- **WebKit compatibility:** `tauri.conf.json` targets `macOS.minimumSystemVersion: "11.0"`, whereas `requestIdleCallback` arrived in Safari/WKWebView 18.4 (macOS 15.4). Use `typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(fn, { timeout: 2000 }) : window.setTimeout(fn, 1500)` and cancel on unmount.
- **Hover / focus prefetch:** Call `void preloadArea(area)` on `onPointerEnter` / `onFocus` of Rail area buttons (`Issues`, `Docs`, `Notes`, `Settings`) and inactive tabs in `DesktopTabBar`. Human hover-to-click latency (~80–150 ms) hides a ~5–25 ms local chunk load completely.
- **Restored active tab:** When `DesktopTabsProvider` restores a persisted `tabs-storage.ts` tab whose active location is `team-issues`, `docs`, `notes`, `sprints`, or `settings`, invoke its `load*()` immediately so the chunk loads in parallel while the replica opens.

### 3. What the user sees while a screen loads

- **Delayed skeleton (`DelayedShellLoading`, 150 ms delay):** Local chunks on `tauri://localhost` typically resolve in ~5–25 ms. Rendering `ShellLoading` immediately on frame 0 causes a 1-frame skeleton flash on fast switches. Render an empty themed box inside `<Suspense>` for the first **150 ms** and show `ShellLoading` (`desktop-shell.tsx`) only if the import takes longer.
- **Portal panel slots (`docs-explorer` and `notes-list`):** While `DesktopDocsScreen` or `DesktopNotesScreen` is suspended, extend `NavShell.panel.slotPending` (`desktop-shell.tsx`) with a chunk-pending state so `AreaPanel` keeps its header instead of showing an empty panel column.

### 4. Offline behaviour

- **100% offline by design.** Production Tauri builds (`tauri.conf.json`: `"frontendDist": "../dist"`) embed every Vite chunk inside the application bundle and serve them locally over `tauri://localhost` (macOS/Linux) or `http://tauri.localhost` (Windows). Dynamic `import()` issues zero network requests, works in airplane mode, and complies with the existing CSP (`script-src 'self'`).
- **Auto-updater safety:** `src-tauri/src/updater.rs` installs updates for the **next launch** (`docs/features/desktop-tauri.md`), so chunk hashes never change underneath a running webview.

### 5. Error handling

- Wrap `<Suspense>` inside `DesktopShellBody`'s `role="tabpanel"` (`desktop-shell.tsx`) with a `ScreenChunkErrorBoundary` keyed by `${active?.tab.id}|${location?.kind}` so switching to another working tab automatically recovers.
- Each `load*()` caches its promise only on success; a rejected import clears the cache so the boundary's **Retry** button genuinely re-runs `import()`, alongside a **Reload window** fallback.
- Because the boundary lives inside `role="tabpanel"`, a chunk failure never unmounts `NavShell`, `DesktopTabBar`, `DesktopSyncProvider`, `MirrorSyncProvider`, `DesktopDictationProvider`, or `RecorderPanelBridge`.

### 6. Keeping dictation and the tray unaffected

Verified in `apps/desktop-tauri/src/features/issues/desktop-shell.tsx`:

- **Always mounted in `DesktopShell` (outside lazy `DesktopNotesScreen`):**
  - `DesktopDictationProvider` (`desktop-shell.tsx`) — owns `createTauriDictationApi()`, `DictationProvider`, continuation note creation, and Rust dictation listeners.
  - `RecorderPanelBridge` (`desktop-shell.tsx`) — owns panel snapshots (`recorder-panel:snapshot`, `hello`, `bye`) and all intents (`record voice/meeting`, `continue`, `quick note`, `add-a-line`).
  - `RecordingAnnouncer` (`desktop-shell.tsx`), `DictationIndicator` (`desktop-shell.tsx`), `useRecordAction` (`desktop-shell.tsx`), `useOpenNoteRequests` (`desktop-shell.tsx`), and `useNoteActionRequests` (`desktop-shell.tsx`).
- **Async command delivery:** Calling `recordNote`, `createNote`, `createDoc`, or `openNewIssue` (`desktop-shell.tsx`) invokes `registry?.request(...)` and navigates to the target screen. `createCommandRegistry` (`packages/web-ui/src/components/rumik/command-registry.tsx:25,34`) defaults to `wait: true` and holds pending requests for **`PENDING_MS = 5_000` ms**, firing the handler (`useCommandHandler("record-note", onRecordNote)` at `notes-screen.tsx:321`) as soon as the lazy screen resolves and mounts.
- **Rust tray (`src-tauri/src/tray.rs`) & recorder panel (`?window=recorder`):** Rust tray controls speak to Rust `DictationService` directly. Splitting `main.tsx` makes the recorder panel **57–64% faster** without changing `panel-entry.tsx` or `capabilities/recorder.json`.
- **Guardrail if Option C (lazy `DesktopShell`) is chosen:** Preload `DesktopShell` immediately when `AuthSessionStore.hasSession()` is true so `RecorderPanelBridge` never delays a tray intent toward the panel's 6-second timeout.

## Recommendation

Adopt **Option B** (`main.tsx` → `app/bootstrap.tsx` split + lazy-loading the **5 heavy screen groups** inside `DesktopShell`, plus post-paint idle/hover preloading and `ScreenChunkErrorBoundary`):

- Cuts total JS loaded before first paint by **−36% on the main window** (**−1,250 kB raw / −380 kB gz**, WebKit **94 → ~67 ms**, taken from Experiment 1 and not timed together with the split) and **−71% on the recorder panel** (**−2,443 kB raw / −755 kB gz**, WebKit **97 → 42 ms**, Chromium **106.9 → 39.0 ms**).
- Keeps `DesktopShell`, `DesktopHomeScreen`, dictation, tray bridge, and tiny screens eager — zero extra `<Suspense>` overhead on Home launch or dictation readiness, and avoids Option C's inconclusive WebKit `main` delta (`67` vs `62 ms` overlapping ranges).

## Proposed PR-sized steps

| PR    | Scope                                                                                                                                                                                                                                                                                                                                                               | Files                                                                                                                                                                                                  | Tests & verification                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Split `main.tsx` so `?window=recorder` never loads the main app** — move `bootstrap()` to `src/app/bootstrap.tsx` and dynamically import it in `src/main.tsx`                                                                                                                                                                                                     | `apps/desktop-tauri/src/main.tsx`, `apps/desktop-tauri/src/app/bootstrap.tsx` (new)                                                                                                                    | `bun run --cwd apps/desktop-tauri build` (verify entry shim < 10 kB and `panel-entry` drops `bootstrap` deps); re-run `bun tools/parity-harness/bench-desktop-startup.ts`; `bun run test:desktop-tauri` & `bun run verify`                                                                                                                                                                                                  |
| **2** | **Lazy-load the 5 heavy screen groups + error boundary + 150 ms delayed fallback** — add `lazy-screens.tsx` (retryable loaders, `ScreenChunkErrorBoundary`, `DelayedShellLoading`), extract `desktop-settings-tab.tsx`, wire `DesktopNotesScreen`, `TeamIssuesScreen`, `DesktopDocsScreen`, `DesktopSprintsScreen`, and `DesktopSettingsTab` in `desktop-shell.tsx` | `apps/desktop-tauri/src/features/issues/lazy-screens.tsx` (new), `apps/desktop-tauri/src/features/settings/desktop-settings-tab.tsx` (new), `apps/desktop-tauri/src/features/issues/desktop-shell.tsx` | Unit tests in `apps/desktop-tauri/src/features/issues/__tests__/`: (a) rejected chunk caught by `ScreenChunkErrorBoundary` and recovered via Retry; (b) `record-note`, `new-note`, `new-doc`, `new-issue` still fire after async screen mount via `CommandRegistry`; (c) `DesktopDictationProvider` and `RecorderPanelBridge` stay mounted before `DesktopNotesScreen` loads; `bench-desktop-startup.ts` & `bun run verify` |
| **3** | **Idle + hover + restored-tab preloading** — post-paint idle preload (`requestIdleCallback` with `setTimeout` fallback for macOS < 15.4 `WKWebView`), Rail/tab hover prefetch, and early preload for restored active tab                                                                                                                                            | `apps/desktop-tauri/src/features/issues/lazy-screens.tsx`, `apps/desktop-tauri/src/features/issues/desktop-shell.tsx`, `apps/desktop-tauri/src/features/tabs/desktop-tab-bar.tsx`                      | Unit test verifying `setTimeout` fallback when `requestIdleCallback` is absent and cleanup on unmount; `bun run test:desktop-tauri` & `bun run verify`                                                                                                                                                                                                                                                                      |

## Open questions for the owner

1. **Option B vs. Option C (`DesktopShell` eager vs. lazy)?** Splitting `DesktopShell` was not conclusively faster on WebKit signed-out boot (`62 (62–68) ms` vs `67 (67–76) ms`) but did cut Chromium signed-out `appPaint` (`82.1 → 55.0 ms`). Is Option B preferred for simplicity and immediate dictation/tray mount, or do you want Option C for Windows/WebView2 signed-out launches too?
2. **Defer `MirrorSyncProvider`'s `@rumik/markdown` codec (~236 kB unminified) when mirror is disabled?** Worth a small PR 4 to dynamically import `mirror-ports.ts` only when `mirrorRoot !== null`?
3. **CI bundle-size budget?** Should `verify` or `ci-desktop-tauri.yml` enforce a raw JS ceiling (e.g., main initial JS ≤ 2,300 kB, recorder total JS ≤ 1,100 kB) so a future static import cannot silently pull `@tanstack/ai` or Tiptap back into the entry bundle?

## What was not verified

- **Native Tauri webviews (`WKWebView` inside a packaged macOS `.app`, `WebView2` on Windows, `WebKitGTK` on Linux):** Measurements used Playwright WebKit `26.0` and Chromium `159` over `http://127.0.0.1` with a stubbed `__TAURI_INTERNALS__`, not real Tauri IPC, Rust startup, OS keychain `auth_session_get`, or SQLite replica opening.
- **Signed-in warm-tab cold launch timing:** The harness rendered the real signed-out `SignInScreen` (and `RecorderPanelWindow`); signed-in `Home` total JS (`~2,139 kB raw / ~682 kB gz`) is summed from emitted Vite chunks, not timed against a live SQLite replica + Convex session.
- **On-demand chunk switch latency on slow disks / older Intel Macs:** Not timed separately.
- **Throwaway experiment cleanup:** All temporary edits to `apps/desktop-tauri` were reverted with `git checkout -- apps/desktop-tauri` and verified clean; no product file differs from `origin/main`.
