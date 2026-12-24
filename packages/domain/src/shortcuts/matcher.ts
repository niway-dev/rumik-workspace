import { assertNoConflicts, expandKey } from "./conflicts";
import { resolveShortcut, SHORTCUT_LIST, type ShortcutId, type ShortcutRef } from "./catalog";
import type {
  Binding,
  KeyBinding,
  KeyEventLike,
  ShortcutApp,
  ShortcutOs,
  ShortcutScope,
  ShortcutSpec,
} from "./types";

/** How long the first key of a chord waits for the second. */
export const SEQUENCE_TIMEOUT_MS = 1_500;

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"]);

export function isBareKeyBinding(binding: KeyBinding): boolean {
  return binding.mod !== true && binding.ctrl !== true && binding.alt !== true;
}

function keyMatches(binding: KeyBinding, event: KeyEventLike): boolean {
  if (
    binding.codes !== undefined &&
    event.code !== undefined &&
    binding.codes.includes(event.code)
  ) {
    return true;
  }
  if (binding.aliases !== undefined && binding.aliases.includes(event.key)) return true;
  const typed = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  return expandKey(binding.key).some((key) => key === typed || key.toLowerCase() === typed);
}

/** Whether a key press is exactly this binding on this operating system. */
export function matchesKeyBinding(
  binding: KeyBinding,
  event: KeyEventLike,
  os: ShortcutOs,
  options: { anyMod?: boolean } = {},
): boolean {
  if (event.isComposing === true) return false;
  if (options.anyMod === true && binding.mod === true) {
    if (!event.metaKey && !event.ctrlKey) return false;
    if (binding.ctrl === true && !event.ctrlKey) return false;
  } else {
    const mac = os === "mac";
    const meta = binding.mod === true && mac;
    const ctrl = (binding.mod === true && !mac) || binding.ctrl === true;
    if (event.metaKey !== meta) return false;
    if (event.ctrlKey !== ctrl) return false;
  }
  if (event.altKey !== (binding.alt === true)) return false;
  if (!isBareKeyBinding(binding) && event.shiftKey !== (binding.shift === true)) return false;
  return keyMatches(binding, event);
}

/** Whether a key press matches one entry of the catalog for this app and OS. */
export function matchesShortcut(
  ref: ShortcutRef,
  event: KeyEventLike,
  options: {
    app: ShortcutApp;
    os: ShortcutOs;
    anyMod?: boolean;
    includeNative?: boolean;
  },
): boolean {
  const spec = resolveShortcut(ref);
  const { app, os, anyMod, includeNative } = options;
  for (const row of spec.rows) {
    if (row.native === true && includeNative !== true) continue;
    if (row.apps !== undefined && !row.apps.includes(app)) continue;
    if (row.os !== undefined && row.os !== os) continue;
    if (row.binding.type === "sequence") continue;
    if (matchesKeyBinding(row.binding, event, os, anyMod === true ? { anyMod: true } : {})) {
      return true;
    }
  }
  return false;
}

/** The first non-native single-key catalog entry this key press matches, or `null`. */
export function matchSingleKeyShortcut(
  event: KeyEventLike,
  options: {
    app: ShortcutApp;
    os: ShortcutOs;
    only?: readonly ShortcutRef[];
    anyMod?: boolean;
  },
): ShortcutId | null {
  if (event.isComposing === true) return null;
  const { app, os, anyMod } = options;
  const candidates: readonly ShortcutSpec[] =
    options.only !== undefined ? options.only.map(resolveShortcut) : SHORTCUT_LIST;
  for (const spec of candidates) {
    for (const row of spec.rows) {
      if (row.native === true) continue;
      if (row.apps !== undefined && !row.apps.includes(app)) continue;
      if (row.os !== undefined && row.os !== os) continue;
      if (row.binding.type === "sequence") continue;
      if (matchesKeyBinding(row.binding, event, os, anyMod === true ? { anyMod: true } : {})) {
        return spec.id as ShortcutId;
      }
    }
  }
  return null;
}

export type PureShortcutMatcher = {
  /**
   * The id of the entry this key press completes, or `null`. Stand-down rules are delegated to
   * `isSuppressed`; the first key of a chord returns `null` and waits for the second.
   */
  match(event: KeyEventLike): string | null;
  /** Forget a chord's first key. */
  reset(): void;
};

export type PureShortcutMatcherOptions = {
  app: ShortcutApp;
  os: ShortcutOs;
  /** The table to read; the shared catalog by default. A custom table is checked for conflicts. */
  table?: readonly ShortcutSpec[];
  /** Restrict matching to entries in these scopes. */
  scopes?: readonly ShortcutScope[];
  now?: () => number;
  isSuppressed?: (event: KeyEventLike, bare: boolean) => boolean;
};

type Entry = { id: string; binding: Binding };

/** A pure chord/single-key matcher over one app and operating system, with no DOM access. */
export function createPureShortcutMatcher(
  options: PureShortcutMatcherOptions,
): PureShortcutMatcher {
  const { app, os, scopes, now = Date.now, isSuppressed } = options;
  const table: readonly ShortcutSpec[] = options.table ?? SHORTCUT_LIST;
  if (options.table !== undefined) assertNoConflicts(table);
  const entries: Entry[] = [];
  for (const definition of table) {
    if (scopes !== undefined && !scopes.includes(definition.scope)) continue;
    for (const row of definition.rows) {
      if (row.native === true) continue;
      if (row.apps !== undefined && !row.apps.includes(app)) continue;
      if (row.os !== undefined && row.os !== os) continue;
      entries.push({ id: definition.id, binding: row.binding });
    }
  }
  let pending: { key: string; at: number } | null = null;
  const suppressed = (event: KeyEventLike, bare: boolean): boolean =>
    isSuppressed?.(event, bare) === true;

  return {
    reset() {
      pending = null;
    },
    match(event) {
      if (event.isComposing === true) return null;
      if (MODIFIER_KEYS.has(event.key)) return null;
      const typed = event.key.toLowerCase();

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
          if (suppressed(event, true)) return null;
          return entry.id;
        }
      }

      for (const entry of entries) {
        const { binding } = entry;
        if (binding.type === "sequence") {
          if (hasModifier || binding.keys[0]?.toLowerCase() !== typed) continue;
          if (event.repeat || suppressed(event, true)) return null;
          pending = { key: typed, at: now() };
          return null;
        }
        if (!matchesKeyBinding(binding, event, os)) continue;
        const bare = isBareKeyBinding(binding);
        // A held single key would fire again and again; a chord with a modifier is claimed by the
        // caller, which decides about repeats.
        if (bare && event.repeat) return null;
        if (suppressed(event, bare)) return null;
        return entry.id;
      }
      return null;
    },
  };
}
