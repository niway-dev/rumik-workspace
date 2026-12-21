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
  const { key, shiftKey, altKey } = event;
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const letter = key.toLowerCase();

  // Ctrl+Tab cycles tabs on every platform, with the Command key not involved.
  if (key === "Tab" && event.ctrlKey && !event.metaKey && !altKey) {
    return { type: "step", by: shiftKey ? -1 : 1 };
  }
  if (mac && event.metaKey && !event.ctrlKey && altKey && !shiftKey) {
    if (key === "ArrowRight") return { type: "step", by: 1 };
    if (key === "ArrowLeft") return { type: "step", by: -1 };
  }
  if (!mac && altKey && !event.ctrlKey && !event.metaKey && !shiftKey) {
    if (key === "ArrowLeft") return { type: "history", by: -1 };
    if (key === "ArrowRight") return { type: "history", by: 1 };
  }

  if (!mod || altKey) return null;
  if (letter === "t") return shiftKey ? { type: "reopen" } : { type: "new-tab" };
  if (letter === "n" && shiftKey) return { type: "new-note" };
  if (shiftKey) return null;
  if (letter === "w") return mac ? null : { type: "close" };
  if (key === ",") return { type: "settings" };
  if (letter === "n") return { type: "new-menu" };
  if (letter === "k") return { type: "command-menu" };
  if (key === "[") return { type: "history", by: -1 };
  if (key === "]") return { type: "history", by: 1 };
  if (key >= "1" && key <= "8") return { type: "switch", index: Number(key) - 1 };
  if (key === "9") return { type: "switch-last" };
  return null;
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
