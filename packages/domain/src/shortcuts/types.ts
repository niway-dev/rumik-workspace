/** Apps that execute in-app keyboard shortcuts. */
export type ShortcutApp = "web" | "desktop";

/** Operating system family affecting modifier keys (`mac` = Cmd/⌥, `other` = Ctrl/Alt). */
export type ShortcutOs = "mac" | "other";

/** Logical area / ownership bucket for documentation, filtering, and grouping. */
export type ShortcutScope =
  | "global"
  | "navigation"
  | "tabs"
  | "issues"
  | "docs"
  | "merge"
  | "settings"
  | "dialog";

/** Commands exposed by `@rumik/web-ui`'s CommandRegistry when a shortcut invokes one. */
export type ShortcutCommandId =
  | "new-issue"
  | "new-doc"
  | "import-doc"
  | "new-note"
  | "record-note"
  | "open-command-menu";

/**
 * Single key press binding.
 * - `key`: lowercase `KeyboardEvent.key` for letters/symbols, named keys (`"Enter"`, `"Escape"`,
 *   `"Tab"`, `"ArrowLeft"`, `"ArrowRight"`), or a digit range (`"1-8"`).
 * - `codes`: optional physical `KeyboardEvent.code` fallbacks (e.g. `["Period"]` for `copyBranch`
 *   on shifted layouts where `.` produces `>`).
 * - `aliases`: optional extra `KeyboardEvent.key` aliases (e.g. `[">"]` for `copyBranch`).
 * - Without `mod`, `ctrl`, or `alt`, `shift` is ignored (typing a capital letter or `/` on
 *   layouts where `/` requires Shift). With any modifier, `shift` must match strictly.
 */
export type KeyBinding = {
  readonly type: "key";
  readonly key: string;
  readonly mod?: true;
  readonly ctrl?: true;
  readonly alt?: true;
  readonly shift?: true;
  readonly codes?: readonly string[];
  readonly aliases?: readonly string[];
};

/** Multi-key sequence typed in order, e.g. `G` then `I`. */
export type SequenceBinding = {
  readonly type: "sequence";
  readonly keys: readonly string[];
};

export type Binding = KeyBinding | SequenceBinding;

export type BindingRow = {
  /** Omit to apply to both `"web"` and `"desktop"`. */
  readonly apps?: readonly ShortcutApp[];
  /** Omit to apply to both `"mac"` and `"other"`. */
  readonly os?: ShortcutOs;
  readonly binding: Binding;
  /**
   * True when the OS/native menu owns the shortcut (macOS `Cmd+W`).
   * Listed in menus and checked for conflicts, never matched by the webview.
   */
  readonly native?: true;
};

export type ShortcutSpec = {
  /** Stable kebab-case identifier (e.g. `"create-issue"`). */
  readonly id: string;
  /** Logical grouping for docs/help/grouping. */
  readonly scope: ShortcutScope;
  /** Optional link to `CommandRegistry`'s `CommandId`. */
  readonly commandId?: ShortcutCommandId;
  /** Default English label (command menu, reference lists). */
  readonly label: string;
  /** Per-app label override when the same action lists different items per app. */
  readonly labels?: Readonly<Partial<Record<ShortcutApp, string>>>;
  /** One-line description of what the shortcut does. */
  readonly description: string;
  /** Onboarding keyboard lesson wording (when included in onboarding). */
  readonly lesson?: string;
  /** Onboarding lesson short id (for persisted onboarding progress compatibility). */
  readonly lessonId?: "create" | "command" | "search" | "issues" | "home";
  /** Dotted key inside `@rumik/i18n` `messages/*.json` (`shortcuts.inApp.<key>`). */
  readonly i18nKey: string;
  /** Apps whose Command Menu lists this shortcut. */
  readonly menu?: readonly ShortcutApp[];
  /** Default bindings per app and OS. */
  readonly rows: readonly BindingRow[];
};

/** Backward-compatible alias for `ShortcutSpec`. */
export type ShortcutDefinition = ShortcutSpec;

/** Command menu row shape. */
export type ShortcutListItem = { label: string; keys: string[] };

/** Pure structural subset of `KeyboardEvent` (no DOM globals required). */
export type KeyEventLike = {
  readonly key: string;
  readonly code?: string;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
};

/** OS-global Quick Notes shortcut specification (mirrored with Rust `src-tauri/src/shortcuts.rs`). */
export type GlobalShortcutSpec = {
  readonly action: "newNote" | "toggleRecord" | "openNotes";
  readonly deepLink: `rumik://notes/${string}`;
  readonly defaultAccelerator: Readonly<Record<ShortcutOs, string | null>>;
  readonly label: string;
  readonly description: string;
  readonly i18nKey: `shortcuts.actions.${"newNote" | "toggleRecord" | "openNotes"}`;
};
