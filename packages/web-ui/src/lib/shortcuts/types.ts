/** The two apps that share the rail; each has its own defaults. */
export type ShortcutApp = "web" | "desktop";

/** The operating system family a default depends on. `mac` uses Command where `other` uses Ctrl. */
export type ShortcutOs = "mac" | "other";

/**
 * One key press. `key` is a `KeyboardEvent.key` value (letters in lower case), or a digit range
 * such as `"1-8"`. `mod` is Command on macOS and Ctrl elsewhere; `ctrl` is the Control key itself.
 * Without `mod`, `ctrl` or `alt`, `shift` is ignored: a capital letter, or a `/` that needs Shift
 * on some layouts, is only how the key is typed. With one of them, `shift` must match exactly.
 */
export type KeyBinding = {
  type: "key";
  key: string;
  mod?: true;
  ctrl?: true;
  alt?: true;
  shift?: true;
};

/** Keys pressed one after the other, such as `G` then `I`. */
export type SequenceBinding = { type: "sequence"; keys: readonly string[] };

export type Binding = KeyBinding | SequenceBinding;

/**
 * A binding and where it applies. A row with no `apps` applies to both apps; one with no `os`
 * applies to both. `native` marks a key the operating system's menu owns (macOS `Cmd+W`): it is
 * listed and checked for conflicts, but the page never matches it.
 */
export type BindingRow = {
  apps?: readonly ShortcutApp[];
  os?: ShortcutOs;
  binding: Binding;
  native?: true;
};

export type ShortcutDefinition = {
  id: string;
  /** What the command menu's list says. */
  label: string;
  /** A per-app wording of `label`, where the apps differ (the same key does different things). */
  labels?: Partial<Record<ShortcutApp, string>>;
  /** The apps whose command menu lists the shortcut. */
  menu?: readonly ShortcutApp[];
  /** How the onboarding keyboard lesson words it. */
  lesson?: string;
  rows: readonly BindingRow[];
};
