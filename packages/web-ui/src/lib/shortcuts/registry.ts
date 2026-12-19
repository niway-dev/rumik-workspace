import { SHORTCUTS, type ShortcutId } from "./definitions";
import type { Binding, BindingRow, ShortcutApp, ShortcutDefinition, ShortcutOs } from "./types";

export { SHORTCUTS } from "./definitions";
export type { ShortcutId } from "./definitions";
export { assertNoConflicts, findShortcutConflicts } from "./conflicts";

/** The operating system family of a platform string (`navigator.platform`). */
export function osOfPlatform(platform: string): ShortcutOs {
  return /Mac|iPhone|iPad/.test(platform) ? "mac" : "other";
}

/** The operating system of this page; `other` where there is no `navigator` (server rendering). */
export function currentOs(): ShortcutOs {
  return typeof navigator === "undefined" ? "other" : osOfPlatform(navigator.platform);
}

const appliesTo = (row: BindingRow, app: ShortcutApp, os: ShortcutOs): boolean =>
  (row.apps === undefined || row.apps.includes(app)) && (row.os === undefined || row.os === os);

/** The rows of one entry that apply on this app and operating system, in the entry's order. */
export function rowsFor(
  definition: ShortcutDefinition,
  app: ShortcutApp,
  os: ShortcutOs,
): BindingRow[] {
  return definition.rows.filter((row) => appliesTo(row, app, os));
}

const TABLE: readonly ShortcutDefinition[] = SHORTCUTS;

/** The entry with this id. */
export function shortcutById(id: ShortcutId): ShortcutDefinition {
  const found = TABLE.find((definition) => definition.id === id);
  if (found === undefined) throw new Error(`Unknown shortcut "${id}"`);
  return found;
}

const KEY_NAMES: Record<string, string> = {
  Enter: "↵",
  Escape: "Esc",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
};

/** The keys a binding shows in a list, in the order a person reads them: `["⌘", "⇧", "T"]`. */
export function bindingKeys(binding: Binding, os: ShortcutOs): string[] {
  if (binding.type === "sequence") return binding.keys.map((k) => k.toUpperCase());
  const keys: string[] = [];
  if (binding.mod === true) keys.push(os === "mac" ? "⌘" : "Ctrl");
  if (binding.ctrl === true) keys.push("Ctrl");
  if (binding.alt === true) keys.push(os === "mac" ? "⌥" : "Alt");
  if (binding.shift === true) keys.push("⇧");
  keys.push(
    KEY_NAMES[binding.key] ?? (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key),
  );
  return keys;
}

/** The keys an entry shows on this app and operating system, or `null` when it has none there. */
export function shortcutKeys(id: ShortcutId, app: ShortcutApp, os: ShortcutOs): string[] | null {
  const row = rowsFor(shortcutById(id), app, os)[0];
  return row === undefined ? null : bindingKeys(row.binding, os);
}

/** The same shape as the command menu's `MenuShortcut`, declared here so the library stays free of components. */
export type ShortcutListItem = { label: string; keys: string[] };

/** The command menu's shortcut list for one app, read from the table and in its order. */
export function menuShortcuts(app: ShortcutApp, os: ShortcutOs): ShortcutListItem[] {
  const items: ShortcutListItem[] = [];
  for (const definition of TABLE) {
    if (definition.menu?.includes(app) !== true) continue;
    const row = rowsFor(definition, app, os)[0];
    if (row === undefined) continue;
    const keys = bindingKeys(row.binding, os);
    items.push({ label: definition.labels?.[app] ?? definition.label, keys });
  }
  return items;
}

/** How the onboarding keyboard lesson words an entry, from the table. */
export function lessonLabel(id: ShortcutId): string {
  const lesson = shortcutById(id).lesson;
  if (lesson === undefined) throw new Error(`Shortcut "${id}" has no lesson wording`);
  return lesson;
}
