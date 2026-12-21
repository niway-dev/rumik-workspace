import { matchSingleKeyShortcut, type ShortcutId } from "@rumik/domain/shortcuts";

/** What a keyboard shortcut asks the tabs to do. Pure data: `useDesktopShortcuts` performs it. */
export type Shortcut =
  | { type: "new-tab" }
  | { type: "reopen" }
  | { type: "close" }
  | { type: "switch"; index: number }
  | { type: "switch-last" }
  | { type: "step"; by: 1 | -1 }
  | { type: "history"; by: 1 | -1 }
  | { type: "settings" }
  | { type: "new-menu" }
  | { type: "new-note" }
  | { type: "command-menu" };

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
  "new-note",
  "command-menu",
];

/**
 * Reads a `keydown` against the keyboard model in the Decisions of `docs/features/desktop-tauri.md`.
 * `null` means the key is not a tab shortcut and must be left alone. A held key's repeats still
 * map: the caller claims them from the webview and acts only on the first press.
 *
 * - `Cmd+W` is absent on macOS on purpose: the native menu owns it (it must not close two tabs).
 * - `Ctrl+Alt+arrows` is absent everywhere: GNOME and the Windows drivers take it.
 */
export function shortcutFor(event: KeyboardEvent, mac: boolean): Shortcut | null {
  if (event.isComposing) return null;
  const id = matchSingleKeyShortcut(event, {
    app: "desktop",
    os: mac ? "mac" : "other",
    only: TAB_SHORTCUT_IDS,
  });
  switch (id) {
    case "tab-new":
      return { type: "new-tab" };
    case "tab-reopen":
      return { type: "reopen" };
    case "tab-close":
      return { type: "close" };
    case "tab-switch":
      return { type: "switch", index: Number(event.key) - 1 };
    case "tab-last":
      return { type: "switch-last" };
    case "tab-next":
      return { type: "step", by: 1 };
    case "tab-previous":
      return { type: "step", by: -1 };
    case "history-back":
      return { type: "history", by: -1 };
    case "history-forward":
      return { type: "history", by: 1 };
    case "settings":
      return { type: "settings" };
    case "new-menu":
      return { type: "new-menu" };
    case "new-note":
      return { type: "new-note" };
    case "command-menu":
      return { type: "command-menu" };
    default:
      return null;
  }
}

/**
 * Whether a dialog, drawer or confirmation is open. A tab shortcut must not fire then: it would
 * unmount the screen that owns the dialog and drop what the member typed into it.
 */
export function isModalOpen(doc: Document): boolean {
  // An alert dialog (the confirmation kind) has its own role and no aria-modal.
  return doc.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null;
}

const OTHER_DIALOG =
  '[role="dialog"]:not([data-command-menu]), [role="alertdialog"], [aria-modal="true"]:not([data-command-menu])';

/** Whether the command menu itself is open. */
export function isCommandMenuOpen(doc: Document): boolean {
  return doc.querySelector("[data-command-menu]") !== null;
}

/** Whether a dialog other than the command menu is open: Cmd/Ctrl+K then does nothing. */
export function otherDialogOpen(doc: Document): boolean {
  return doc.querySelector(OTHER_DIALOG) !== null;
}
