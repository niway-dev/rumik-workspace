import type { Binding, ShortcutApp, ShortcutDefinition, ShortcutOs } from "./types";

export const APPS: readonly ShortcutApp[] = ["web", "desktop"];
export const OSES: readonly ShortcutOs[] = ["mac", "other"];

export type ShortcutConflict = {
  app: ShortcutApp;
  os: ShortcutOs;
  /** The shared key, in the form `meta+shift+t`, or `g i` for a sequence. */
  signature: string;
  ids: string[];
};

/** The digits a range such as `1-8` stands for; any other key is itself. */
export function expandKey(key: string): string[] {
  const range = /^(\d)-(\d)$/.exec(key);
  if (range === null) return [key];
  const [from, to] = [Number(range[1]), Number(range[2])];
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => String(from + index));
}

/** One key signature per key a binding stands for, with `mod` resolved for the operating system. */
export function signaturesOf(binding: Binding, os: ShortcutOs): string[] {
  if (binding.type === "sequence") return [binding.keys.map((k) => k.toLowerCase()).join(" ")];
  const withModifier = binding.mod === true || binding.ctrl === true || binding.alt === true;
  const parts: string[] = [];
  if (binding.mod === true) parts.push(os === "mac" ? "meta" : "ctrl");
  if (binding.ctrl === true) parts.push("ctrl");
  if (binding.alt === true) parts.push("alt");
  // Shift tells keys apart only next to another modifier; a bare key ignores it.
  if (withModifier && binding.shift === true) parts.push("shift");
  return expandKey(binding.key).map((key) => [...parts, key.toLowerCase()].join("+"));
}

/**
 * A chord's first key is typed on its own and waits for the second, so a bare binding on that same
 * key would never fire (or would swallow the chord). `G` with `G I` is that clash.
 */
function chordStartConflicts(
  table: readonly ShortcutDefinition[],
  app: ShortcutApp,
  os: ShortcutOs,
  owners: ReadonlyMap<string, ReadonlySet<string>>,
): ShortcutConflict[] {
  const found: ShortcutConflict[] = [];
  const seen = new Set<string>();
  for (const definition of table) {
    for (const row of definition.rows) {
      if (row.apps !== undefined && !row.apps.includes(app)) continue;
      if (row.os !== undefined && row.os !== os) continue;
      if (row.binding.type !== "sequence") continue;
      const first = row.binding.keys[0]?.toLowerCase();
      if (first === undefined || seen.has(first)) continue;
      seen.add(first);
      const bare = owners.get(first);
      if (bare === undefined) continue;
      const ids = [...new Set([...bare, definition.id])];
      if (ids.length > 1) found.push({ app, os, signature: first, ids });
    }
  }
  return found;
}

/** Every pair of different entries bound to the same key on one app and operating system. */
export function findShortcutConflicts(table: readonly ShortcutDefinition[]): ShortcutConflict[] {
  const conflicts: ShortcutConflict[] = [];
  for (const app of APPS) {
    for (const os of OSES) {
      const owners = new Map<string, Set<string>>();
      for (const definition of table) {
        for (const row of definition.rows) {
          if (row.apps !== undefined && !row.apps.includes(app)) continue;
          if (row.os !== undefined && row.os !== os) continue;
          for (const signature of signaturesOf(row.binding, os)) {
            const ids = owners.get(signature) ?? new Set<string>();
            ids.add(definition.id);
            owners.set(signature, ids);
          }
        }
      }
      for (const [signature, ids] of owners) {
        if (ids.size > 1) conflicts.push({ app, os, signature, ids: [...ids] });
      }
      conflicts.push(...chordStartConflicts(table, app, os, owners));
    }
  }
  return conflicts;
}

/** Throws when two entries share a key on one app and operating system, or an id is used twice. */
export function assertNoConflicts(table: readonly ShortcutDefinition[]): void {
  const seen = new Set<string>();
  for (const definition of table) {
    if (seen.has(definition.id)) throw new Error(`Shortcut id "${definition.id}" is defined twice`);
    seen.add(definition.id);
  }
  const conflicts = findShortcutConflicts(table);
  if (conflicts.length === 0) return;
  const lines = conflicts.map(
    ({ app, os, signature, ids }) =>
      `${app}/${os}: "${signature}" is bound to ${ids.join(" and ")}`,
  );
  throw new Error(`Shortcut conflicts:\n${lines.join("\n")}`);
}
