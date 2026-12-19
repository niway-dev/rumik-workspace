import { SHORTCUT_CAPTURE_ATTRIBUTE } from "@rumik/web-ui";

/**
 * True while Settings is waiting for the member to press a new global shortcut. The tab and chrome
 * shortcuts check it and stand down: their listeners run before the card's (both are window
 * capture listeners and the shell's is older), so without it Ctrl+W would close the tab and bind
 * Ctrl+W system-wide in the same press.
 */
let capturing = false;

export function setCapturingShortcut(next: boolean): void {
  capturing = next;
  // The shared shortcut guard reads the DOM, not this module: mirror the flag where it can see it.
  if (typeof document === "undefined") return;
  if (next) document.documentElement.setAttribute(SHORTCUT_CAPTURE_ATTRIBUTE, "");
  else document.documentElement.removeAttribute(SHORTCUT_CAPTURE_ATTRIBUTE);
}

export function isCapturingShortcut(): boolean {
  return capturing;
}
