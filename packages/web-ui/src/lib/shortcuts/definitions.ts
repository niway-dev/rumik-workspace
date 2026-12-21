import { assertNoConflicts } from "./conflicts";
import type { Binding, BindingRow, ShortcutDefinition } from "./types";

const key = (
  keyName: string,
  modifiers: { mod?: true; ctrl?: true; alt?: true; shift?: true } = {},
): Binding => ({ type: "key", key: keyName, ...modifiers });

const MOD = { mod: true } as const;
const MOD_SHIFT = { mod: true, shift: true } as const;

const DESKTOP = ["desktop"] as const;
const WEB = ["web"] as const;

const chord = (...keys: string[]): Binding => ({ type: "sequence", keys });

const everywhere = (binding: Binding): BindingRow => ({ binding });
const onDesktop = (binding: Binding, extra: Partial<BindingRow> = {}): BindingRow => ({
  apps: DESKTOP,
  binding,
  ...extra,
});

/**
 * Every keyboard shortcut the apps handle, with its defaults per app (web, desktop) and per
 * operating system (macOS, other). The command menu's list, the onboarding keyboard lesson and
 * the tests read this one table; the screens still own what a key does.
 *
 * The order is the order of the command menu's list. Changing a key is a change here, never in a
 * screen. The navigation work added the `G` area chords, the direct create-issue key and the New
 * menu key (see `docs/features/web-ui-and-tokens.md`).
 *
 * Out of the table on purpose: the OS-global quick-note shortcuts (`src-tauri/src/shortcuts.rs`)
 * are owned by notes and registered with the operating system, not with a page.
 */
export const SHORTCUTS = defineShortcuts([
  {
    id: "command-menu",
    label: "Command menu",
    menu: ["web", "desktop"],
    lesson: "Open the command menu",
    rows: [everywhere(key("k", MOD))],
  },
  {
    // Linear-style direct capture. `G C` is a sequence starting on `G`, so this bare `C` does not
    // clash with it; the area-chord matcher claims the second key first on both apps.
    id: "create-issue",
    label: "Create issue",
    menu: ["web", "desktop"],
    lesson: "Create a new issue",
    rows: [everywhere(key("c"))],
  },
  {
    // The rail's New button. The desktop keeps `⌘N`; the web uses bare `N` because browsers take
    // `⌘/Ctrl+N` for a new window, and the registry treats Shift on a bare key as the same capital
    // letter (so `Shift+C` cannot coexist with create-issue's `C`).
    id: "new-menu",
    label: "New menu",
    labels: {
      web: "New (Issue, Doc, Note)",
      desktop: "New (Issue, Doc, Note, Record a meeting)",
    },
    menu: ["web", "desktop"],
    lesson: "Open the New menu",
    rows: [{ apps: WEB, binding: key("n") }, onDesktop(key("n", MOD))],
  },
  {
    // Desktop-only: `Cmd/Ctrl+Shift+N` creates a private note from any desktop screen. `Cmd/Ctrl+N`
    // already opens the New menu, and a bare `N` would fire outside Notes.
    id: "new-note",
    label: "New note",
    menu: DESKTOP,
    rows: [onDesktop(key("n", MOD_SHIFT))],
  },
  {
    id: "search-issues",
    label: "Search issues (on a team's issues)",
    menu: WEB,
    lesson: "Search everything, locally",
    rows: [{ apps: WEB, binding: key("/") }],
  },
  // The area chords: `G` then the area's letter, on both apps.
  {
    id: "go-home",
    label: "Go to Home",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "h"))],
  },
  {
    id: "go-inbox",
    label: "Go to Inbox",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "b"))],
  },
  {
    id: "go-issues",
    label: "Go to Issues",
    menu: ["web", "desktop"],
    lesson: "Go to Issues",
    rows: [everywhere(chord("g", "i"))],
  },
  {
    id: "go-docs",
    label: "Go to Docs",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "d"))],
  },
  {
    id: "go-notes",
    label: "Go to Notes",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "n"))],
  },
  {
    id: "go-calendar",
    label: "Go to Calendar",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "c"))],
  },
  {
    id: "go-settings",
    label: "Go to Settings",
    menu: ["web", "desktop"],
    rows: [everywhere(chord("g", "s"))],
  },
  {
    id: "tab-new",
    label: "New tab",
    menu: DESKTOP,
    rows: [onDesktop(key("t", MOD))],
  },
  {
    id: "tab-reopen",
    label: "Reopen the closed tab",
    menu: DESKTOP,
    rows: [onDesktop(key("t", MOD_SHIFT))],
  },
  {
    id: "tab-close",
    label: "Close the tab",
    menu: DESKTOP,
    // The macOS menu owns Cmd+W, so the page never matches it there (it must not close two tabs).
    rows: [
      onDesktop(key("w", MOD), { os: "mac", native: true }),
      onDesktop(key("w", MOD), { os: "other" }),
    ],
  },
  {
    id: "tab-switch",
    label: "Switch to tab 1 to 8",
    menu: DESKTOP,
    rows: [onDesktop(key("1-8", MOD))],
  },
  {
    id: "tab-last",
    label: "Switch to the last tab",
    menu: DESKTOP,
    rows: [onDesktop(key("9", MOD))],
  },
  {
    id: "tab-next",
    label: "Next tab",
    menu: DESKTOP,
    rows: [
      onDesktop(key("Tab", { ctrl: true })),
      onDesktop(key("ArrowRight", { mod: true, alt: true }), { os: "mac" }),
    ],
  },
  {
    id: "tab-previous",
    label: "Previous tab",
    menu: DESKTOP,
    rows: [
      onDesktop(key("Tab", { ctrl: true, shift: true })),
      onDesktop(key("ArrowLeft", { mod: true, alt: true }), { os: "mac" }),
    ],
  },
  {
    id: "history-back",
    label: "Back",
    menu: DESKTOP,
    rows: [onDesktop(key("[", MOD)), onDesktop(key("ArrowLeft", { alt: true }), { os: "other" })],
  },
  {
    id: "history-forward",
    label: "Forward",
    menu: DESKTOP,
    rows: [onDesktop(key("]", MOD)), onDesktop(key("ArrowRight", { alt: true }), { os: "other" })],
  },
  {
    id: "settings",
    label: "Settings",
    menu: DESKTOP,
    rows: [onDesktop(key(",", MOD))],
  },
  {
    id: "layout-board",
    label: "Board layout (on a team's issues)",
    menu: DESKTOP,
    rows: [onDesktop(key("b"))],
  },
  {
    id: "layout-list",
    label: "List layout (on a team's issues)",
    menu: DESKTOP,
    rows: [onDesktop(key("l"))],
  },
  {
    id: "peek-next",
    label: "Next issue in the peek",
    rows: [everywhere(key("j"))],
  },
  {
    id: "peek-previous",
    label: "Previous issue in the peek",
    rows: [everywhere(key("k"))],
  },
  {
    id: "submit",
    label: "Submit the new issue",
    menu: ["web", "desktop"],
    rows: [everywhere(key("Enter", MOD))],
  },
  {
    id: "copy-branch",
    label: "Copy the branch name (in an issue peek)",
    menu: WEB,
    // The handler also takes the physical period key and `>` (`isCopyBranchShortcut`).
    rows: [everywhere(key(".", MOD_SHIFT))],
  },
  {
    id: "docs-sidebar-toggle",
    label: "Hide the docs sidebar (on docs)",
    menu: WEB,
    rows: [{ apps: WEB, binding: key("\\", MOD) }],
  },
  {
    id: "close",
    label: "Close",
    menu: ["web", "desktop"],
    rows: [everywhere(key("Escape"))],
  },
]);

/** What `defineShortcuts` hands back: the table, checked, with its ids as a type. */
function defineShortcuts<const T extends readonly ShortcutDefinition[]>(table: T): T {
  assertNoConflicts(table);
  return table;
}

export type ShortcutId = (typeof SHORTCUTS)[number]["id"];
