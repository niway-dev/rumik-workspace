/**
 * Where a shortcut must not fire. A single key or a `G` chord is typing as far as the page can
 * tell, so it stands down in a field, an editor, a menu, a dialog, the field that records a new
 * shortcut and a bar that holds the member's unsaved text. A key with Command, Control or Alt
 * (`⌘K`, `⌘T`) is not typing and is blocked only by the last two.
 */

/** Marks the field that records a new shortcut: every shortcut stands down while it exists. */
export const SHORTCUT_CAPTURE_ATTRIBUTE = "data-shortcut-capture";

/** Marks a bar or card that must be answered before anything else (the dirty-editor guard). */
export const SHORTCUT_BLOCK_ATTRIBUTE = "data-shortcut-block";

const DIALOGS = '[role="dialog"], [role="alertdialog"], [aria-modal="true"]';
const EDITABLE = '[contenteditable]:not([contenteditable="false"])';
const OVERLAYS = '[role="menu"], [role="listbox"]';

/** Focus is where the member types: an input, a text area, a select or an editor. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return true;
  return target.closest(EDITABLE) !== null;
}

/** Whether a dialog, drawer or confirmation is open. */
export function isDialogOpen(doc: Document): boolean {
  return doc.querySelector(DIALOGS) !== null;
}

/** Every floating surface that owns the keyboard while it is open, and a card held by the pointer. */
const FLOATING = [
  ...[
    "dropdown-menu-content",
    "dropdown-menu-sub-content",
    "popover-content",
    "combobox-content",
    "select-content",
    "dialog-content",
    "alert-dialog-content",
  ].map((slot) => `[data-slot="${slot}"]`),
  "[data-board-ghost]",
].join(", ");

/**
 * Whether a menu, picker, popover or dialog is open, or a board card is being dragged: that surface
 * owns Escape. Ask from a `document` listener added once, on mount: a later one runs after the
 * surface's own Escape handler, which has already unmounted it.
 */
export function isOverlayOpen(doc: Document): boolean {
  return doc.querySelector(FLOATING) !== null;
}

/** Whether a menu, picker or lifted board card owns the keyboard. */
export function isMenuOrLiftedOpen(doc: Document): boolean {
  return doc.querySelector('[role="menu"], [role="listbox"], [data-board-lifted]') !== null;
}

/** Whether the shortcut-capture field or a must-answer bar is on screen. */
export function isShortcutLocked(doc: Document): boolean {
  return (
    doc.querySelector(`[${SHORTCUT_CAPTURE_ATTRIBUTE}], [${SHORTCUT_BLOCK_ATTRIBUTE}]`) !== null
  );
}

export type GuardOptions = {
  /** An extra reason to stand down, such as the desktop's "Settings is recording a shortcut". */
  blocked?: () => boolean;
};

/**
 * Whether this key press is typing, or happens over something that owns the keyboard: the shortcut
 * must not fire. `bare` is true for a single key or a chord with no Command, Control or Alt.
 */
export function isShortcutSuppressed(
  event: Pick<KeyboardEvent, "target" | "isComposing">,
  doc: Document,
  bare: boolean,
  options: GuardOptions = {},
): boolean {
  if (event.isComposing) return true;
  if (isShortcutLocked(doc)) return true;
  if (options.blocked?.() === true) return true;
  if (!bare) return false;
  if (isTypingTarget(event.target)) return true;
  const target = event.target;
  if (target instanceof Element && target.closest(OVERLAYS) !== null) return true;
  return isDialogOpen(doc);
}
