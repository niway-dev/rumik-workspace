import {
  createPureShortcutMatcher,
  type KeyEventLike,
  type ShortcutApp,
  type ShortcutDefinition,
  type ShortcutOs,
  type ShortcutScope,
} from "@rumik/domain/shortcuts";
import { isShortcutSuppressed, type GuardOptions } from "./guard";

export {
  SEQUENCE_TIMEOUT_MS,
  matchSingleKeyShortcut,
  matchesKeyBinding,
  matchesShortcut,
} from "@rumik/domain/shortcuts";

export type ShortcutEvent = KeyEventLike & { readonly target?: EventTarget | null };

export type ShortcutMatcherOptions = GuardOptions & {
  app: ShortcutApp;
  os: ShortcutOs;
  /** The table to read; the shared one by default. A custom table is checked for conflicts. */
  table?: readonly ShortcutDefinition[];
  /** Restrict matching to entries in these scopes. */
  scopes?: readonly ShortcutScope[];
  document?: Document;
  now?: () => number;
};

export type ShortcutMatcher = {
  /**
   * The id of the entry this key press completes, or `null`. Stand-down rules (typing, dialogs,
   * the capture field, the dirty-editor bar, a held key's repeats for a single key) already
   * applied. The first key of a chord returns `null` and waits for the second.
   */
  match(event: ShortcutEvent): string | null;
  /** Forget a chord's first key. */
  reset(): void;
};

/** A matcher over the table's rows for one app and operating system, with DOM suppression. */
export function createShortcutMatcher(options: ShortcutMatcherOptions): ShortcutMatcher {
  const { app, os, blocked, now } = options;
  return createPureShortcutMatcher({
    app,
    os,
    ...(options.table !== undefined ? { table: options.table } : {}),
    ...(options.scopes !== undefined ? { scopes: options.scopes } : {}),
    ...(now !== undefined ? { now } : {}),
    isSuppressed: (event, bare) =>
      isShortcutSuppressed(event as KeyboardEvent, options.document ?? globalThis.document, bare, {
        blocked,
      }),
  });
}
