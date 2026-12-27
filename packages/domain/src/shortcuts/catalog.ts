import { assertNoConflicts } from "./conflicts";
import type { Binding, BindingRow, KeyBinding, SequenceBinding, ShortcutSpec } from "./types";

const key = (keyName: string, extra: Omit<KeyBinding, "type" | "key"> = {}): KeyBinding => ({
  type: "key",
  key: keyName,
  ...extra,
});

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

/**
 * Every in-app keyboard shortcut, with its identity, command link, scope, defaults per app
 * (web, desktop) and per operating system (macOS, other), display surfaces, copy and i18n key.
 *
 * This file is the one source of truth: changing a key or its wording is a change here, never in
 * a screen. The insertion order is the command menu's display order. The navigation work added the
 * `G` area chords, the direct create-issue key and the New menu key (see
 * `docs/features/web-ui-and-tokens.md`).
 *
 * Out of the table on purpose: the OS-global Quick Notes shortcuts (`src-tauri/src/shortcuts.rs`)
 * live in `global.ts` (`GLOBAL_SHORTCUT_CATALOG`) because the operating system registers them.
 */
export const SHORTCUT_CATALOG = {
  commandMenu: {
    id: "command-menu",
    scope: "global",
    label: "Command menu",
    description: "Open or close the command menu",
    lesson: "Open the command menu",
    lessonId: "command",
    i18nKey: "shortcuts.inApp.commandMenu",
    menu: BOTH,
    rows: [everywhere(key("k", MOD))],
  },
  createIssue: {
    // Linear-style direct capture. `G C` is a sequence starting on `G`, so this bare `C` does not
    // clash with it; the area-chord matcher claims the second key first on both apps.
    id: "create-issue",
    scope: "issues",
    commandId: "new-issue",
    label: "Create issue",
    description: "Open the New issue composer directly",
    lesson: "Create a new issue",
    lessonId: "create",
    i18nKey: "shortcuts.inApp.createIssue",
    menu: BOTH,
    rows: [everywhere(key("c"))],
  },
  newMenu: {
    // The rail's New button. The desktop keeps `⌘N`; the web uses bare `N` because browsers take
    // `⌘/Ctrl+N` for a new window, and the registry treats Shift on a bare key as the same capital
    // letter (so `Shift+C` cannot coexist with create-issue's `C`).
    id: "new-menu",
    scope: "global",
    label: "New menu",
    labels: {
      web: "New (Issue, Doc, Note)",
      desktop: "New (Issue, Doc, Note, Record a meeting)",
    },
    description: "Open the rail New menu",
    lesson: "Open the New menu",
    i18nKey: "shortcuts.inApp.newMenu",
    menu: BOTH,
    rows: [onWeb(key("n")), onDesktop(key("n", MOD))],
  },
  newNote: {
    id: "new-note",
    scope: "global",
    label: "New note",
    description: "Create a private note from any desktop screen",
    i18nKey: "shortcuts.inApp.newNote",
    menu: DESKTOP,
    rows: [onDesktop(key("n", MOD_SHIFT))],
  },
  searchIssues: {
    id: "search-issues",
    scope: "issues",
    label: "Search issues (on a team's issues)",
    description: "Focus the local issue search input",
    lesson: "Search everything, locally",
    lessonId: "search",
    i18nKey: "shortcuts.inApp.searchIssues",
    menu: WEB,
    rows: [onWeb(key("/"))],
  },
  searchSettings: {
    // Only the Settings panel listens, so the same `/` as search-issues never competes with it.
    // Out of `menu`: the search field shows its own key.
    id: "search-settings",
    scope: "settings",
    label: "Search settings (in Settings)",
    description: "Focus the settings search field",
    i18nKey: "shortcuts.inApp.searchSettings",
    rows: [everywhere(key("/"))],
  },
  // The area chords: `G` then the area's letter, on both apps.
  goHome: {
    id: "go-home",
    scope: "navigation",
    label: "Go to Home",
    description: "Open the Home area",
    lesson: "Go to Home",
    lessonId: "home",
    i18nKey: "shortcuts.inApp.goHome",
    menu: BOTH,
    rows: [everywhere(chord("g", "h"))],
  },
  goInbox: {
    id: "go-inbox",
    scope: "navigation",
    label: "Go to Inbox",
    description: "Open the Inbox area",
    i18nKey: "shortcuts.inApp.goInbox",
    menu: BOTH,
    rows: [everywhere(chord("g", "b"))],
  },
  goIssues: {
    id: "go-issues",
    scope: "navigation",
    label: "Go to Issues",
    description: "Open the Issues area",
    lesson: "Go to Issues",
    lessonId: "issues",
    i18nKey: "shortcuts.inApp.goIssues",
    menu: BOTH,
    rows: [everywhere(chord("g", "i"))],
  },
  goDocs: {
    id: "go-docs",
    scope: "navigation",
    label: "Go to Docs",
    description: "Open the Docs area",
    i18nKey: "shortcuts.inApp.goDocs",
    menu: BOTH,
    rows: [everywhere(chord("g", "d"))],
  },
  goNotes: {
    id: "go-notes",
    scope: "navigation",
    label: "Go to Notes",
    description: "Open the Notes area",
    i18nKey: "shortcuts.inApp.goNotes",
    menu: BOTH,
    rows: [everywhere(chord("g", "n"))],
  },
  goCalendar: {
    id: "go-calendar",
    scope: "navigation",
    label: "Go to Calendar",
    description: "Open the Calendar area",
    i18nKey: "shortcuts.inApp.goCalendar",
    menu: BOTH,
    rows: [everywhere(chord("g", "c"))],
  },
  goSettings: {
    id: "go-settings",
    scope: "navigation",
    label: "Go to Settings",
    description: "Open the Settings area",
    i18nKey: "shortcuts.inApp.goSettings",
    menu: BOTH,
    rows: [everywhere(chord("g", "s"))],
  },
  tabNew: {
    id: "tab-new",
    scope: "tabs",
    label: "New tab",
    description: "Open a new tab on Home",
    i18nKey: "shortcuts.inApp.tabNew",
    menu: DESKTOP,
    rows: [onDesktop(key("t", MOD))],
  },
  tabReopen: {
    id: "tab-reopen",
    scope: "tabs",
    label: "Reopen the closed tab",
    description: "Reopen the last closed tab",
    i18nKey: "shortcuts.inApp.tabReopen",
    menu: DESKTOP,
    rows: [onDesktop(key("t", MOD_SHIFT))],
  },
  tabClose: {
    id: "tab-close",
    scope: "tabs",
    label: "Close the tab",
    description: "Close the active tab, or hide the window to the tray",
    i18nKey: "shortcuts.inApp.tabClose",
    menu: DESKTOP,
    // The macOS menu owns Cmd+W, so the page never matches it there (it must not close two tabs).
    rows: [
      onDesktop(key("w", MOD), { os: "mac", native: true }),
      onDesktop(key("w", MOD), { os: "other" }),
    ],
  },
  tabSwitch: {
    id: "tab-switch",
    scope: "tabs",
    label: "Switch to tab 1 to 8",
    description: "Switch to a tab by its position",
    i18nKey: "shortcuts.inApp.tabSwitch",
    menu: DESKTOP,
    rows: [onDesktop(key("1-8", MOD))],
  },
  tabLast: {
    id: "tab-last",
    scope: "tabs",
    label: "Switch to the last tab",
    description: "Switch to the last open tab",
    i18nKey: "shortcuts.inApp.tabLast",
    menu: DESKTOP,
    rows: [onDesktop(key("9", MOD))],
  },
  tabNext: {
    id: "tab-next",
    scope: "tabs",
    label: "Next tab",
    description: "Cycle to the next tab",
    i18nKey: "shortcuts.inApp.tabNext",
    menu: DESKTOP,
    rows: [
      onDesktop(key("Tab", { ctrl: true })),
      onDesktop(key("ArrowRight", { mod: true, alt: true }), { os: "mac" }),
    ],
  },
  tabPrevious: {
    id: "tab-previous",
    scope: "tabs",
    label: "Previous tab",
    description: "Cycle to the previous tab",
    i18nKey: "shortcuts.inApp.tabPrevious",
    menu: DESKTOP,
    rows: [
      onDesktop(key("Tab", { ctrl: true, shift: true })),
      onDesktop(key("ArrowLeft", { mod: true, alt: true }), { os: "mac" }),
    ],
  },
  historyBack: {
    id: "history-back",
    scope: "tabs",
    label: "Back",
    description: "Go back in the active tab's history",
    i18nKey: "shortcuts.inApp.historyBack",
    menu: DESKTOP,
    rows: [onDesktop(key("[", MOD)), onDesktop(key("ArrowLeft", { alt: true }), { os: "other" })],
  },
  historyForward: {
    id: "history-forward",
    scope: "tabs",
    label: "Forward",
    description: "Go forward in the active tab's history",
    i18nKey: "shortcuts.inApp.historyForward",
    menu: DESKTOP,
    rows: [onDesktop(key("]", MOD)), onDesktop(key("ArrowRight", { alt: true }), { os: "other" })],
  },
  settings: {
    id: "settings",
    scope: "global",
    label: "Settings",
    description: "Open Settings",
    i18nKey: "shortcuts.inApp.settings",
    menu: DESKTOP,
    rows: [onDesktop(key(",", MOD))],
  },
  layoutBoard: {
    id: "layout-board",
    scope: "issues",
    label: "Board layout (on a team's issues)",
    description: "Show a team's issues as a board",
    i18nKey: "shortcuts.inApp.layoutBoard",
    menu: DESKTOP,
    rows: [onDesktop(key("b"))],
  },
  layoutList: {
    id: "layout-list",
    scope: "issues",
    label: "List layout (on a team's issues)",
    description: "Show a team's issues as a list",
    i18nKey: "shortcuts.inApp.layoutList",
    menu: DESKTOP,
    rows: [onDesktop(key("l"))],
  },
  peekNext: {
    id: "peek-next",
    scope: "issues",
    label: "Next issue in the peek",
    description: "Open the next issue in the peek",
    i18nKey: "shortcuts.inApp.peekNext",
    rows: [everywhere(key("j"))],
  },
  peekPrevious: {
    id: "peek-previous",
    scope: "issues",
    label: "Previous issue in the peek",
    description: "Open the previous issue in the peek",
    i18nKey: "shortcuts.inApp.peekPrevious",
    rows: [everywhere(key("k"))],
  },
  toggleSelect: {
    id: "toggle-select",
    scope: "issues",
    label: "Select the focused issue (on a team's issues)",
    description: "Add or remove the focused issue from the selection",
    i18nKey: "shortcuts.inApp.toggleSelect",
    menu: BOTH,
    rows: [everywhere(key("x"))],
  },
  selectAll: {
    id: "select-all",
    scope: "issues",
    label: "Select all issues (on a team's issues)",
    description: "Select every issue the view and filters show",
    i18nKey: "shortcuts.inApp.selectAll",
    menu: BOTH,
    rows: [everywhere(key("a", MOD))],
  },
  setStatus: {
    id: "set-status",
    scope: "issues",
    label: "Status (on a team's issues)",
    description: "Open the status menu for the focused or selected issues",
    i18nKey: "shortcuts.inApp.setStatus",
    rows: [everywhere(key("s"))],
  },
  setPriority: {
    id: "set-priority",
    scope: "issues",
    label: "Priority (on a team's issues)",
    description: "Open the priority menu for the focused or selected issues",
    i18nKey: "shortcuts.inApp.setPriority",
    rows: [everywhere(key("p"))],
  },
  setAssignee: {
    id: "set-assignee",
    scope: "issues",
    label: "Assignee (on a team's issues)",
    description: "Open the assignee menu for the focused or selected issues",
    i18nKey: "shortcuts.inApp.setAssignee",
    rows: [everywhere(key("a"))],
  },
  submit: {
    id: "submit",
    scope: "dialog",
    label: "Submit the new issue",
    description: "Submit the New issue composer",
    i18nKey: "shortcuts.inApp.submit",
    menu: BOTH,
    rows: [everywhere(key("Enter", MOD))],
  },
  copyBranch: {
    id: "copy-branch",
    scope: "issues",
    label: "Copy the branch name (in an issue peek)",
    description: "Copy the issue's branch name to the clipboard",
    i18nKey: "shortcuts.inApp.copyBranch",
    menu: WEB,
    // The handler also takes the physical period key and `>` (`isCopyBranchShortcut`).
    rows: [everywhere(key(".", { ...MOD_SHIFT, codes: ["Period"], aliases: [">"] }))],
  },
  docsSidebarToggle: {
    id: "docs-sidebar-toggle",
    scope: "docs",
    label: "Hide the docs sidebar (on docs)",
    description: "Show or hide the docs sidebar",
    i18nKey: "shortcuts.inApp.docsSidebarToggle",
    menu: WEB,
    rows: [onWeb(key("\\", MOD))],
  },
  mergeChoosePublished: {
    id: "merge-choose-published",
    scope: "merge",
    label: "Choose published version",
    description: "Keep the published version for the active conflict",
    i18nKey: "shortcuts.inApp.mergeChoosePublished",
    rows: [everywhere(key("1"))],
  },
  mergeChooseMine: {
    id: "merge-choose-mine",
    scope: "merge",
    label: "Choose your version",
    description: "Keep your version for the active conflict",
    i18nKey: "shortcuts.inApp.mergeChooseMine",
    rows: [everywhere(key("2"))],
  },
  mergeChooseBoth: {
    id: "merge-choose-both",
    scope: "merge",
    label: "Keep both versions",
    description: "Keep the published version followed by yours for the active conflict",
    i18nKey: "shortcuts.inApp.mergeChooseBoth",
    rows: [everywhere(key("3"))],
  },
  mergeWriteOwn: {
    id: "merge-write-own",
    scope: "merge",
    label: "Write my own",
    description: "Write custom text for the active conflict",
    i18nKey: "shortcuts.inApp.mergeWriteOwn",
    rows: [everywhere(key("e"))],
  },
  mergeNext: {
    id: "merge-next",
    scope: "merge",
    label: "Next conflict",
    description: "Move to the next conflict in the merge review",
    i18nKey: "shortcuts.inApp.mergeNext",
    rows: [everywhere(key("j"))],
  },
  mergePrevious: {
    id: "merge-previous",
    scope: "merge",
    label: "Previous conflict",
    description: "Move to the previous conflict in the merge review",
    i18nKey: "shortcuts.inApp.mergePrevious",
    rows: [everywhere(key("k"))],
  },
  mergeUndo: {
    id: "merge-undo",
    scope: "merge",
    label: "Undo merge choice",
    description: "Undo the last conflict choice",
    i18nKey: "shortcuts.inApp.mergeUndo",
    rows: [everywhere(key("z", MOD))],
  },
  close: {
    id: "close",
    scope: "dialog",
    label: "Close",
    description: "Close the active dialog, menu or peek",
    i18nKey: "shortcuts.inApp.close",
    menu: BOTH,
    rows: [everywhere(key("Escape"))],
  },
} as const satisfies Record<string, ShortcutSpec>;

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
