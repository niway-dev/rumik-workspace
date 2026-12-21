import type { GlobalShortcutSpec } from "./types";

/**
 * The three OS-global Quick Notes actions, mirrored from
 * `apps/desktop-tauri/src-tauri/src/shortcuts.rs`. Rust still owns registration; this catalog keeps
 * the actions, deep links, OS defaults, copy and i18n keys in one typed contract.
 */
export const GLOBAL_SHORTCUT_CATALOG = {
  newNote: {
    action: "newNote",
    deepLink: "rumik://notes/new",
    defaultAccelerator: { mac: "Cmd+Ctrl+N", other: "Ctrl+Alt+N" },
    label: "New Quick Note",
    description: "Opens a new private note, ready to type.",
    i18nKey: "shortcuts.actions.newNote",
  },
  toggleRecord: {
    action: "toggleRecord",
    deepLink: "rumik://notes/record",
    defaultAccelerator: { mac: "Ctrl+Alt+D", other: "Alt+Shift+D" },
    label: "Toggle dictation",
    description:
      "Starts or stops dictation in a new note. While dictation is off in Settings, it only opens the note.",
    i18nKey: "shortcuts.actions.toggleRecord",
  },
  openNotes: {
    action: "openNotes",
    deepLink: "rumik://notes/open",
    defaultAccelerator: { mac: null, other: null },
    label: "Open Notes",
    description: "Shows your notes.",
    i18nKey: "shortcuts.actions.openNotes",
  },
} as const satisfies Record<string, GlobalShortcutSpec>;

export type GlobalShortcutKey = keyof typeof GLOBAL_SHORTCUT_CATALOG;
export const GLOBAL_SHORTCUT_ACTIONS = Object.keys(
  GLOBAL_SHORTCUT_CATALOG,
) as readonly GlobalShortcutKey[];
