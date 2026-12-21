# Centralized Shortcuts Catalog (`@rumik/domain/shortcuts`) — Architecture & Contract Design

- **Status:** shipped (2026-12-21) — implemented in [PR #265](https://github.com/niway-dev/rumik-workspace/pull/265) on top of `origin/main` (`19d7b01e`); surviving decisions folded into the feature docs and `docs/architecture.md`.
- **Target baseline:** started from `origin/main` (`c24272fe`, post-[PR #258: Make C create a new issue directly](https://github.com/niway-dev/rumik-workspace/pull/258)) and shipped rebased on `19d7b01e`, which includes `goInbox` (`G B`, Go to Inbox), desktop `newNote` (`Cmd/Ctrl+Shift+N`) and the desktop onboarding `goHome` lesson.
- **Companion execution plan:** [2026-12-21-centralized-shortcuts-catalog-execution-plan.md](2026-12-21-centralized-shortcuts-catalog-execution-plan.md)
- **Prior art in this workspace:** `kaipu-record-monorepo` (`packages/domain/src/constants/shortcuts.ts` + `packages/i18n/src/__tests__/shortcut-copy.test.ts` + `apps/kaipu-record/src/shared/types/shortcut-defaults.test.ts`).
- **Release strategy:** `direct` — pure internal centralization and refactor; **zero key bindings or runtime behaviors change**.
- **Risk:** low–medium — touches keyboard event matching across web and desktop, mitigated by preserving every existing binding, conflict check, DOM guard, and adding parity/regression tests.
- **Lifecycle:** Ephemeral design spec. Shipped in PR #265; surviving decisions folded into `docs/features/web-ui-and-tokens.md`, `docs/features/desktop-tauri.md`, `docs/features/notes.md`, and cross-cutting invariants into `docs/architecture.md`.

---

## 1. One-minute summary & problem statement

When [PR #258](https://github.com/niway-dev/rumik-workspace/pull/258) changed one shortcut (`C` → direct create issue, web New menu → `N`), **35 files** had to be edited across `packages/web-ui`, `packages/i18n`, `apps/fullstack-fn-and-convex`, and `apps/desktop-tauri` — even though [`packages/web-ui/src/lib/shortcuts/definitions.ts`](../../packages/web-ui/src/lib/shortcuts/definitions.ts) already claimed:

> _"Changing a key is a change here, never in a screen."_

That invariant failed in practice for four structural reasons:

1. **Wrong package and wrong data shape.** The table lives inside `@rumik/web-ui` (a React/StyleX component library) as an array (`SHORTCUTS = defineShortcuts([...])`), while [`packages/domain/src/constants/index.ts`](../../packages/domain/src/constants/index.ts) is an empty placeholder. Pure or non-UI packages (`@rumik/sync-react`, `@rumik/i18n`, CLI, marketing web) cannot import from `@rumik/web-ui` without dragging React/StyleX/Tiptap or violating dependency boundaries. Because it is an array instead of a keyed `as const` object, callers cannot access `SHORTCUT_CATALOG.createIssue` directly with full literal type inference.
2. **Duplicate key matchers outside the registry.** Screens and utilities still hardcode `event.key === "c"`, `"n"`, `"/"`, `"b"`, `"l"`, `"j"`, `"k"`, `"\\"`, `"Enter"`, `"Escape"`, `"."`, and the entire 12-shortcut desktop `shortcutFor()` ladder instead of querying the catalog.
3. **Hardcoded keycaps and prose copy.** `HomeScreen`, `DesktopHomeScreen`, `GettingStarted`, `TeamIssuesView` (`CoachMark`), and `branch-copy.ts` embed literal strings (`["C"]`, `[MOD_KEY, "K"]`, `"C, ⌘K, / and G then I"`, `"Press C to create an issue."`, `"Ctrl/⌘ Shift ."`) instead of deriving keys and labels from the catalog. Meanwhile `definitions.ts` holds untranslated English strings disconnected from `@rumik/i18n`.
4. **Disconnected OS-global Quick Notes shortcuts.** [`apps/desktop-tauri/src-tauri/src/shortcuts.rs`](../../apps/desktop-tauri/src-tauri/src/shortcuts.rs) defines the 3 OS-global Quick Notes actions (`newNote`, `toggleRecord`, `openNotes`) and their macOS/other defaults in Rust, while their UI labels live in `packages/i18n/messages/*.json` with no shared domain contract or cross-layer parity test.

**Goal:** Establish a single, pure, zero-React, zero-Zod `as const` catalog in **`@rumik/domain/shortcuts`** (also re-exported from `@rumik/domain/constants`) that holds **every shortcut's identity, command link, scope, bindings (per app & OS), display surfaces, copy, and i18n key**, plus pure conflict detection, formatting, and event matching. Re-wire `@rumik/web-ui`, `@rumik/sync-react`, `apps/fullstack-fn-and-convex`, `apps/desktop-tauri`, and `@rumik/i18n` so that **changing a shortcut's key or wording happens in one object and propagates automatically everywhere**.

---

## 2. Complete leak audit on `origin/main` (`c24272fe`)

Every known location where shortcut keys, matchers, or copy are duplicated outside a single source of truth:

| #   | File (on `origin/main` `c24272fe`)                                                               | What is duplicated / hardcoded                                                                                                                                            | Target replacement                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `packages/web-ui/src/lib/shortcuts/definitions.ts`                                               | Array-based `SHORTCUTS`, English-only copy, trapped inside UI package                                                                                                     | Move canonical `as const` object (`SHORTCUT_CATALOG`) to `@rumik/domain/shortcuts`; keep thin compatibility re-export in `@rumik/web-ui`                                     |
| 2   | `packages/web-ui/src/components/rumik/command-registry.tsx` (`isCreateIssueKey`, `isNewMenuKey`) | Hardcodes `"c"` and `"n"` in `isBareShortcutKey(event, "c" \| "n")`                                                                                                       | Delegate to `matchesShortcut("createIssue", event, { app: "web", os: currentOs() })` + `isShortcutSuppressed`                                                                |
| 3   | `packages/sync-react/src/branch-copy.ts` (`COPY_BRANCH_SHORTCUT_LABEL`, `isCopyBranchShortcut`)  | Hardcodes `"Ctrl/⌘ Shift ."` and `code === "Period" \|\| key === "." \|\| key === ">"`                                                                                    | Derive label & event matching from `@rumik/domain/shortcuts` (`SHORTCUT_CATALOG.copyBranch` + `matchesShortcut`)                                                             |
| 4   | `apps/desktop-tauri/src/features/tabs/shortcuts.ts` (`shortcutFor`)                              | Hand-coded 30-line `if` ladder duplicating 12 desktop shortcuts (`t`, `Shift+T`, `w`, `1-8`, `9`, `Ctrl+Tab`, `Cmd+Alt+Arrows`, `Cmd+[`/`]`, `Alt+Arrows`, `,`, `n`, `k`) | Replace body of `shortcutFor` with a thin mapper over `matchSingleKeyShortcut(event, { app: "desktop", os })` from `@rumik/domain/shortcuts`                                 |
| 5   | `apps/fullstack-fn-and-convex/src/components/command-menu/workspace-commands.tsx`                | Hand-codes `Cmd/Ctrl+K` check alongside `isCreateIssueKey` and `isNewMenuKey`                                                                                             | Match `"commandMenu"`, `"createIssue"`, `"newMenu"` via catalog matcher                                                                                                      |
| 6   | `apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx`                            | Hand-codes `Cmd/Ctrl+\` for `docs-sidebar-toggle` (`event.key !== "\\"`)                                                                                                  | Match `"docsSidebarToggle"` via catalog matcher                                                                                                                              |
| 7   | `apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx`                             | Hand-codes `/`, `j`, `k`, `Escape` in `onKeyDownRef`; hardcodes `CoachMark` title `"Press C to create an issue."`                                                         | Match `"searchIssues"`, `"peekNext"`, `"peekPrevious"`, `"close"`, `"copyBranch"` via catalog; derive `C` keycap/text from `shortcutKeys("createIssue", "web", currentOs())` |
| 8   | `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`                                  | Hand-codes `b`, `l`, `j`, `k` in `window.addEventListener("keydown", ...)`                                                                                                | Match `"layoutBoard"`, `"layoutList"`, `"peekNext"`, `"peekPrevious"` via catalog matcher                                                                                    |
| 9   | `apps/fullstack-fn-and-convex/src/components/home/home-screen.tsx`                               | Hardcodes `keys={{ createIssue: ["C"], search: [MOD_KEY, "K"] }}`                                                                                                         | Derive from `shortcutKeys("createIssue", "web", os)` and `shortcutKeys("commandMenu", "web", os)`                                                                            |
| 10  | `apps/desktop-tauri/src/features/home/desktop-home-screen.tsx`                                   | Hardcodes `keys={{ createIssue: ["C"], search: [MOD_KEY(), "K"] }}`                                                                                                       | Derive from `shortcutKeys("createIssue", "desktop", os)` and `shortcutKeys("commandMenu", "desktop", os)`                                                                    |
| 11  | `apps/fullstack-fn-and-convex/src/components/home/getting-started.tsx`                           | Hardcodes `"C, ⌘K, / and G then I"` and `"Press C to create an issue..."`                                                                                                 | Format lesson key list and `createIssue` key dynamically from `@rumik/domain/shortcuts`                                                                                      |
| 12  | `apps/fullstack-fn-and-convex/src/components/onboarding/flow-model.ts`                           | Hardcodes `shortcutOf()` (`k`, `c`, `/`, `g`→`i`) and manually maps 4 lesson entries                                                                                      | Derive `SHORTCUTS` from `lessonShortcuts("web", "mac")` and `shortcutOf()` from catalog matcher (with `anyMod: true` so both Cmd and Ctrl pass the practice pad)             |
| 13  | `packages/web-ui/src/components/rumik/new-issue-dialog.tsx`                                      | Hand-codes `event.key === "Enter" && (event.metaKey \|\| event.ctrlKey)`                                                                                                  | Delegate to `matchesShortcut("submit", event, { app, os, anyMod: true })` (or `currentOs()`)                                                                                 |
| 14  | `packages/web-ui/src/components/rumik/issue-peek/issue-peek.tsx`                                 | Hand-codes `event.key === "Escape"`                                                                                                                                       | Delegate to `matchesShortcut("close", event, ...)`                                                                                                                           |
| 15  | `packages/i18n/messages/{en,es}.json` + missing parity guard                                     | In-app shortcut labels are not in i18n catalogs; no test guards `{key}` placeholders or global shortcut parity                                                            | Add `shortcuts.inApp.*` keys in `en.json` & `es.json` + add `packages/i18n/src/__tests__/shortcut-copy.test.ts`                                                              |
| 16  | `apps/desktop-tauri/src-tauri/src/shortcuts.rs`                                                  | Defaults (`Cmd+Ctrl+N`, `Ctrl+Alt+D`, `Ctrl+Alt+N`, `Alt+Shift+D`, `openNotes: null`) and `rumik://notes/*` URLs live only in Rust                                        | Mirror in `GLOBAL_SHORTCUT_CATALOG` inside `@rumik/domain/shortcuts` and pin against `shortcuts.rs` with a unit test (Kaipu pattern)                                         |

**Explicitly NOT part of the app-wide shortcut catalog (leave alone):**

- Local widget ARIA navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Tab`/`Space`/`Enter` inside listboxes, menus, tab bars, resize handles, calendar grids, TipTap/ProseMirror rich-text editor commands, and `apps/web/src/pages/blog/index.astro` blog search box). Those are widget accessibility mechanics, not workspace shortcuts.

---

## 3. Architecture decisions

| #   | Decision                                                                                                                                                                                                              | Why                                                                                                                                                                                                                                                                                                                                                                      | Reopen when                                                                                                        | Lands in                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| 1   | **Canonical shortcuts live in `@rumik/domain/shortcuts` (and re-exported from `@rumik/domain/constants`), completely free of React, DOM, and Zod.**                                                                   | Every package in the monorepo (`web-ui`, `sync-react`, `i18n` tests, `cli`, `apps/web`, `apps/fullstack-fn-and-convex`, `apps/desktop-tauri`) can import it without circular dependencies or bundle bloat (same rationale as `@rumik/domain/views/calendar` and Kaipu's `@kaipu/domain/constants`).                                                                      | Never; domain stays pure.                                                                                          | `docs/architecture.md`, `docs/features/web-ui-and-tokens.md` |
| 2   | **Use a keyed `const` object `SHORTCUT_CATALOG = { ... } as const satisfies Record<string, ShortcutSpec>`** alongside an ordered key list `SHORTCUT_ORDER` (or object insertion order preserved via `SHORTCUT_LIST`). | Direct property lookup (`SHORTCUT_CATALOG.createIssue`) gives instant autocomplete, compile-time literal narrowing, and O(1) access without runtime `.find()` throws, while keeping an explicit deterministic order for the command menu.                                                                                                                                | Never.                                                                                                             | `docs/features/web-ui-and-tokens.md`                         |
| 3   | **Each catalog entry carries identity, command link, scope, bindings, display surfaces, English default copy, and `i18nKey` pointer.**                                                                                | Keeps all metadata for one shortcut in one place so adding/editing a shortcut updates bindings, command menu, onboarding lesson, tooltips, and i18n parity checks together. `@rumik/domain` never imports `use-intl`; it stores the dotted `i18nKey` string and English fallback, and `@rumik/i18n` tests assert every `i18nKey` exists in both `en.json` and `es.json`. | If Rumik stops shipping English fallback copy in domain (e.g., all web-ui components become strictly i18n-driven). | `docs/features/web-ui-and-tokens.md`, `docs/architecture.md` |
| 4   | **Pure event matching lives in `@rumik/domain/shortcuts`; DOM suppression (`isShortcutSuppressed`, `document.querySelector`) stays in `@rumik/web-ui/src/lib/shortcuts/guard.ts`.**                                   | Keeps `@rumik/domain` runnable in Node/Bun/Vitest without jsdom and usable by `@rumik/sync-react` (`branch-copy.ts`), while `@rumik/web-ui`'s `createShortcutMatcher` composes the pure domain matcher with the DOM guard.                                                                                                                                               | Never.                                                                                                             | `docs/features/web-ui-and-tokens.md`                         |
| 5   | **Preserve `id` strings (`"create-issue"`, `"go-home"`, etc.) and `@rumik/web-ui` re-exports during migration.**                                                                                                      | Minimizes churn in tests and call sites (`handlers["go-home"]`, `shortcutById("create-issue")`), while letting new code access `SHORTCUT_CATALOG.createIssue` directly by camelCase key or kebab-case `id`. Both `ShortcutKey` (`"createIssue"`) and `ShortcutId` (`"create-issue"`) are accepted by lookup helpers.                                                     | Once all callers use `ShortcutKey` or `ShortcutId` uniformly, if one alias becomes unused.                         | `docs/features/web-ui-and-tokens.md`                         |
| 6   | **Mirror the 3 Tauri OS-global Quick Notes shortcuts in `GLOBAL_SHORTCUT_CATALOG` inside `@rumik/domain/shortcuts` and pin them to `apps/desktop-tauri/src-tauri/src/shortcuts.rs` via a test.**                      | Mirrors Kaipu's `DEFAULT_ACCELERATORS` + `shortcut-defaults.test.ts` pattern: Rust still owns OS registration (`tauri-plugin-global-shortcut`), while TypeScript apps, Settings UI, docs, and `i18n` tests share one typed definition that cannot silently drift from Rust.                                                                                              | If Rust reads defaults from a generated JSON artifact shared at build time.                                        | `docs/features/notes.md`, `docs/features/desktop-tauri.md`   |
| 7   | **Zero behavior or key-binding changes in this refactor.**                                                                                                                                                            | Separating structural centralization from key-binding changes keeps the diff auditable, prevents regressions on macOS `Cmd+W` / `G C` vs `C` / `Period` layout matching, and lets existing tests serve as a strict behavioral oracle.                                                                                                                                    | Future shortcut changes will be single-object edits in `catalog.ts`.                                               | `docs/features/web-ui-and-tokens.md`                         |

---

## 4. Exact TypeScript data model & public API (`packages/domain/src/shortcuts/`)

### 4.1 Module layout

```text
packages/domain/src/shortcuts/
  types.ts          # All pure types (ShortcutApp, ShortcutOs, Binding, ShortcutSpec, GlobalShortcutSpec, etc.)
  catalog.ts        # SHORTCUT_CATALOG (as const), SHORTCUT_LIST, SHORTCUT_BY_ID, assertNoConflicts on load
  global.ts         # GLOBAL_SHORTCUT_CATALOG (as const) for the 3 Tauri OS-global Quick Notes actions
  conflicts.ts      # expandKey, signaturesOf, findShortcutConflicts, assertNoConflicts
  format.ts         # osOfPlatform, bindingKeys, formatKeys, shortcutKeys, shortcutKeysLabel, menuShortcuts, lessonShortcuts
  matcher.ts        # KeyEventLike, matchesKeyBinding, matchesShortcut, matchSingleKeyShortcut, createPureShortcutMatcher
  index.ts          # Barrel export (zod-free, DOM-free, React-free)
  __tests__/
    catalog.test.ts
    conflicts.test.ts
    matcher.test.ts
    global.test.ts
```

`packages/domain/src/constants/index.ts` re-exports everything from `../shortcuts` (so both `@rumik/domain/shortcuts` and `@rumik/domain/constants` work, matching the user's expectation and Kaipu's convention).

### 4.2 Exact types (`packages/domain/src/shortcuts/types.ts`)

```ts
/** Apps that execute in-app keyboard shortcuts. */
export type ShortcutApp = "web" | "desktop";

/** Operating system family affecting modifier keys (`mac` = Cmd/⌥, `other` = Ctrl/Alt). */
export type ShortcutOs = "mac" | "other";

/** Logical area / ownership bucket for documentation, filtering, and grouping. */
export type ShortcutScope =
  | "global"
  | "navigation"
  | "tabs"
  | "issues"
  | "docs"
  | "dialog";

/** Commands exposed by `@rumik/web-ui`'s CommandRegistry when a shortcut invokes one. */
export type ShortcutCommandId =
  | "new-issue"
  | "new-doc"
  | "new-note"
  | "record-note"
  | "search-docs";

/**
 * Single key press binding.
 * - `key`: lowercase `KeyboardEvent.key` for letters/symbols, named keys (`"Enter"`, `"Escape"`,
 *   `"Tab"`, `"ArrowLeft"`, `"ArrowRight"`), or a digit range (`"1-8"`).
 * - `codes`: optional physical `KeyboardEvent.code` fallbacks (e.g. `["Period"]` for `copyBranch`
 *   on shifted layouts where `.` produces `>`).
 * - `aliases`: optional extra `KeyboardEvent.key` aliases (e.g. `[">"]` for `copyBranch`).
 * - Without `mod`, `ctrl`, or `alt`, `shift` is ignored (typing a capital letter or `/` on
 *   layouts where `/` requires Shift). With any modifier, `shift` must match strictly.
 */
export type KeyBinding = {
  readonly type: "key";
  readonly key: string;
  readonly mod?: true;
  readonly ctrl?: true;
  readonly alt?: true;
  readonly shift?: true;
  readonly codes?: readonly string[];
  readonly aliases?: readonly string[];
};

/** Multi-key sequence typed in order, e.g. `G` then `I`. */
export type SequenceBinding = {
  readonly type: "sequence";
  readonly keys: readonly string[];
};

export type Binding = KeyBinding | SequenceBinding;

export type BindingRow = {
  /** Omit to apply to both `"web"` and `"desktop"`. */
  readonly apps?: readonly ShortcutApp[];
  /** Omit to apply to both `"mac"` and `"other"`. */
  readonly os?: ShortcutOs;
  readonly binding: Binding;
  /**
   * True when the OS/native menu owns the shortcut (macOS `Cmd+W`).
   * Listed in menus and checked for conflicts, never matched by the webview.
   */
  readonly native?: true;
};

export type ShortcutSpec = {
  /** Stable kebab-case identifier (e.g. `"create-issue"`). */
  readonly id: string;
  /** Logical grouping for docs/help/grouping. */
  readonly scope: ShortcutScope;
  /** Optional link to `CommandRegistry`'s `CommandId`. */
  readonly commandId?: ShortcutCommandId;
  /** Default English label (command menu, reference lists). */
  readonly label: string;
  /** Per-app label override when the same action lists different items per app. */
  readonly labels?: Readonly<Partial<Record<ShortcutApp, string>>>;
  /** One-line description of what the shortcut does. */
  readonly description: string;
  /** Onboarding keyboard lesson wording (when included in onboarding). */
  readonly lesson?: string;
  /** Onboarding lesson short id (for persisted onboarding progress compatibility). */
  readonly lessonId?: "create" | "command" | "search" | "issues" | "home";
  /** Dotted key inside `@rumik/i18n` `messages/*.json` (`shortcuts.inApp.<key>`). */
  readonly i18nKey: string;
  /** Apps whose Command Menu lists this shortcut. */
  readonly menu?: readonly ShortcutApp[];
  /** Default bindings per app and OS. */
  readonly rows: readonly BindingRow[];
};

/** Pure structural subset of `KeyboardEvent` (no DOM globals required). */
export type KeyEventLike = {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
};

/** OS-global Quick Notes shortcut specification (mirrored with Rust `src-tauri/src/shortcuts.rs`). */
export type GlobalShortcutSpec = {
  readonly action: "newNote" | "toggleRecord" | "openNotes";
  readonly deepLink: `rumik://notes/${string}`;
  readonly defaultAccelerator: Readonly<Record<ShortcutOs, string | null>>;
  readonly label: string;
  readonly description: string;
  readonly i18nKey: `shortcuts.actions.${"newNote" | "toggleRecord" | "openNotes"}`;
};
```

### 4.3 Canonical `SHORTCUT_CATALOG` (`packages/domain/src/shortcuts/catalog.ts`)

Every single one of the **30 in-app shortcuts** (the original 28 on `c24272fe`, plus `goInbox` added by Inbox on `9c924c84`, plus `newNote` added on `19d7b01e`), in exact Command Menu display order, stored in a single `const` object `as const satisfies Record<string, ShortcutSpec>`:

| Object key (`ShortcutKey`) | `id` (`ShortcutId`)     | `scope`        | `commandId`   | `menu`       | `lessonId`  | Default bindings (web / desktop)                                  |
| -------------------------- | ----------------------- | -------------- | ------------- | ------------ | ----------- | ----------------------------------------------------------------- |
| `commandMenu`              | `"command-menu"`        | `"global"`     | —             | web, desktop | `"command"` | Everywhere: `Mod+K`                                               |
| `createIssue`              | `"create-issue"`        | `"issues"`     | `"new-issue"` | web, desktop | `"create"`  | Everywhere: `C`                                                   |
| `newMenu`                  | `"new-menu"`            | `"global"`     | —             | web, desktop | —           | Web: `N`; Desktop: `Mod+N`                                        |
| `newNote`                  | `"new-note"`            | `"global"`     | —             | desktop      | —           | Desktop: `Mod+Shift+N`                                            |
| `searchIssues`             | `"search-issues"`       | `"issues"`     | —             | web          | `"search"`  | Web: `/`                                                          |
| `goHome`                   | `"go-home"`             | `"navigation"` | —             | web, desktop | `"home"`    | Everywhere: `G H`                                                 |
| `goInbox`                  | `"go-inbox"`            | `"navigation"` | —             | web, desktop | —           | Everywhere: `G B`                                                 |
| `goIssues`                 | `"go-issues"`           | `"navigation"` | —             | web, desktop | `"issues"`  | Everywhere: `G I`                                                 |
| `goDocs`                   | `"go-docs"`             | `"navigation"` | —             | web, desktop | —           | Everywhere: `G D`                                                 |
| `goNotes`                  | `"go-notes"`            | `"navigation"` | —             | web, desktop | —           | Everywhere: `G N`                                                 |
| `goCalendar`               | `"go-calendar"`         | `"navigation"` | —             | web, desktop | —           | Everywhere: `G C`                                                 |
| `goSettings`               | `"go-settings"`         | `"navigation"` | —             | web, desktop | —           | Everywhere: `G S`                                                 |
| `tabNew`                   | `"tab-new"`             | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+T`                                                  |
| `tabReopen`                | `"tab-reopen"`          | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+Shift+T`                                            |
| `tabClose`                 | `"tab-close"`           | `"tabs"`       | —             | desktop      | —           | Desktop mac: `Mod+W` (`native: true`); Desktop other: `Mod+W`     |
| `tabSwitch`                | `"tab-switch"`          | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+1-8`                                                |
| `tabLast`                  | `"tab-last"`            | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+9`                                                  |
| `tabNext`                  | `"tab-next"`            | `"tabs"`       | —             | desktop      | —           | Desktop: `Ctrl+Tab`; Desktop mac: `Mod+Alt+ArrowRight`            |
| `tabPrevious`              | `"tab-previous"`        | `"tabs"`       | —             | desktop      | —           | Desktop: `Ctrl+Shift+Tab`; Desktop mac: `Mod+Alt+ArrowLeft`       |
| `historyBack`              | `"history-back"`        | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+[`; Desktop other: `Alt+ArrowLeft`                  |
| `historyForward`           | `"history-forward"`     | `"tabs"`       | —             | desktop      | —           | Desktop: `Mod+]`; Desktop other: `Alt+ArrowRight`                 |
| `settings`                 | `"settings"`            | `"global"`     | —             | desktop      | —           | Desktop: `Mod+,`                                                  |
| `layoutBoard`              | `"layout-board"`        | `"issues"`     | —             | desktop      | —           | Desktop: `B`                                                      |
| `layoutList`               | `"layout-list"`         | `"issues"`     | —             | desktop      | —           | Desktop: `L`                                                      |
| `peekNext`                 | `"peek-next"`           | `"issues"`     | —             | —            | —           | Everywhere: `J`                                                   |
| `peekPrevious`             | `"peek-previous"`       | `"issues"`     | —             | —            | —           | Everywhere: `K`                                                   |
| `submit`                   | `"submit"`              | `"dialog"`     | —             | web, desktop | —           | Everywhere: `Mod+Enter`                                           |
| `copyBranch`               | `"copy-branch"`         | `"issues"`     | —             | web          | —           | Everywhere: `Mod+Shift+.` (`codes: ["Period"]`, `aliases: [">"]`) |
| `docsSidebarToggle`        | `"docs-sidebar-toggle"` | `"docs"`       | —             | web          | —           | Web: `Mod+\`                                                      |
| `close`                    | `"close"`               | `"dialog"`     | —             | web, desktop | —           | Everywhere: `Escape`                                              |

Derived exports from `catalog.ts`:

- `export const SHORTCUT_CATALOG = { ... } as const satisfies Record<string, ShortcutSpec>;`
- `export type ShortcutKey = keyof typeof SHORTCUT_CATALOG;`
- `export type ShortcutId = (typeof SHORTCUT_CATALOG)[ShortcutKey]["id"];`
- `export type ShortcutRef = ShortcutKey | ShortcutId;`
- `export const SHORTCUT_LIST: readonly ShortcutSpec[] = Object.values(SHORTCUT_CATALOG);`
- `export const SHORTCUTS = SHORTCUT_LIST;` (backward-compatible alias)
- `assertNoConflicts(SHORTCUT_LIST);` runs at module load time (fail fast on any conflict or duplicate id).
- `export function resolveShortcut(ref: ShortcutRef): ShortcutSpec` — resolves either camelCase key (`"createIssue"`) or kebab-case id (`"create-issue"`).

### 4.4 Canonical `GLOBAL_SHORTCUT_CATALOG` (`packages/domain/src/shortcuts/global.ts`)

Mirrors `apps/desktop-tauri/src-tauri/src/shortcuts.rs`:

```ts
export const GLOBAL_SHORTCUT_CATALOG = {
  newNote: {
    action: "newNote",
    deepLink: "rumik://notes/new",
    defaultAccelerator: { mac: "Cmd+Ctrl+N", other: "Ctrl+Alt+N" },
    label: "New quick note",
    description: "Opens a blank private note from any app.",
    i18nKey: "shortcuts.actions.newNote",
  },
  toggleRecord: {
    action: "toggleRecord",
    deepLink: "rumik://notes/record",
    defaultAccelerator: { mac: "Ctrl+Alt+D", other: "Alt+Shift+D" },
    label: "Start or stop dictation",
    description: "Starts recording into a note, or stops the active recording.",
    i18nKey: "shortcuts.actions.toggleRecord",
  },
  openNotes: {
    action: "openNotes",
    deepLink: "rumik://notes/open",
    defaultAccelerator: { mac: null, other: null },
    label: "Open Notes",
    description: "Brings Rumik to your private notes list.",
    i18nKey: "shortcuts.actions.openNotes",
  },
} as const satisfies Record<string, GlobalShortcutSpec>;

export type GlobalShortcutKey = keyof typeof GLOBAL_SHORTCUT_CATALOG;
export const GLOBAL_SHORTCUT_ACTIONS = Object.keys(GLOBAL_SHORTCUT_CATALOG) as readonly GlobalShortcutKey[];
```

### 4.5 Pure helpers exported from `@rumik/domain/shortcuts`

- **Lookup & metadata:** `resolveShortcut(ref)`, `shortcutById(ref)`, `rowsFor(spec, app, os)`, `lessonLabel(ref)`
- **Formatting:**
  - `osOfPlatform(platform: string): ShortcutOs`
  - `bindingKeys(binding: Binding, os: ShortcutOs): string[]`
  - `shortcutKeys(ref: ShortcutRef, app: ShortcutApp, os: ShortcutOs): string[] | null`
  - `formatShortcutKeys(keys: readonly string[], options?: { sequenceSeparator?: string }): string` — e.g. `["⌘", "K"] → "⌘K"`, `["Ctrl", "K"] → "Ctrl+K"`, `["G", "I"] → "G then I"` (when `sequenceSeparator: " then "`) or `"G I"` (default).
  - `shortcutKeysLabel(ref: ShortcutRef, app: ShortcutApp, os: ShortcutOs, options?: { sequenceSeparator?: string }): string | null`
  - `shortcutCrossOsLabel(ref: ShortcutRef, app: ShortcutApp): string | null` — for OS-neutral tooltips like `"Ctrl/⌘ Shift ."` when no OS is resolved.
  - `menuShortcuts(app: ShortcutApp, os: ShortcutOs, translate?: (spec: ShortcutSpec) => string): ShortcutListItem[]` — optional `translate` callback lets apps localize via `@rumik/i18n` while keeping English default when omitted!
  - `lessonShortcuts(app: ShortcutApp, os: ShortcutOs): readonly { id: NonNullable<ShortcutSpec["lessonId"]>; shortcutId: ShortcutId; keys: string[]; label: string }[]`
- **Matching (pure, DOM-free):**
  - `matchesKeyBinding(binding: KeyBinding, event: KeyEventLike, os: ShortcutOs, options?: { anyMod?: boolean }): boolean`
    - Handles `codes` (`event.code`) and `aliases` (`event.key`) for `copyBranch` (`Period`, `.`, `>`).
    - When `anyMod: true`, accepts either `metaKey` OR `ctrlKey` for `mod: true` (needed for onboarding practice pad, `copyBranch`, and `new-issue-dialog` `Cmd/Ctrl+Enter`).
  - `matchesShortcut(ref: ShortcutRef, event: KeyEventLike, options: { app: ShortcutApp; os: ShortcutOs; anyMod?: boolean; includeNative?: boolean }): boolean`
  - `matchSingleKeyShortcut(event: KeyEventLike, options: { app: ShortcutApp; os: ShortcutOs; only?: readonly ShortcutRef[]; anyMod?: boolean }): ShortcutId | null`
    - Used by `apps/desktop-tauri/src/features/tabs/shortcuts.ts` (`shortcutFor`) so tab shortcuts are read straight from `SHORTCUT_CATALOG`!
  - `createPureShortcutMatcher(options)` — stateful chord/single-key matcher with an optional `isSuppressed(event, bare) => boolean` callback injected by `@rumik/web-ui`.
- **Conflict checking:** `expandKey`, `signaturesOf`, `findShortcutConflicts`, `assertNoConflicts`.

---

## 5. Package & app boundary map

```text
@rumik/domain/shortcuts  (pure TS, ZERO React/DOM/Zod)
  ├── re-exported by @rumik/domain/constants
  ├── imported by @rumik/web-ui/src/lib/shortcuts/*
  │     └── adds DOM guard (guard.ts), currentOs(), createShortcutMatcher() with DOM suppression
  │     └── re-exports SHORTCUT_CATALOG, SHORTCUTS, helpers for existing web-ui consumers
  │     └── command-registry.tsx (isCreateIssueKey / isNewMenuKey delegate to matchesShortcut)
  │     └── new-issue-dialog.tsx (submit), issue-peek.tsx (close)
  ├── imported by @rumik/sync-react/src/branch-copy.ts
  │     └── derives COPY_BRANCH_SHORTCUT_LABEL + isCopyBranchShortcut from SHORTCUT_CATALOG.copyBranch
  ├── imported by @rumik/i18n (devDependency)
  │     └── packages/i18n/src/__tests__/shortcut-copy.test.ts (en/es parity + keycap checks)
  ├── imported by apps/fullstack-fn-and-convex
  │     └── workspace-commands, workspace-shell, team-issues, home-screen, getting-started, onboarding/flow-model
  └── imported by apps/desktop-tauri
        └── tabs/shortcuts.ts (shortcutFor), team-issues-screen, desktop-home-screen, desktop-shell,
            settings/shortcuts-model.ts, + Rust parity test against src-tauri/src/shortcuts.rs
```

Dependency rule verification (`CLAUDE.md`):

- `domain` imports **zero** workspace packages and **zero** DOM/React/Zod dependencies in `src/shortcuts/*`.
- `web-ui` already depends on `@rumik/domain: "workspace:*"` (verified on `origin/main`).
- `sync-react` already depends on `@rumik/domain: "workspace:*"`.
- `i18n` adds `@rumik/domain: "workspace:*"` to `devDependencies` only (zero runtime dependency added).

---

## 6. Acceptance criteria

- **AC1 (`@rumik/domain/shortcuts` single source of truth):** `SHORTCUT_CATALOG` (`as const satisfies Record<string, ShortcutSpec>`) and `GLOBAL_SHORTCUT_CATALOG` exist in `packages/domain/src/shortcuts/`, exported via `@rumik/domain/shortcuts` and `@rumik/domain/constants`, completely free of Zod, React, and DOM APIs, and `assertNoConflicts(SHORTCUT_LIST)` passes on import.
- **AC2 (Zero duplicate key matchers in `web-ui` and `sync-react`):** `isCreateIssueKey`, `isNewMenuKey`, `isCopyBranchShortcut`, `COPY_BRANCH_SHORTCUT_LABEL`, `new-issue-dialog.tsx` (`submit`), and `issue-peek.tsx` (`close`) derive keys and matching directly from `SHORTCUT_CATALOG` — zero hardcoded key letters/symbols (`"c"`, `"n"`, `"."`, `">"`, `"Ctrl/⌘ Shift ."`).
- **AC3 (Zero duplicate key matchers in web app):** `workspace-commands.tsx` (`Cmd/Ctrl+K`), `workspace-shell.tsx` (`Cmd/Ctrl+\`), `team-issues.tsx` (`/`, `j`, `k`, `Escape`), and `onboarding/flow-model.ts` (`shortcutOf`) all match via `@rumik/domain/shortcuts` / `@rumik/web-ui` matcher helpers.
- **AC4 (Zero duplicate key matchers in desktop app):** `apps/desktop-tauri/src/features/tabs/shortcuts.ts` (`shortcutFor`) and `team-issues-screen.tsx` (`b`, `l`, `j`, `k`) derive matching from `SHORTCUT_CATALOG`. macOS `Cmd+W` remains `native: true` (webview returns `null`).
- **AC5 (Zero hardcoded keycaps or shortcut prose in migrated screens):** `home-screen.tsx`, `desktop-home-screen.tsx`, `getting-started.tsx`, and `team-issues.tsx` (`CoachMark`) read displayed keys from `shortcutKeys(...)` / `shortcutKeysLabel(...)` instead of literal `["C"]`, `[MOD_KEY, "K"]`, or `"Press C..."`.
- **AC6 (`@rumik/i18n` coverage and parity guard):** `packages/i18n/messages/en.json` and `es.json` define `shortcuts.inApp.<key>.label` (and `.webLabel` / `.desktopLabel` / `.lesson` where applicable) for every entry in `SHORTCUT_CATALOG`; `packages/i18n/src/__tests__/shortcut-copy.test.ts` fails if any catalog entry lacks an `en`/`es` key, if any `shortcuts.actions.*` global entry drifts from `GLOBAL_SHORTCUT_CATALOG`, or if any `{key}` template is dropped.
- **AC7 (Rust OS-global parity test):** A Vitest test in `apps/desktop-tauri` reads `apps/desktop-tauri/src-tauri/src/shortcuts.rs` and asserts that every action, `rumik://notes/*` deep link, and default macOS/other accelerator matches `GLOBAL_SHORTCUT_CATALOG`.
- **AC8 (Behavior unchanged):** Every existing shortcut test across `packages/web-ui`, `packages/sync-react`, `apps/fullstack-fn-and-convex`, and `apps/desktop-tauri` passes with identical user-facing key behavior (including `G C` vs `C`, `Cmd+W` on macOS, `Period`/`>` on `copy-branch`, `Cmd/Ctrl+Enter` in dialogs).
- **AC9 (Docs & full verification):** `docs/features/web-ui-and-tokens.md`, `docs/features/desktop-tauri.md`, `docs/features/notes.md`, and `docs/architecture.md` record the decision in place, and root `bun run verify` passes with exit code `0`.

## 7. Out of scope

- Changing any existing key binding (e.g. changing `N`, `C`, `G` chords, or tab keys).
- Adding user-customizable in-app keybindings or a UI to rebind in-app shortcuts.
- Refactoring local ARIA widget keyboard handlers (listboxes, menus, resize handles, TipTap editor keymaps, Astro blog search).
- Translating unrelated non-shortcut English copy in screens that are not yet i18n-wired (only the shortcut catalog strings and parity guards are in scope).
