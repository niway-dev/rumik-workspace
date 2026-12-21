# DeepSeek-Ready Execution Plan: Centralized Shortcuts Catalog (`@rumik/domain/shortcuts`)

- **Date:** 2026-12-21
- **Status:** executed (2026-12-21) — implemented in [PR #265](https://github.com/niway-dev/rumik-workspace/pull/265) on top of `origin/main` (`19d7b01e`).
- **Design spec:** [2026-12-21-centralized-shortcuts-catalog-design.md](2026-12-21-centralized-shortcuts-catalog-design.md)
- **Target baseline:** started from `origin/main` (`c24272fe`, post-PR #258) and shipped rebased on `19d7b01e`, which includes `goInbox` (`G B`, Go to Inbox), desktop `newNote` (`Cmd/Ctrl+Shift+N`) and the desktop onboarding `goHome` lesson.
- **Target audience:** Autonomous coding agent (**DeepSeek**) executing one atomic Unit at a time without architectural guesswork.

---

## 0. Mandatory Pre-Flight & Repo Guardrails (Read Before Unit 1)

### Unit 0 — Branch & Baseline Check

1. **Always branch from up-to-date `origin/main` (`c24272fe` or newer).** Verify before editing anything:
   ```bash
   git fetch origin
   git checkout -b refactor/centralized-shortcuts-catalog origin/main
   git log -n 3 --oneline
   ```
   Confirm commit `c24272fe` (`Make C create a new issue directly (#258)`) is an ancestor of `HEAD`.
2. **Baseline check (optional quick sanity):**
   ```bash
   bun --cwd packages/web-ui test -- src/lib/shortcuts/
   ```

### Non-Negotiable Rules (Violating Any of These Breaks CI or Behavior)

1. **DO NOT change any existing key binding or user-visible shortcut behavior.** Every key that worked before must fire on the exact same key press, with the exact same guards (`isTypingTarget`, `isDialogOpen`, `data-shortcut-capture`, `data-shortcut-block`, `event.repeat`).
2. **Strict Hexagonal imports (`CLAUDE.md`):**
   - `packages/domain/src/shortcuts/*` MUST import **ZERO** workspace packages, **ZERO** `zod`, **ZERO** `react`, and **ZERO** DOM globals (`window`, `document`, `navigator`, `KeyboardEvent` runtime values). Use the pure `KeyEventLike` type instead.
   - `packages/web-ui` may import from `@rumik/domain/shortcuts`.
   - `packages/sync-react` may import from `@rumik/domain/shortcuts`.
   - `packages/i18n` may import from `@rumik/domain/shortcuts` **only inside `src/__tests__/`** (add `"@rumik/domain": "workspace:*"` to `devDependencies`, NOT `dependencies`).
3. **Subpath export parity in `packages/domain`:**
   Whenever adding `./shortcuts`, update **ALL THREE** places identically:
   - `packages/domain/tsdown.config.ts` → `entry.shortcuts = "src/shortcuts/index.ts"`
   - `packages/domain/package.json` → `exports["./shortcuts"] = "./src/shortcuts/index.ts"`
   - `packages/domain/package.json` → `publishConfig.exports["./shortcuts"] = "./dist/shortcuts.mjs"`
4. **Build workspace packages before type-checking:**
   After editing `@rumik/domain` or `@rumik/web-ui`, run:
   ```bash
   bun run build --filter='@rumik/domain' --filter='@rumik/web-ui' --filter='@rumik/sync-react'
   ```
   before running `check-types` or app tests.
5. **Formatting & linting:** This repo uses `oxlint` and `oxfmt` (checked by `bun run verify`). Never disable rules or leave unused imports.
6. **One definition of green:** Root `bun run verify` MUST pass with exit code `0` at the end of Unit 6 (and targeted tests must pass after every Unit).

### Critical Edge Cases You MUST Preserve

Read all 6 carefully — these are subtle bugs that break real users if overlooked:

- **Edge case A — macOS `Cmd+W` (`tabClose`):** On desktop macOS, `tabClose` has `native: true` because Tauri's native macOS menu handles `Cmd+W` via `CloseTabRequested`. `matchSingleKeyShortcut` and `createPureShortcutMatcher` MUST skip rows where `row.native === true` unless `includeNative: true` is explicitly passed. Otherwise pressing `Cmd+W` on macOS closes **two** tabs at once.
- **Edge case B — `G C` chord vs bare `C` (`createIssue`):** `goCalendar` is the sequence `["g", "c"]` and `createIssue` is bare `"c"`. On web, `useAreaChords` listens in the **capture phase** (`window.addEventListener("keydown", onKey, true)`) and calls `event.preventDefault()` when `G C` completes, before `WorkspaceCommandMenu`'s bubble listener sees `C`. On desktop, `useDesktopAreaChords` registers both `"create-issue"` and `"go-calendar"` in the same matcher, which checks the pending `G` chord **before** single-key bindings. **Keep both mechanisms intact.**
- **Edge case C — `copyBranch` physical key (`Period` / `.` / `>`):** On many keyboards `Shift+.` produces `event.key === ">"`, while on some non-US layouts `event.key === "."` or `event.code === "Period"`. In `SHORTCUT_CATALOG.copyBranch`, set `codes: ["Period"]` and `aliases: [">"]`, and make `keyMatches()` check `binding.codes?.includes(event.code)` and `binding.aliases?.includes(event.key)` (and keep `anyMod: true` in `isCopyBranchShortcut` so existing tests passing either `metaKey` or `ctrlKey` on any platform stay green).
- **Edge case D — `tabSwitch` digit range (`"1-8"`):** `tabSwitch` uses `key: "1-8"`. `shortcutFor` in `apps/desktop-tauri/src/features/tabs/shortcuts.ts` must return `{ type: "switch", index: Number(event.key) - 1 }` when `matchSingleKeyShortcut` returns `"tab-switch"`.
- **Edge case E — `commandMenu` (`Cmd/Ctrl+K`) inside itself:** Pressing `Cmd/Ctrl+K` while the Command Menu dialog is open toggles it **closed**. Only a _different_ dialog (`otherDialogOpen`) blocks it. Do not replace `otherDialogOpen` with `isDialogOpen` for `commandMenu`.
- **Edge case F — `submit` (`Cmd/Ctrl+Enter`) in `new-issue-dialog.tsx`:** Fires in the **capture phase** inside inputs/editors inside a dialog. Do NOT run the bare-key typing/dialog suppression guard on `submit`; check `!event.nativeEvent.isComposing` and `matchesShortcut("submit", event.nativeEvent, { app: "web", os: currentOs(), anyMod: true })`.

---

## Execution Roadmap Overview

| Unit       | Scope                                                                                                                         | Depends On | Primary Packages / Apps        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------ |
| **Unit 1** | Create `@rumik/domain/shortcuts` (`as const` catalog, global catalog, conflict checker, formatter, pure matcher) + unit tests | Unit 0     | `packages/domain`              |
| **Unit 2** | Re-wire `@rumik/web-ui` shortcuts adapter, `command-registry.tsx`, `new-issue-dialog.tsx`, `issue-peek.tsx`                   | Unit 1     | `packages/web-ui`              |
| **Unit 3** | Re-wire `@rumik/sync-react` (`branch-copy.ts`) to read `SHORTCUT_CATALOG.copyBranch`                                          | Unit 1     | `packages/sync-react`          |
| **Unit 4** | Migrate web app matchers, keycaps, and shortcut copy (`apps/fullstack-fn-and-convex`)                                         | Units 2, 3 | `apps/fullstack-fn-and-convex` |
| **Unit 5** | Migrate desktop app matchers, keycaps, and add Rust `shortcuts.rs` parity test (`apps/desktop-tauri`)                         | Units 2, 3 | `apps/desktop-tauri`           |
| **Unit 6** | Add `@rumik/i18n` catalog keys + `shortcut-copy.test.ts` parity guard + update feature docs + full `bun run verify`           | Units 4, 5 | `packages/i18n`, `docs/`       |

---

## Unit 1 — Create `@rumik/domain/shortcuts` (Pure Single Source of Truth)

### Goal

Move the shortcut catalog, conflict detector, key formatter, pure matcher, and OS-global shortcut contract into `packages/domain/src/shortcuts/` with a keyed `as const` object (`SHORTCUT_CATALOG`) and re-export from `packages/domain/src/constants/index.ts`.

### Files to create

1. `packages/domain/src/shortcuts/types.ts`
2. `packages/domain/src/shortcuts/conflicts.ts`
3. `packages/domain/src/shortcuts/catalog.ts`
4. `packages/domain/src/shortcuts/global.ts`
5. `packages/domain/src/shortcuts/format.ts`
6. `packages/domain/src/shortcuts/matcher.ts`
7. `packages/domain/src/shortcuts/index.ts`
8. `packages/domain/src/shortcuts/__tests__/catalog.test.ts`
9. `packages/domain/src/shortcuts/__tests__/conflicts.test.ts`
10. `packages/domain/src/shortcuts/__tests__/matcher.test.ts`

### Files to edit

1. `packages/domain/src/constants/index.ts` — replace placeholder comment with `export * from "../shortcuts";`
2. `packages/domain/tsdown.config.ts` — add `shortcuts: "src/shortcuts/index.ts"` to `entry`
3. `packages/domain/package.json` — add `"./shortcuts": "./src/shortcuts/index.ts"` to `exports` and `"./shortcuts": "./dist/shortcuts.mjs"` to `publishConfig.exports`

### Exact implementation specification

#### 1. `packages/domain/src/shortcuts/types.ts`

Implement the exact types from [Section 4.2 of the Design Spec](2026-12-21-centralized-shortcuts-catalog-design.md#42-exact-types-packagesdomainsrcshortcutstypests). Also export compatibility type aliases:

```ts
/** Backward-compatible alias for `ShortcutSpec`. */
export type ShortcutDefinition = ShortcutSpec;
/** Command menu row shape. */
export type ShortcutListItem = { label: string; keys: string[] };
```

#### 2. `packages/domain/src/shortcuts/conflicts.ts`

Port the exact conflict-detection logic from `packages/web-ui/src/lib/shortcuts/conflicts.ts`:

- `APPS = ["web", "desktop"] as const`
- `OSES = ["mac", "other"] as const`
- `expandKey(key: string): string[]` (expands `"1-8"` → `["1","2","3","4","5","6","7","8"]`)
- `signaturesOf(binding: Binding, os: ShortcutOs): string[]`
- `findShortcutConflicts(table: readonly ShortcutSpec[]): ShortcutConflict[]` (checks duplicate key signatures AND sequence first-key vs bare-key clashes like `G` vs `G I`)
- `assertNoConflicts(table: readonly ShortcutSpec[]): void` (also checks duplicate `id` AND duplicate `i18nKey`)

#### 3. `packages/domain/src/shortcuts/catalog.ts`

Define helper builders:

```ts
const key = (
  keyName: string,
  extra: Omit<KeyBinding, "type" | "key"> = {},
): KeyBinding => ({ type: "key", key: keyName, ...extra });

const MOD = { mod: true } as const;
const MOD_SHIFT = { mod: true, shift: true } as const;
const WEB = ["web"] as const;
const DESKTOP = ["desktop"] as const;
const BOTH = ["web", "desktop"] as const;
const chord = (...keys: readonly string[]): SequenceBinding => ({ type: "sequence", keys });
const everywhere = (binding: Binding): BindingRow => ({ binding });
const onWeb = (binding: Binding, extra: Omit<BindingRow, "apps" | "binding"> = {}): BindingRow => ({
  apps: WEB,
  binding,
  ...extra,
});
const onDesktop = (
  binding: Binding,
  extra: Omit<BindingRow, "apps" | "binding"> = {},
): BindingRow => ({
  apps: DESKTOP,
  binding,
  ...extra,
});
```

Define `SHORTCUT_CATALOG` as a keyed `const` object containing all **30** entries (including `goInbox`, added by Inbox on `9c924c84`, and `newNote`, added on `19d7b01e`) from [Section 4.3 of the Design Spec](2026-12-21-centralized-shortcuts-catalog-design.md#43-canonical-shortcut_catalog-packagesdomainsrcshortcutscatalogts) in exact Command Menu order. Double-check every single entry's exact strings against `packages/web-ui/src/lib/shortcuts/definitions.ts` on `origin/main` (`c24272fe`) plus `goInbox` from `9c924c84` and `newNote` from `19d7b01e`:

- `commandMenu`: `id: "command-menu"`, `scope: "global"`, `label: "Command menu"`, `description: "Open or close the command menu"`, `lesson: "Open the command menu"`, `lessonId: "command"`, `i18nKey: "shortcuts.inApp.commandMenu"`, `menu: BOTH`, `rows: [everywhere(key("k", MOD))]`
- `createIssue`: `id: "create-issue"`, `scope: "issues"`, `commandId: "new-issue"`, `label: "Create issue"`, `description: "Open the New issue composer directly"`, `lesson: "Create a new issue"`, `lessonId: "create"`, `i18nKey: "shortcuts.inApp.createIssue"`, `menu: BOTH`, `rows: [everywhere(key("c"))]`
- `newMenu`: `id: "new-menu"`, `scope: "global"`, `label: "New menu"`, `labels: { web: "New (Issue, Doc, Note)", desktop: "New (Issue, Doc, Note, Record a meeting)" }`, `description: "Open the rail New menu"`, `lesson: "Open the New menu"`, `i18nKey: "shortcuts.inApp.newMenu"`, `menu: BOTH`, `rows: [onWeb(key("n")), onDesktop(key("n", MOD))]`
- `newNote`: `id: "new-note"`, `scope: "global"`, `label: "New note"`, `description: "Create a private note from any desktop screen"`, `i18nKey: "shortcuts.inApp.newNote"`, `menu: DESKTOP`, `rows: [onDesktop(key("n", MOD_SHIFT))]`
- `searchIssues`: `id: "search-issues"`, `scope: "issues"`, `label: "Search issues (on a team's issues)"`, `description: "Focus the local issue search input"`, `lesson: "Search everything, locally"`, `lessonId: "search"`, `i18nKey: "shortcuts.inApp.searchIssues"`, `menu: WEB`, `rows: [onWeb(key("/"))]`
- `goHome` (`"go-home"`, `lesson: "Go to Home"`, `lessonId: "home"`, `chord("g", "h")`), `goInbox` (`"go-inbox"`, `chord("g", "b")`), `goIssues` (`"go-issues"`, `chord("g", "i")`, `lesson: "Go to Issues"`, `lessonId: "issues"`), `goDocs` (`"go-docs"`, `chord("g", "d")`), `goNotes` (`"go-notes"`, `chord("g", "n")`, `menu: BOTH`, `rows: [everywhere(chord("g", "n"))]`), `goCalendar` (`"go-calendar"`, `chord("g", "c")`), `goSettings` (`"go-settings"`, `chord("g", "s")`)
- `tabNew`, `tabReopen`, `tabClose` (macOS `native: true` + other), `tabSwitch` (`1-8`), `tabLast` (`9`), `tabNext`, `tabPrevious`, `historyBack`, `historyForward`, `settings`
- `layoutBoard` (`b`), `layoutList` (`l`), `peekNext` (`j`), `peekPrevious` (`k`), `submit` (`Mod+Enter`), `copyBranch` (`Mod+Shift+.` with `codes: ["Period"]`, `aliases: [">"]`), `docsSidebarToggle` (`Mod+\`), `close` (`Escape`).

Export:

```ts
export type ShortcutKey = keyof typeof SHORTCUT_CATALOG;
export type ShortcutId = (typeof SHORTCUT_CATALOG)[ShortcutKey]["id"];
export type ShortcutRef = ShortcutKey | ShortcutId;

export const SHORTCUT_KEYS = Object.keys(SHORTCUT_CATALOG) as readonly ShortcutKey[];
export const SHORTCUT_LIST: readonly ShortcutSpec[] = Object.values(SHORTCUT_CATALOG);
export const SHORTCUTS = SHORTCUT_LIST;

assertNoConflicts(SHORTCUT_LIST);

const BY_ID = new Map<string, ShortcutSpec>(SHORTCUT_LIST.map((spec) => [spec.id, spec]));

export function resolveShortcut(ref: ShortcutRef): ShortcutSpec {
  if (Object.prototype.hasOwnProperty.call(SHORTCUT_CATALOG, ref)) {
    return SHORTCUT_CATALOG[ref as ShortcutKey];
  }
  const found = BY_ID.get(ref);
  if (found !== undefined) return found;
  throw new Error(`Unknown shortcut "${String(ref)}"`);
}

export const shortcutById = resolveShortcut;
```

#### 4. `packages/domain/src/shortcuts/global.ts`

Implement `GLOBAL_SHORTCUT_CATALOG`, `GlobalShortcutKey`, and `GLOBAL_SHORTCUT_ACTIONS` exactly as specified in [Section 4.4 of the Design Spec](2026-12-21-centralized-shortcuts-catalog-design.md#44-canonical-global_shortcut_catalog-packagesdomainsrcshortcutsglobalts).

#### 5. `packages/domain/src/shortcuts/format.ts`

Implement:

- `osOfPlatform(platform: string): ShortcutOs`
- `rowsFor(spec: ShortcutSpec, app: ShortcutApp, os: ShortcutOs): BindingRow[]`
- `bindingKeys(binding: Binding, os: ShortcutOs): string[]` (keep identical `KEY_NAMES`: `Enter → "↵"`, `Escape → "Esc"`, `ArrowLeft → "←"`, `ArrowRight → "→"`, `ArrowUp → "↑"`, `ArrowDown → "↓"`, single-char uppercase)
- `shortcutKeys(ref: ShortcutRef, app: ShortcutApp, os: ShortcutOs): string[] | null`
- `formatShortcutKeys(keys: readonly string[], options?: { type?: Binding["type"]; os?: ShortcutOs; sequenceSeparator?: string }): string`
  - For sequence (`type === "sequence"`): joins with `options.sequenceSeparator ?? " "` (e.g. `["G", "I"]` → `"G I"`, or `"G then I"` when `sequenceSeparator: " then "`).
  - For key press: on macOS joins with `""` when first key is a glyph (`⌘`, `⌥`, `⇧`) (e.g. `["⌘", "K"]` → `"⌘K"`), otherwise `"+"` (e.g. `["Ctrl", "K"]` → `"Ctrl+K"`).
- `shortcutKeysLabel(ref: ShortcutRef, app: ShortcutApp, os: ShortcutOs, options?: { sequenceSeparator?: string }): string | null`
- `shortcutCrossOsLabel(ref: ShortcutRef, app: ShortcutApp): string | null`
  - For a `mod` binding (e.g. `copyBranch`: `Mod+Shift+.`), returns `"Ctrl/⌘ Shift ."` (preserving exact tooltip readability across OSes).
- `menuShortcuts(app: ShortcutApp, os: ShortcutOs, resolveLabel?: (spec: ShortcutSpec, app: ShortcutApp) => string): ShortcutListItem[]`
  - Default label is `spec.labels?.[app] ?? spec.label`.
- `lessonLabel(ref: ShortcutRef): string`
- `lessonShortcuts(app: ShortcutApp, os: ShortcutOs): readonly { id: NonNullable<ShortcutSpec["lessonId"]>; shortcutId: ShortcutId; keys: string[]; label: string }[]`
  - Returns the 4 onboarding lesson entries in canonical order: `createIssue` (`"create"`), `commandMenu` (`"command"`), `searchIssues` (`"search"`), `goIssues` (`"issues"`).

#### 6. `packages/domain/src/shortcuts/matcher.ts`

Implement:

- `SEQUENCE_TIMEOUT_MS = 1_500`
- `isBareKeyBinding(binding: KeyBinding): boolean` (`!binding.mod && !binding.ctrl && !binding.alt`)
- `matchesKeyBinding(binding: KeyBinding, event: KeyEventLike, os: ShortcutOs, options?: { anyMod?: boolean }): boolean`
  - When `options?.anyMod === true` and `binding.mod === true`: require `(event.metaKey || event.ctrlKey)` and `!(binding.ctrl && !event.ctrlKey)` (instead of strict OS-only meta vs ctrl).
  - Otherwise match `metaKey` / `ctrlKey` strictly for `os`.
  - Match `altKey` strictly; for non-bare bindings match `shiftKey` strictly.
  - Key match:
    1. If `binding.codes !== undefined && event.code !== undefined && binding.codes.includes(event.code)` → `true`
    2. If `binding.aliases !== undefined && binding.aliases.includes(event.key)` → `true`
    3. Otherwise compare `expandKey(binding.key)` against `event.key.length === 1 ? event.key.toLowerCase() : event.key`.
- `matchesShortcut(ref: ShortcutRef, event: KeyEventLike, options: { app: ShortcutApp; os: ShortcutOs; anyMod?: boolean; includeNative?: boolean }): boolean`
  - Skips `row.native === true` unless `options.includeNative === true`.
  - Skips sequence rows (single-key match only).
- `matchSingleKeyShortcut(event: KeyEventLike, options: { app: ShortcutApp; os: ShortcutOs; only?: readonly ShortcutRef[]; anyMod?: boolean }): ShortcutId | null`
  - Iterates over `only` (resolved via `resolveShortcut`) or `SHORTCUT_LIST`, returns the first matching non-native single-key `spec.id`, or `null`.
- `createPureShortcutMatcher(options: { app: ShortcutApp; os: ShortcutOs; table?: readonly ShortcutSpec[]; now?: () => number; isSuppressed?: (event: KeyEventLike, bare: boolean) => boolean }): PureShortcutMatcher`
  - Exact same chord-first semantics as current `packages/web-ui/src/lib/shortcuts/matcher.ts` (skips modifier-only keys, resolves pending chord before bare keys, checks `event.repeat` on bare keys, calls `isSuppressed(event, bare)`).

### Tests to write (Unit 1)

- `packages/domain/src/shortcuts/__tests__/catalog.test.ts`:
  - All 30 entries exist in `SHORTCUT_CATALOG`, exact `SHORTCUT_LIST` order matches the pre-refactor table plus `goInbox` and `newNote`.
  - `resolveShortcut` works for both camelCase key (`"createIssue"`) and kebab-case id (`"create-issue"`), throws on unknown id.
  - `menuShortcuts("web", "mac")`, `menuShortcuts("desktop", "mac")`, `menuShortcuts("desktop", "other")` match exact lists.
  - `lessonShortcuts("web", "mac")` returns `create` (`C`), `command` (`⌘ K`), `search` (`/`), `issues` (`G I`).
  - `shortcutCrossOsLabel("copyBranch", "web")` returns `"Ctrl/⌘ Shift ."`.
  - `GLOBAL_SHORTCUT_CATALOG` has all 3 actions with unique `deepLink`s and non-empty mac/other defaults for `newNote` and `toggleRecord`.
- `packages/domain/src/shortcuts/__tests__/conflicts.test.ts`:
  - `findShortcutConflicts(SHORTCUT_LIST)` is `[]`.
  - Detects duplicate keys, sequence vs bare-key first-letter clashes (`G` vs `G I`), duplicate `id`, duplicate `i18nKey`.
- `packages/domain/src/shortcuts/__tests__/matcher.test.ts`:
  - `matchesShortcut` for `createIssue`, `newMenu` (web vs desktop), `tabClose` (mac native skipped vs other matched), `copyBranch` (`.` / `>` / `code: "Period"`, both `metaKey` and `ctrlKey` with `anyMod: true`), `tabSwitch` (`1`..`8`, rejects `0` and `9`).
  - `createPureShortcutMatcher` chord timeout (`SEQUENCE_TIMEOUT_MS`), `G C` precedence over bare `C`, `isSuppressed` callback, `reset()`.

### Verification (Unit 1)

```bash
bun --cwd packages/domain test -- src/shortcuts/
bun --cwd packages/domain run build
bun --cwd packages/domain run check-types
bun --cwd packages/domain run lint
```

### Done when (Unit 1)

`@rumik/domain/shortcuts` and `@rumik/domain/constants` build, type-check, lint, and pass all unit tests with zero Zod/DOM/React imports.

---

## Unit 2 — Re-wire `@rumik/web-ui` as a Thin DOM/React Adapter

### Goal

Remove duplicated shortcut definitions and hardcoded key checks from `packages/web-ui`, delegating all definitions/matching/formatting to `@rumik/domain/shortcuts` while keeping DOM guards (`guard.ts`) and React components intact.

### Files to edit / delete

1. **Delete** `packages/web-ui/src/lib/shortcuts/definitions.ts` and `packages/web-ui/src/lib/shortcuts/conflicts.ts` (moved to `@rumik/domain/shortcuts`).
2. **Edit** `packages/web-ui/src/lib/shortcuts/types.ts` — re-export all types from `@rumik/domain/shortcuts` (keeps any internal relative imports working).
3. **Edit** `packages/web-ui/src/lib/shortcuts/registry.ts`:
   - Re-export `SHORTCUT_CATALOG`, `SHORTCUT_KEYS`, `SHORTCUT_LIST`, `SHORTCUTS`, `GLOBAL_SHORTCUT_CATALOG`, `GLOBAL_SHORTCUT_ACTIONS`, `assertNoConflicts`, `findShortcutConflicts`, `osOfPlatform`, `rowsFor`, `resolveShortcut`, `shortcutById`, `bindingKeys`, `formatShortcutKeys`, `shortcutKeys`, `shortcutKeysLabel`, `shortcutCrossOsLabel`, `menuShortcuts`, `lessonLabel`, `lessonShortcuts`, `matchesKeyBinding`, `matchesShortcut`, `matchSingleKeyShortcut`, and all shortcut types from `@rumik/domain/shortcuts`.
   - Keep `currentOs(): ShortcutOs` here (reads `navigator.platform` when `typeof navigator !== "undefined"`).
4. **Edit** `packages/web-ui/src/lib/shortcuts/matcher.ts`:
   - Wrap `createPureShortcutMatcher` from `@rumik/domain/shortcuts`, injecting `isSuppressed: (event, bare) => isShortcutSuppressed(event as KeyboardEvent, options.document ?? globalThis.document, bare, { blocked: options.blocked })`.
   - Re-export `SEQUENCE_TIMEOUT_MS`, `matchesKeyBinding`, `matchesShortcut`, `matchSingleKeyShortcut`.
   - Keep `createShortcutMatcher` signature and behavior 100% backward-compatible.
5. **Edit** `packages/web-ui/src/lib/shortcuts/index.ts` — export everything from `./registry`, `./matcher`, `./guard`.
6. **Edit** `packages/web-ui/src/components/rumik/command-registry.tsx`:
   - Import `CommandId` type from `@rumik/domain/shortcuts` (`ShortcutCommandId` — or alias `export type CommandId = ShortcutCommandId;`) so `CommandId` and `SHORTCUT_CATALOG[*].commandId` can never drift!
   - Replace hardcoded `"c"` / `"n"` inside `isCreateIssueKey` and `isNewMenuKey`:

     ```ts
     function matchesBareWebShortcut(
       ref: "createIssue" | "newMenu",
       event: KeyboardEvent,
     ): boolean {
       if (event.defaultPrevented || event.repeat) return false;
       if (!matchesShortcut(ref, event, { app: "web", os: currentOs() })) return false;
       return !isShortcutSuppressed(event, document, true);
     }

     export function isCreateIssueKey(event: KeyboardEvent): boolean {
       return matchesBareWebShortcut("createIssue", event);
     }

     export function isNewMenuKey(event: KeyboardEvent): boolean {
       return matchesBareWebShortcut("newMenu", event);
     }
     ```

7. **Edit** `packages/web-ui/src/components/rumik/new-issue-dialog.tsx`:
   - In `onKeyDownCapture`, replace `event.key === "Enter" && (event.metaKey || event.ctrlKey)` with:
     ```ts
     if (
       !event.nativeEvent.isComposing &&
       matchesShortcut("submit", event.nativeEvent, { app: "web", os: currentOs(), anyMod: true })
     ) {
       event.preventDefault();
       event.stopPropagation();
       void submit();
     }
     ```
   - Reminder (Edge case F): Do NOT add `isShortcutSuppressed` here — `submit` intentionally fires while typing inside the dialog.
8. **Edit** `packages/web-ui/src/components/rumik/issue-peek/issue-peek.tsx`:
   - Replace `event.key === "Escape"` with `matchesShortcut("close", event.nativeEvent, { app: "web", os: currentOs() })`.

### Verification (Unit 2)

```bash
bun run build --filter='@rumik/domain' --filter='@rumik/web-ui'
bun --cwd packages/web-ui test -- src/lib/shortcuts/ src/components/rumik/command-registry.test.tsx src/components/rumik/new-issue-dialog.test.tsx
bun --cwd packages/web-ui run check-types
```

### Done when (Unit 2)

`packages/web-ui` has zero local shortcut definitions or hardcoded key literals in `command-registry.tsx`, `new-issue-dialog.tsx`, and `issue-peek.tsx`; all existing `web-ui` shortcut and component tests pass unchanged.

---

## Unit 3 — Re-wire `@rumik/sync-react` (`branch-copy.ts`)

### Goal

Remove the hardcoded `"Ctrl/⌘ Shift ."` string and duplicate `Period`/`.`/`>` check from `packages/sync-react/src/branch-copy.ts`, deriving both from `@rumik/domain/shortcuts`.

### Files to edit

1. `packages/sync-react/src/branch-copy.ts`:
   - Import `matchesShortcut`, `shortcutCrossOsLabel`, and `type KeyEventLike` from `@rumik/domain/shortcuts`.
   - Replace lines 8–19 with:

     ```ts
     function copyBranchShortcutLabel(): string {
       const label = shortcutCrossOsLabel("copyBranch", "web");
       if (label === null) throw new Error('Shortcut "copyBranch" has no web binding');
       return label;
     }

     /** What the "Copy branch name" action is bound to, shown in its tooltip. */
     export const COPY_BRANCH_SHORTCUT_LABEL = copyBranchShortcutLabel();

     type ShortcutEvent = Pick<
       KeyboardEvent,
       "code" | "key" | "shiftKey" | "metaKey" | "ctrlKey" | "altKey"
     >;

     /** `Cmd/Ctrl+Shift+.` on any layout: derived from `SHORTCUT_CATALOG.copyBranch`. */
     export function isCopyBranchShortcut(event: ShortcutEvent): boolean {
       return matchesShortcut("copyBranch", event as KeyEventLike, {
         app: "web",
         os: "mac",
         anyMod: true,
       });
     }
     ```

   - Verify that `isCopyBranchShortcut` still returns `true` for `{ metaKey: true, shiftKey: true, key: "." }`, `{ ctrlKey: true, shiftKey: true, key: ">" }`, `{ ctrlKey: true, shiftKey: true, code: "Period", key: ":" }`, and returns `false` when `altKey: true` or `!shiftKey` or neither `metaKey` nor `ctrlKey`.

### Verification (Unit 3)

```bash
bun run build --filter='@rumik/domain' --filter='@rumik/sync-react'
bun --cwd packages/sync-react test
bun --cwd packages/sync-react run check-types
bun --cwd apps/fullstack-fn-and-convex test -- src/components/issues/__tests__/copyBranch.test.tsx
```

### Done when (Unit 3)

`packages/sync-react/src/branch-copy.ts` derives both `COPY_BRANCH_SHORTCUT_LABEL` and `isCopyBranchShortcut` from `@rumik/domain/shortcuts`, and all `sync-react` and `copyBranch` tests pass.

---

## Unit 4 — Migrate Web App (`apps/fullstack-fn-and-convex`)

### Goal

Eliminate every remaining duplicate key check and hardcoded keycap/copy string in `apps/fullstack-fn-and-convex`.

### Files to edit

1. `apps/fullstack-fn-and-convex/src/components/command-menu/workspace-commands.tsx`:
   - Replace manual `Cmd/Ctrl+K` check (`if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return; if (event.key.toLowerCase() !== "k") return;`) with:
     ```ts
     if (
       !matchesShortcut("commandMenu", event, { app: "web", os: currentOs(), anyMod: true })
     ) {
       return;
     }
     ```
   - Keep `isShortcutSuppressed(event, document, false)` / `otherDialogOpen()` behavior intact (Edge case E!).
   - Keep `isCreateIssueKey(event)` and `isNewMenuKey(event)` (already backed by `SHORTCUT_CATALOG` from Unit 2).
2. `apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx`:
   - Replace the manual `Cmd/Ctrl+\` check (`!(event.metaKey || event.ctrlKey) || event.key !== "\\"`) with:
     ```ts
     if (
       event.defaultPrevented ||
       !matchesShortcut("docsSidebarToggle", event, { app: "web", os: currentOs(), anyMod: true })
     ) {
       return;
     }
     ```
3. `apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx`:
   - In `onKeyDownRef`:
     - Replace `event.key === "/"` with `matchesShortcut("searchIssues", event, { app: "web", os })`.
     - Replace `event.key.toLowerCase() === "j"` / `"k"` with `matchesShortcut("peekNext", event, { app: "web", os })` / `matchesShortcut("peekPrevious", event, { app: "web", os })`.
     - Replace `event.key === "Escape"` with `matchesShortcut("close", event, { app: "web", os })`.
   - For the `CoachMark` (`Tip 1 of 2`, around line 1074):
     - Replace hardcoded `"Press C to create an issue."` with:
       ```ts
       const createIssueKey = shortcutKeysLabel("createIssue", "web", currentOs()) ?? "";
       // title={`Press ${createIssueKey} to create an issue.`}
       ```
4. `apps/fullstack-fn-and-convex/src/components/home/home-screen.tsx`:
   - Remove the manual `MOD_KEY` constant.
   - Compute `const os = currentOs();` and pass:
     ```ts
     keys={{
       createIssue: shortcutKeys("createIssue", "web", os) ?? [],
       search: shortcutKeys("commandMenu", "web", os) ?? [],
     }}
     ```
5. `apps/fullstack-fn-and-convex/src/components/home/getting-started.tsx`:
   - Build `CHECKLIST_COPY.keys.note` and `CHECKLIST_COPY.issue.note` from `@rumik/domain/shortcuts` instead of hardcoded `"C, ⌘K, / and G then I"` and `"Press C to create an issue..."`:

     ```ts
     const lessonKeySummary = () => {
       const create = shortcutKeysLabel("createIssue", "web", "mac") ?? "";
       const command = shortcutKeysLabel("commandMenu", "web", "mac") ?? "";
       const search = shortcutKeysLabel("searchIssues", "web", "mac") ?? "";
       const issues = shortcutKeysLabel("goIssues", "web", "mac", { sequenceSeparator: " then " }) ?? "";
       return `${create}, ${command}, ${search} and ${issues}`;
     };
     ```

     - Confirm exact output string is `"C, ⌘K, / and G then I"` and `"Press C to create an issue. It becomes your team's first issue."` so existing tests pass verbatim while staying 100% catalog-driven!

6. `apps/fullstack-fn-and-convex/src/components/onboarding/flow-model.ts`:
   - Derive `SHORTCUTS` from `lessonShortcuts("web", "mac")`:
     ```ts
     export const SHORTCUTS = lessonShortcuts("web", "mac").map(({ id, keys, label }) => ({
       id,
       keys,
       label,
     }));
     ```
     (Check that `export type ShortcutId = "create" | "command" | "search" | "issues"` stays narrowed!)
   - Rewrite `shortcutOf(event, previousKey)` so it reads from `SHORTCUT_CATALOG` instead of hardcoding `"k"`, `"c"`, `"/"`, `"g"`, `"i"`:
     - Check sequence lessons first (compare `previousKey` + `event.key.toLowerCase()` against `SHORTCUT_CATALOG.goIssues.rows`).
     - Then check single-key lessons (`commandMenu`, `createIssue`, `searchIssues`) with `matchesShortcut(..., { app: "web", os: "mac", anyMod: true })` (ensuring `altKey: false`, `shiftKey: false` defaults if `event` omits them, since `shortcutOf`'s input type is `{ key: string; metaKey: boolean; ctrlKey: boolean }`).

### Verification (Unit 4)

```bash
bun --cwd apps/fullstack-fn-and-convex test -- \
  src/components/nav/__tests__/workspaceShell.test.tsx \
  src/components/command-menu/workspace-menu.test.tsx \
  src/components/home/__tests__/homeScreen.test.tsx \
  src/components/home/__tests__/gettingStarted.test.tsx \
  src/components/issues/__tests__/boardTips.test.tsx \
  src/components/issues/__tests__/peekV7.test.tsx \
  src/components/onboarding/__tests__/onboardingFlow.test.tsx
bun --cwd apps/fullstack-fn-and-convex run check-types
```

### Done when (Unit 4)

Zero hardcoded shortcut keys or keycaps remain in the 6 migrated web files, and all web tests + type-check pass.

---

## Unit 5 — Migrate Desktop App (`apps/desktop-tauri`) & Pin Rust Global Shortcuts

### Goal

Replace the hand-coded desktop `shortcutFor()` ladder and `team-issues-screen.tsx` key listeners with `SHORTCUT_CATALOG` matchers, derive `DesktopHomeScreen` keycaps from the catalog, and add a parity test pinning `GLOBAL_SHORTCUT_CATALOG` against `apps/desktop-tauri/src-tauri/src/shortcuts.rs`.

### Files to edit

1. `apps/desktop-tauri/src/features/tabs/shortcuts.ts`:
   - Keep `export type Shortcut = ...`, `isModalOpen`, `isCommandMenuOpen`, `otherDialogOpen` unchanged.
   - Replace the manual `if` ladder inside `shortcutFor(event: KeyboardEvent, mac: boolean): Shortcut | null` with:

     ```ts
     import { matchSingleKeyShortcut, type ShortcutId } from "@rumik/domain/shortcuts";

     const TAB_SHORTCUT_IDS: readonly ShortcutId[] = [
       "tab-new",
       "tab-reopen",
       "tab-close",
       "tab-switch",
       "tab-last",
       "tab-next",
       "tab-previous",
       "history-back",
       "history-forward",
       "settings",
       "new-menu",
       "command-menu",
     ];

     export function shortcutFor(event: KeyboardEvent, mac: boolean): Shortcut | null {
       if (event.isComposing) return null;
       const id = matchSingleKeyShortcut(event, {
         app: "desktop",
         os: mac ? "mac" : "other",
         only: TAB_SHORTCUT_IDS,
       });
       switch (id) {
         case "tab-new": return { type: "new-tab" };
         case "tab-reopen": return { type: "reopen" };
         case "tab-close": return { type: "close" };
         case "tab-switch": return { type: "switch", index: Number(event.key) - 1 };
         case "tab-last": return { type: "switch-last" };
         case "tab-next": return { type: "step", by: 1 };
         case "tab-previous": return { type: "step", by: -1 };
         case "history-back": return { type: "history", by: -1 };
         case "history-forward": return { type: "history", by: 1 };
         case "settings": return { type: "settings" };
         case "new-menu": return { type: "new-menu" };
         case "command-menu": return { type: "command-menu" };
         default: return null;
       }
     }
     ```

   - **Check Edge cases A & D:** Verify `Cmd+W` on macOS returns `null` (native row skipped), `Ctrl+W` on other returns `{ type: "close" }`, `Cmd+1..8` returns `{ type: "switch", index: 0..7 }`, `Ctrl+Shift+Tab` returns `{ type: "step", by: -1 }` (NOT `tab-next`! Note: make sure `tab-next` has `shift: undefined` which requires `event.shiftKey === false` because `ctrl: true` makes it a non-bare binding!).

2. `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`:
   - In the `window.addEventListener("keydown", onKey)` handler (around line 305):
     - Replace manual `b`/`l`/`j`/`k` checks with `matchSingleKeyShortcut(event, { app: "desktop", os: isMac() ? "mac" : "other", only: ["layout-board", "layout-list", "peek-next", "peek-previous"] })` (keeping `if (event.defaultPrevented || isTyping(event.target) || inOverlay(event.target)) return;`).
3. `apps/desktop-tauri/src/features/home/desktop-home-screen.tsx`:
   - Remove the manual `MOD_KEY` helper.
   - Derive `keys` from `shortcutKeys("createIssue", "desktop", os)` and `shortcutKeys("commandMenu", "desktop", os)` (using `const os = isMac() ? "mac" : "other"`).
4. `apps/desktop-tauri/src/features/settings/shortcuts-model.ts`:
   - Derive `SHORTCUT_ACTIONS` from `GLOBAL_SHORTCUT_ACTIONS` imported from `@rumik/domain/shortcuts` (cast/checked against `ShortcutAction` from `@/bindings` so TypeScript catches any divergence between Rust specta types and domain).

### New test to create (Unit 5)

5. `apps/desktop-tauri/src/features/settings/__tests__/globalShortcutParity.test.ts`:
   - Reads `apps/desktop-tauri/src-tauri/src/shortcuts.rs` using `node:fs`.
   - Asserts that:
     - Every action key in `GLOBAL_SHORTCUT_CATALOG` (`newNote`, `toggleRecord`, `openNotes`) appears in `shortcuts.rs`.
     - Every `deepLink` (`rumik://notes/new`, `rumik://notes/record`, `rumik://notes/open`) appears in `shortcuts.rs`.
     - The macOS defaults (`"Cmd+Ctrl+N"`, `"Ctrl+Alt+D"`) and non-macOS defaults (`"Ctrl+Alt+N"`, `"Alt+Shift+D"`) in `GLOBAL_SHORTCUT_CATALOG` match the `Bindings::defaults` tuple in `shortcuts.rs`.

### Verification (Unit 5)

```bash
bun --cwd apps/desktop-tauri test -- \
  src/features/tabs/__tests__/shortcuts.test.ts \
  src/features/tabs/__tests__/shortcutRegistry.test.ts \
  src/features/issues/__tests__/commandMenu.test.tsx \
  src/features/issues/__tests__/newIssue.test.tsx \
  src/features/issues/__tests__/teamIssuesScreen.test.tsx \
  src/features/nav/__tests__/desktopShell.test.tsx \
  src/features/settings/__tests__/globalShortcutParity.test.ts
bun --cwd apps/desktop-tauri run check-types
```

### Done when (Unit 5)

`shortcutFor`, `team-issues-screen.tsx`, `desktop-home-screen.tsx`, and `shortcuts-model.ts` all derive from `@rumik/domain/shortcuts`, and all desktop tests + Rust parity test + type-check pass.

---

## Unit 6 — `@rumik/i18n` Parity Guard, Feature Docs & Full `bun run verify`

### Goal

Connect `SHORTCUT_CATALOG` to `@rumik/i18n` (`en.json` and `es.json`) with a Kaipu-style parity test, record architectural decisions in place, and verify the entire monorepo passes `bun run verify`.

### Files to edit / create

1. `packages/i18n/package.json`:
   - Add `"@rumik/domain": "workspace:*"` to `devDependencies` (NOT `dependencies`).
2. `packages/i18n/messages/en.json` and `packages/i18n/messages/es.json`:
   - Under `"shortcuts"`, add `"inApp": { ... }` containing an entry for **every** key in `SHORTCUT_CATALOG`:
     - Always include `label` (matching `spec.label` in `en.json`, natural Spanish translation in `es.json`) and `description`.
     - Include `webLabel` / `desktopLabel` whenever `spec.labels?.web` / `spec.labels?.desktop` exists (`newMenu`).
     - Include `lesson` whenever `spec.lesson` exists (`commandMenu`, `createIssue`, `newMenu`, `searchIssues`, `goHome`, `goIssues`).
   - Keep `en.json` and `es.json` keys 100% identical (required by existing `packages/i18n/src/__tests__/parity.test.ts`).
3. **Create** `packages/i18n/src/__tests__/shortcut-copy.test.ts`:
   - Imports `SHORTCUT_CATALOG`, `SHORTCUT_KEYS`, `GLOBAL_SHORTCUT_CATALOG`, `GLOBAL_SHORTCUT_ACTIONS` from `@rumik/domain/shortcuts` and `en`/`es` JSON catalogs.
   - Asserts:
     1. Every key in `SHORTCUT_KEYS` exists under `en.shortcuts.inApp[key]` and `es.shortcuts.inApp[key]` with non-empty `label` and `description`.
     2. `en.shortcuts.inApp[key].label` equals `SHORTCUT_CATALOG[key].label` (and `webLabel` / `desktopLabel` / `lesson` match when defined on the catalog entry) — prevents English fallback drift!
     3. No extra orphan keys exist under `shortcuts.inApp` that are missing from `SHORTCUT_CATALOG`.
     4. Every action in `GLOBAL_SHORTCUT_ACTIONS` exists under `en.shortcuts.actions[action]` and `es.shortcuts.actions[action]` with non-empty `label` and `hint`.
     5. Home empty-state strings (`home.emptySprints`, `home.emptyAssigned`, `home.emptyCreated`) in both `en` and `es` contain the `{key}` placeholder (never a hardcoded `"C"`).
4. **Update feature docs & architecture doc in place** (per `AGENTS.md`, never create ADR files):
   - `docs/features/web-ui-and-tokens.md` (`## Decisions`): update the shortcuts registry bullet to document that `SHORTCUT_CATALOG` (`as const`), conflict detection, formatting, and pure matching live in `@rumik/domain/shortcuts` (re-exported by `@rumik/domain/constants` and wrapped with DOM guards in `@rumik/web-ui/src/lib/shortcuts`), and that `@rumik/i18n` pins `shortcuts.inApp.*` parity.
   - `docs/features/desktop-tauri.md`: note that `tabs/shortcuts.ts` (`shortcutFor`) and `team-issues-screen.tsx` read from `@rumik/domain/shortcuts`.
   - `docs/features/notes.md`: note that `GLOBAL_SHORTCUT_CATALOG` in `@rumik/domain/shortcuts` mirrors `src-tauri/src/shortcuts.rs` and is guarded by `globalShortcutParity.test.ts`.
   - `docs/architecture.md`: add one concise invariant bullet stating that keyboard shortcuts (keys, commands, copy, and OS-global defaults) have a single `as const` source of truth in `@rumik/domain/shortcuts` and screens/packages must not hardcode shortcut keys or keycaps.

### Verification (Unit 6 — Final Gate)

Run the full monorepo verification suite:

```bash
bun --cwd packages/i18n test
bun run verify
```

Also verify no untracked stray files or forgotten hardcoded keys remain:

```bash
git status
git diff --stat
```

### Done when (Unit 6)

- `packages/i18n` tests (both `parity.test.ts` and `shortcut-copy.test.ts`) pass.
- Root `bun run verify` passes with exit code `0`.
- Every Acceptance Criterion (AC1–AC9) in the Design Spec is verified with command output.

---

## Appendix — Ready-to-Paste Handoff Prompt for DeepSeek

```text
You are refactoring keyboard shortcuts in `rumik-workspace` so that every shortcut's id, command link, scope, bindings (web/desktop, mac/other), surfaces, copy, and i18n key lives in a single `as const` catalog inside `@rumik/domain/shortcuts` (zero React/DOM/Zod).

Read these two documents completely before writing any code:
1. `docs/specs/2026-12-21-centralized-shortcuts-catalog-design.md`
2. `docs/specs/2026-12-21-centralized-shortcuts-catalog-execution-plan.md`

Also read `AGENTS.md` and `CLAUDE.md` for repo rules.

Execute Units 0 through 6 sequentially from the execution plan:
- Branch from up-to-date `origin/main` (post-PR #258 commit `c24272fe`).
- Do NOT change any existing key bindings or user-facing shortcut behavior.
- Respect all 6 critical edge cases in Section 0 (macOS `Cmd+W` `native: true`, `G C` vs bare `C` precedence, `copyBranch` `Period`/`.`/`>`, `tabSwitch` `1-8`, `commandMenu` self-toggle, `submit` in capture phase inside dialogs).
- Run each Unit's verification commands before moving to the next Unit.
- At the end of Unit 6, run root `bun run verify` and make sure it exits 0.
- Report back with a summary mapped to AC1–AC9 and the exact verification command results.
```
