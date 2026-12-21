import { osOfPlatform, type ShortcutOs } from "@rumik/domain/shortcuts";

// The canonical catalog, conflict checker, formatter and pure matcher live in
// `@rumik/domain/shortcuts`; this module only adds the browser's `currentOs`.
export {
  APPS,
  GLOBAL_SHORTCUT_ACTIONS,
  GLOBAL_SHORTCUT_CATALOG,
  OSES,
  SEQUENCE_TIMEOUT_MS,
  SHORTCUT_CATALOG,
  SHORTCUT_KEYS,
  SHORTCUT_LIST,
  SHORTCUTS,
  assertNoConflicts,
  bindingKeys,
  createPureShortcutMatcher,
  expandKey,
  findShortcutConflicts,
  formatShortcutKeys,
  lessonLabel,
  lessonShortcuts,
  matchSingleKeyShortcut,
  matchesKeyBinding,
  matchesShortcut,
  menuShortcuts,
  osOfPlatform,
  resolveShortcut,
  rowsFor,
  shortcutById,
  shortcutCrossOsLabel,
  shortcutKeys,
  shortcutKeysLabel,
  signaturesOf,
} from "@rumik/domain/shortcuts";

export type {
  Binding,
  BindingRow,
  GlobalShortcutKey,
  GlobalShortcutSpec,
  KeyBinding,
  KeyEventLike,
  PureShortcutMatcher,
  PureShortcutMatcherOptions,
  SequenceBinding,
  ShortcutApp,
  ShortcutCommandId,
  ShortcutConflict,
  ShortcutDefinition,
  ShortcutId,
  ShortcutKey,
  ShortcutListItem,
  ShortcutOs,
  ShortcutRef,
  ShortcutScope,
  ShortcutSpec,
} from "@rumik/domain/shortcuts";

/** The operating system of this page; `other` where there is no `navigator` (server rendering). */
export function currentOs(): ShortcutOs {
  return typeof navigator === "undefined" ? "other" : osOfPlatform(navigator.platform);
}
