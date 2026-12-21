import { resolveShortcut, SHORTCUT_LIST, type ShortcutId, type ShortcutRef } from "./catalog";
import type {
  Binding,
  BindingRow,
  ShortcutApp,
  ShortcutListItem,
  ShortcutOs,
  ShortcutSpec,
} from "./types";

/** The operating system family of a platform string (`navigator.platform`). */
export function osOfPlatform(platform: string): ShortcutOs {
  return /Mac|iPhone|iPad/.test(platform) ? "mac" : "other";
}

const appliesTo = (row: BindingRow, app: ShortcutApp, os: ShortcutOs): boolean =>
  (row.apps === undefined || row.apps.includes(app)) && (row.os === undefined || row.os === os);

/** The rows of one entry that apply on this app and operating system, in the entry's order. */
export function rowsFor(definition: ShortcutSpec, app: ShortcutApp, os: ShortcutOs): BindingRow[] {
  return definition.rows.filter((row) => appliesTo(row, app, os));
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
  if (binding.ctrl === true && !(os === "other" && binding.mod === true)) keys.push("Ctrl");
  if (binding.alt === true) keys.push(os === "mac" ? "⌥" : "Alt");
  if (binding.shift === true) keys.push("⇧");
  keys.push(
    KEY_NAMES[binding.key] ?? (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key),
  );
  return keys;
}

/** The keys an entry shows on this app and operating system, or `null` when it has none there. */
export function shortcutKeys(ref: ShortcutRef, app: ShortcutApp, os: ShortcutOs): string[] | null {
  const row = rowsFor(resolveShortcut(ref), app, os)[0];
  return row === undefined ? null : bindingKeys(row.binding, os);
}

/** Formats a list of keys as one label, e.g. `⌘K`, `Ctrl+K` or `G then I`. */
export function formatShortcutKeys(
  keys: readonly string[],
  options: { type?: Binding["type"]; os?: ShortcutOs; sequenceSeparator?: string } = {},
): string {
  if (options.type === "sequence") return keys.join(options.sequenceSeparator ?? " ");
  const modifiers = keys.slice(0, -1);
  const glyphsOnly =
    options.os === "mac" &&
    modifiers.length > 0 &&
    modifiers.every((key) => ["⌘", "⌥", "⇧"].includes(key));
  return keys.join(glyphsOnly ? "" : "+");
}

/** The formatted keys an entry shows on this app and operating system, or `null` when absent. */
export function shortcutKeysLabel(
  ref: ShortcutRef,
  app: ShortcutApp,
  os: ShortcutOs,
  options: { sequenceSeparator?: string } = {},
): string | null {
  const spec = resolveShortcut(ref);
  const row = rowsFor(spec, app, os)[0];
  if (row === undefined) return null;
  const keys = bindingKeys(row.binding, os);
  return formatShortcutKeys(keys, {
    type: row.binding.type,
    os,
    ...(options.sequenceSeparator !== undefined
      ? { sequenceSeparator: options.sequenceSeparator }
      : {}),
  });
}

/** An OS-neutral label for tooltips shown without a resolved platform, e.g. `Ctrl/⌘ Shift .`. */
export function shortcutCrossOsLabel(ref: ShortcutRef, app: ShortcutApp): string | null {
  const spec = resolveShortcut(ref);
  const row = rowsFor(spec, app, "mac")[0] ?? rowsFor(spec, app, "other")[0];
  if (row === undefined) return null;
  const { binding } = row;
  if (binding.type === "sequence") return bindingKeys(binding, "mac").join(" ");
  const parts: string[] = [];
  if (binding.mod === true) parts.push("Ctrl/⌘");
  if (binding.ctrl === true) parts.push("Ctrl");
  if (binding.alt === true) parts.push("Alt");
  if (binding.shift === true) parts.push("Shift");
  parts.push(
    KEY_NAMES[binding.key] ?? (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key),
  );
  return parts.join(" ");
}

/** The command menu's shortcut list for one app, read from the table and in its order. */
export function menuShortcuts(
  app: ShortcutApp,
  os: ShortcutOs,
  resolveLabel?: (spec: ShortcutSpec, app: ShortcutApp) => string,
): ShortcutListItem[] {
  const items: ShortcutListItem[] = [];
  for (const definition of SHORTCUT_LIST) {
    if (definition.menu?.includes(app) !== true) continue;
    const row = rowsFor(definition, app, os)[0];
    if (row === undefined) continue;
    const keys = bindingKeys(row.binding, os);
    const label = resolveLabel?.(definition, app) ?? definition.labels?.[app] ?? definition.label;
    items.push({ label, keys });
  }
  return items;
}

/** How the onboarding keyboard lesson words an entry, from the table. */
export function lessonLabel(ref: ShortcutRef): string {
  const spec = resolveShortcut(ref);
  const lesson = spec.lesson;
  if (lesson === undefined) throw new Error(`Shortcut "${spec.id}" has no lesson wording`);
  return lesson;
}

const LESSON_ORDER: Readonly<Record<ShortcutApp, readonly ShortcutRef[]>> = {
  web: ["createIssue", "commandMenu", "searchIssues", "goIssues"],
  desktop: ["createIssue", "commandMenu", "goHome", "goIssues"],
};

/** The four onboarding keyboard lessons for one app, in canonical order. */
export function lessonShortcuts(
  app: ShortcutApp,
  os: ShortcutOs,
): readonly {
  id: NonNullable<ShortcutSpec["lessonId"]>;
  shortcutId: ShortcutId;
  keys: string[];
  label: string;
}[] {
  return LESSON_ORDER[app].flatMap((ref) => {
    const spec = resolveShortcut(ref);
    if (spec.lessonId === undefined || spec.lesson === undefined) return [];
    const keys = shortcutKeys(ref, app, os);
    if (keys === null) return [];
    return [
      {
        id: spec.lessonId,
        shortcutId: spec.id as ShortcutId,
        keys,
        label: lessonLabel(ref),
      },
    ];
  });
}
