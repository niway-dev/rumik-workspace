import { SHORTCUTS } from "./definitions";
import { expandKey } from "./conflicts";
import { assertNoConflicts } from "./conflicts";
import { isShortcutSuppressed, type GuardOptions } from "./guard";
import type { Binding, KeyBinding, ShortcutApp, ShortcutDefinition, ShortcutOs } from "./types";

/** How long the first key of a chord waits for the second. */
export const SEQUENCE_TIMEOUT_MS = 1_500;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

type KeyEventLike = Pick<
  KeyboardEvent,
  | "key"
  | "code"
  | "shiftKey"
  | "metaKey"
  | "ctrlKey"
  | "altKey"
  | "repeat"
  | "isComposing"
  | "target"
>;

const isBare = (binding: KeyBinding): boolean =>
  binding.mod !== true && binding.ctrl !== true && binding.alt !== true;

function keyMatches(binding: KeyBinding, event: KeyEventLike): boolean {
  const wanted = expandKey(binding.key);
  if (binding.key === ".") return event.code === "Period" || event.key === "." || event.key === ">";
  const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return wanted.some((key) => key === typed);
}

/** Whether a key press is exactly this binding on this operating system. */
export function matchesKeyBinding(
  binding: KeyBinding,
  event: KeyEventLike,
  os: ShortcutOs,
): boolean {
  const mac = os === "mac";
  const meta = binding.mod === true && mac;
  const ctrl = (binding.mod === true && !mac) || binding.ctrl === true;
  if (event.metaKey !== meta) return false;
  if (event.ctrlKey !== ctrl) return false;
  if (event.altKey !== (binding.alt === true)) return false;
  if (!isBare(binding) && event.shiftKey !== (binding.shift === true)) return false;
  return keyMatches(binding, event);
}

export type ShortcutMatcherOptions = GuardOptions & {
  app: ShortcutApp;
  os: ShortcutOs;
  /** The table to read; the shared one by default. A custom table is checked for conflicts. */
  table?: readonly ShortcutDefinition[];
  document?: Document;
  now?: () => number;
};

export type ShortcutMatcher = {
  /**
   * The id of the entry this key press completes, or `null`. Stand-down rules (typing, dialogs,
   * the capture field, the dirty-editor bar, a held key's repeats for a single key) already
   * applied. The first key of a chord returns `null` and waits for the second.
   */
  match(event: KeyEventLike): string | null;
  /** Forget a chord's first key. */
  reset(): void;
};

type Entry = { id: string; binding: Binding };

/** A matcher over the table's rows for one app and operating system. */
export function createShortcutMatcher(options: ShortcutMatcherOptions): ShortcutMatcher {
  const { app, os, blocked, now = Date.now } = options;
  const table: readonly ShortcutDefinition[] = options.table ?? SHORTCUTS;
  if (options.table !== undefined) assertNoConflicts(table);
  const entries: Entry[] = [];
  for (const definition of table) {
    for (const row of definition.rows) {
      if (row.native === true) continue;
      if (row.apps !== undefined && !row.apps.includes(app)) continue;
      if (row.os !== undefined && row.os !== os) continue;
      entries.push({ id: definition.id, binding: row.binding });
    }
  }
  let pending: { key: string; at: number } | null = null;

  return {
    reset() {
      pending = null;
    },
    match(event) {
      const doc = options.document ?? globalThis.document;
      if (MODIFIER_KEYS.has(event.key)) return null;
      const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      // The second key of a chord.
      const first = pending;
      pending = null;
      const hasModifier = event.metaKey || event.ctrlKey || event.altKey;
      if (first !== null && now() - first.at <= SEQUENCE_TIMEOUT_MS && !hasModifier) {
        for (const entry of entries) {
          const { binding } = entry;
          if (binding.type !== "sequence" || binding.keys.length !== 2) continue;
          if (binding.keys[0]?.toLowerCase() !== first.key) continue;
          if (binding.keys[1]?.toLowerCase() !== typed) continue;
          if (isShortcutSuppressed(event, doc, true, { blocked })) return null;
          return entry.id;
        }
      }

      for (const entry of entries) {
        const { binding } = entry;
        if (binding.type === "sequence") {
          if (hasModifier || binding.keys[0]?.toLowerCase() !== typed) continue;
          if (event.repeat || isShortcutSuppressed(event, doc, true, { blocked })) return null;
          pending = { key: typed, at: now() };
          return null;
        }
        if (!matchesKeyBinding(binding, event, os)) continue;
        const bare = isBare(binding);
        // A held single key would fire again and again; a chord with a modifier is claimed by the
        // caller, which decides about repeats.
        if (bare && event.repeat) return null;
        if (isShortcutSuppressed(event, doc, bare, { blocked })) return null;
        return entry.id;
      }
      return null;
    },
  };
}
