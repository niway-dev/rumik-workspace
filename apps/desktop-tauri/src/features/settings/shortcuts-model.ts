import { GLOBAL_SHORTCUT_ACTIONS } from "@rumik/domain/shortcuts";
import type { ShortcutAction, ShortcutEntry, ShortcutsReport } from "@/bindings";

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);

const NAMED_KEYS = new Set([
  "Space",
  "Enter",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

type KeyEventLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

/** The key part of an accelerator for a physical `KeyboardEvent.code`, or null when unsupported. */
function keyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1] ?? null;
  const digit = /^Digit([0-9])$/.exec(code);
  if (digit) return digit[1] ?? null;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return NAMED_KEYS.has(code) ? code : null;
}

/**
 * The accelerator text for a key press while the member is choosing a shortcut, or null while
 * only modifiers are held or the key cannot be a global shortcut. It uses the physical key
 * (`code`), so the result does not depend on the keyboard layout. The Rust core canonicalizes
 * it and decides whether the combination is allowed (it needs Ctrl, Alt or Super).
 */
export function acceleratorFromKeyEvent(event: KeyEventLike): string | null {
  if (MODIFIER_CODES.has(event.code)) return null;
  const key = keyName(event.code);
  if (key === null) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Super");
  parts.push(key);
  return parts.join("+");
}

/** The shell command that brings Rumik forward and runs the action: bind it to a key on Wayland. */
export function fallbackCommand(entry: Pick<ShortcutEntry, "deepLink">): string {
  return `xdg-open ${entry.deepLink}`;
}

/** The entries the fallback banner lists: all of them on Wayland, only the refused ones otherwise. */
export function fallbackEntries(report: ShortcutsReport): ShortcutEntry[] {
  if (!report.fallbackRecommended) return [];
  if (report.wayland) return report.entries;
  return report.entries.filter(
    (entry) => entry.state === "conflict" || entry.state === "unavailable",
  );
}

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = GLOBAL_SHORTCUT_ACTIONS;
