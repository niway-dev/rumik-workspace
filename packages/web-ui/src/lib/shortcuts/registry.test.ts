import { describe, expect, it } from "vitest";
import {
  SHORTCUTS,
  assertNoConflicts,
  bindingKeys,
  findShortcutConflicts,
  lessonLabel,
  menuShortcuts,
  osOfPlatform,
  rowsFor,
  shortcutKeys,
} from "./registry";
import type { ShortcutDefinition } from "./types";

const ids = SHORTCUTS.map((definition) => definition.id);

describe("the shortcut table", () => {
  it("holds every shortcut the apps handle today", () => {
    expect(ids).toEqual([
      "command-menu",
      "create-issue",
      "new-menu",
      "new-note",
      "search-issues",
      "search-settings",
      "go-home",
      "go-inbox",
      "go-issues",
      "go-docs",
      "go-notes",
      "go-calendar",
      "go-settings",
      "tab-new",
      "tab-reopen",
      "tab-close",
      "tab-switch",
      "tab-last",
      "tab-next",
      "tab-previous",
      "history-back",
      "history-forward",
      "settings",
      "layout-board",
      "layout-list",
      "peek-next",
      "peek-previous",
      "toggle-select",
      "select-all",
      "set-status",
      "set-priority",
      "set-assignee",
      "submit",
      "copy-branch",
      "docs-sidebar-toggle",
      "merge-choose-published",
      "merge-choose-mine",
      "merge-choose-both",
      "merge-write-own",
      "merge-next",
      "merge-previous",
      "merge-undo",
      "close",
    ]);
  });

  it("binds no key twice on one app and operating system", () => {
    expect(findShortcutConflicts(SHORTCUTS)).toEqual([]);
  });

  it("gives every entry at least one binding somewhere", () => {
    for (const definition of SHORTCUTS) expect(definition.rows.length).toBeGreaterThan(0);
  });

  it("keeps the web build clear of the browser's own keys: no Cmd+N, no Cmd/Alt digit chord", () => {
    for (const os of ["mac", "other"] as const) {
      for (const definition of SHORTCUTS) {
        for (const row of rowsFor(definition, "web", os)) {
          const { binding } = row;
          if (binding.type !== "key") continue;
          const modified = binding.mod === true || binding.alt === true || binding.ctrl === true;
          if (modified && /\d/.test(binding.key)) {
            throw new Error(`web ${os}: ${definition.id} binds a digit with a modifier`);
          }
          if (binding.mod === true && binding.key === "n") {
            throw new Error(`web ${os}: ${definition.id} binds Cmd/Ctrl+N`);
          }
        }
      }
    }
  });

  it("binds Create issue to C on both apps and the New menu to N on the web and Cmd/Ctrl+N on the desktop", () => {
    expect(shortcutKeys("create-issue", "web", "mac")).toEqual(["C"]);
    expect(shortcutKeys("create-issue", "desktop", "mac")).toEqual(["C"]);
    expect(shortcutKeys("create-issue", "desktop", "other")).toEqual(["C"]);
    expect(shortcutKeys("new-menu", "web", "mac")).toEqual(["N"]);
    expect(shortcutKeys("new-menu", "desktop", "mac")).toEqual(["⌘", "N"]);
    expect(shortcutKeys("new-menu", "desktop", "other")).toEqual(["Ctrl", "N"]);
  });

  it("binds S, P and A to status, priority and assignee on both apps", () => {
    for (const app of ["web", "desktop"] as const) {
      for (const os of ["mac", "other"] as const) {
        expect(shortcutKeys("set-status", app, os)).toEqual(["S"]);
        expect(shortcutKeys("set-priority", app, os)).toEqual(["P"]);
        expect(shortcutKeys("set-assignee", app, os)).toEqual(["A"]);
      }
    }
  });

  it("binds new-note to Cmd/Ctrl+Shift+N on the desktop only", () => {
    expect(shortcutKeys("new-note", "desktop", "mac")).toEqual(["⌘", "⇧", "N"]);
    expect(shortcutKeys("new-note", "desktop", "other")).toEqual(["Ctrl", "⇧", "N"]);
    expect(shortcutKeys("new-note", "web", "mac")).toBeNull();
    expect(shortcutKeys("new-note", "web", "other")).toBeNull();
  });

  it("keeps the tab chords on the desktop only", () => {
    for (const id of ["tab-new", "tab-switch", "tab-last", "tab-next", "settings"] as const) {
      expect(shortcutKeys(id, "web", "mac")).toBeNull();
      expect(shortcutKeys(id, "desktop", "mac")).not.toBeNull();
    }
  });
});

describe("conflicts", () => {
  const entry = (id: string, key: string, extra: object = {}): ShortcutDefinition => ({
    id,
    scope: "global",
    label: id,
    description: id,
    i18nKey: `shortcuts.inApp.${id}`,
    rows: [{ binding: { type: "key", key, ...extra } }],
  });

  it("rejects two entries bound to the same key on one app and operating system", () => {
    const table = [entry("a", "x"), entry("b", "x")];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "mac",
      signature: "x",
      ids: ["a", "b"],
    });
    expect(() => assertNoConflicts(table)).toThrow(/a and b/);
  });

  it("treats Cmd on macOS and Ctrl elsewhere as the same mod key", () => {
    const table = [entry("a", "t", { mod: true }), entry("b", "t", { ctrl: true })];
    expect(findShortcutConflicts(table).map(({ os }) => os)).toEqual(["other", "other"]);
  });

  it("allows the same key on different apps or operating systems", () => {
    const table: ShortcutDefinition[] = [
      { ...entry("a", "x"), rows: [{ apps: ["web"], binding: { type: "key", key: "x" } }] },
      { ...entry("b", "x"), rows: [{ apps: ["desktop"], binding: { type: "key", key: "x" } }] },
      { ...entry("c", "y"), rows: [{ os: "mac", binding: { type: "key", key: "y" } }] },
      { ...entry("d", "y"), rows: [{ os: "other", binding: { type: "key", key: "y" } }] },
    ];
    expect(findShortcutConflicts(table)).toEqual([]);
  });

  it("finds a digit range that overlaps a single digit", () => {
    const table = [entry("range", "1-8", { mod: true }), entry("one", "3", { mod: true })];
    expect(findShortcutConflicts(table).length).toBeGreaterThan(0);
  });

  it("finds two chords with the same keys, and a repeated id", () => {
    const chord = (id: string): ShortcutDefinition => ({
      id,
      scope: "navigation",
      label: id,
      description: id,
      i18nKey: `shortcuts.inApp.${id}`,
      rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
    });
    expect(() => assertNoConflicts([chord("a"), chord("b")])).toThrow();
    expect(() => assertNoConflicts([chord("a"), chord("a")])).toThrow(/twice/);
  });

  it("keeps a bare key off the first key of every real chord, on each app and system", () => {
    const first = new Set<string>();
    for (const definition of SHORTCUTS as readonly ShortcutDefinition[]) {
      for (const row of definition.rows) {
        if (row.binding.type === "sequence") first.add(row.binding.keys[0]!.toLowerCase());
      }
    }
    expect([...first]).toEqual(["g"]);
    for (const app of ["web", "desktop"] as const) {
      for (const os of ["mac", "other"] as const) {
        const bare = (SHORTCUTS as readonly ShortcutDefinition[])
          .flatMap((definition) => rowsFor(definition, app, os))
          .flatMap((row) => (row.binding.type === "key" ? [row.binding] : []))
          .filter((binding) => !binding.mod && !binding.ctrl && !binding.alt)
          .map((binding) => binding.key.toLowerCase());
        expect(bare).not.toContain("g");
      }
    }
  });

  it("finds a bare key that is also the first key of a chord", () => {
    const table: ShortcutDefinition[] = [
      entry("bare-g", "g"),
      {
        ...entry("go", "g"),
        rows: [{ binding: { type: "sequence", keys: ["g", "i"] } }],
      },
    ];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "mac",
      signature: "g",
      ids: ["bare-g", "go"],
    });
    expect(() => assertNoConflicts(table)).toThrow(/bare-g and go/);
  });

  it("lets a chord start on a key another app or a modifier chord uses", () => {
    const table: ShortcutDefinition[] = [
      entry("mod-g", "g", { mod: true }),
      {
        ...entry("desk-g", "g"),
        rows: [{ apps: ["desktop"], binding: { type: "key", key: "g" } }],
      },
      {
        ...entry("go", "g"),
        rows: [{ apps: ["web"], binding: { type: "sequence", keys: ["g", "i"] } }],
      },
    ];
    expect(findShortcutConflicts(table)).toEqual([]);
  });

  it("ignores shift on a bare key, since it only types the capital", () => {
    const table = [entry("a", "c"), entry("b", "c", { shift: true })];
    expect(findShortcutConflicts(table).length).toBeGreaterThan(0);
  });
});

describe("keys shown in a list", () => {
  it("spells the modifiers for each operating system", () => {
    expect(bindingKeys({ type: "key", key: "t", mod: true, shift: true }, "mac")).toEqual([
      "⌘",
      "⇧",
      "T",
    ]);
    expect(bindingKeys({ type: "key", key: "t", mod: true, shift: true }, "other")).toEqual([
      "Ctrl",
      "⇧",
      "T",
    ]);
    expect(bindingKeys({ type: "key", key: "ArrowRight", mod: true, alt: true }, "mac")).toEqual([
      "⌘",
      "⌥",
      "→",
    ]);
    expect(bindingKeys({ type: "sequence", keys: ["g", "i"] }, "mac")).toEqual(["G", "I"]);
  });

  it("recognises the platform", () => {
    expect(osOfPlatform("MacIntel")).toBe("mac");
    expect(osOfPlatform("Linux x86_64")).toBe("other");
    expect(osOfPlatform("Win32")).toBe("other");
  });
});

describe("the command menu's list", () => {
  it("is the web list: what it showed before the registry, plus the area chords", () => {
    expect(menuShortcuts("web", "mac")).toEqual([
      { label: "Command menu", keys: ["⌘", "K"] },
      { label: "Create issue", keys: ["C"] },
      { label: "New (Issue, Doc, Note)", keys: ["N"] },
      { label: "Search issues (on a team's issues)", keys: ["/"] },
      { label: "Go to Home", keys: ["G", "H"] },
      { label: "Go to Inbox", keys: ["G", "B"] },
      { label: "Go to Issues", keys: ["G", "I"] },
      { label: "Go to Docs", keys: ["G", "D"] },
      { label: "Go to Notes", keys: ["G", "N"] },
      { label: "Go to Calendar", keys: ["G", "C"] },
      { label: "Go to Settings", keys: ["G", "S"] },
      { label: "Select the focused issue (on a team's issues)", keys: ["X"] },
      { label: "Select all issues (on a team's issues)", keys: ["⌘", "A"] },
      { label: "Submit the new issue", keys: ["⌘", "↵"] },
      { label: "Copy the branch name (in an issue peek)", keys: ["⌘", "⇧", "."] },
      { label: "Hide the docs sidebar (on docs)", keys: ["⌘", "\\"] },
      { label: "Close", keys: ["Esc"] },
    ]);
    expect(menuShortcuts("web", "other")[0]).toEqual({
      label: "Command menu",
      keys: ["Ctrl", "K"],
    });
  });

  it("is the list the desktop showed before the registry, plus the area chords", () => {
    for (const [os, mod] of [
      ["mac", "⌘"],
      ["other", "Ctrl"],
    ] as const) {
      expect(menuShortcuts("desktop", os)).toEqual([
        { label: "Command menu", keys: [mod, "K"] },
        { label: "Create issue", keys: ["C"] },
        { label: "New (Issue, Doc, Note, Record a meeting)", keys: [mod, "N"] },
        { label: "New note", keys: [mod, "⇧", "N"] },
        { label: "Go to Home", keys: ["G", "H"] },
        { label: "Go to Inbox", keys: ["G", "B"] },
        { label: "Go to Issues", keys: ["G", "I"] },
        { label: "Go to Docs", keys: ["G", "D"] },
        { label: "Go to Notes", keys: ["G", "N"] },
        { label: "Go to Calendar", keys: ["G", "C"] },
        { label: "Go to Settings", keys: ["G", "S"] },
        { label: "New tab", keys: [mod, "T"] },
        { label: "Reopen the closed tab", keys: [mod, "⇧", "T"] },
        { label: "Close the tab", keys: [mod, "W"] },
        { label: "Switch to tab 1 to 8", keys: [mod, "1-8"] },
        { label: "Switch to the last tab", keys: [mod, "9"] },
        { label: "Next tab", keys: ["Ctrl", "Tab"] },
        { label: "Previous tab", keys: ["Ctrl", "⇧", "Tab"] },
        { label: "Back", keys: [mod, "["] },
        { label: "Forward", keys: [mod, "]"] },
        { label: "Settings", keys: [mod, ","] },
        { label: "Board layout (on a team's issues)", keys: ["B"] },
        { label: "List layout (on a team's issues)", keys: ["L"] },
        { label: "Select the focused issue (on a team's issues)", keys: ["X"] },
        { label: "Select all issues (on a team's issues)", keys: [mod, "A"] },
        { label: "Submit the new issue", keys: [mod, "↵"] },
        { label: "Close", keys: ["Esc"] },
      ]);
    }
  });
});

describe("the onboarding keyboard lesson", () => {
  it("words the real shortcuts from the table", () => {
    expect(lessonLabel("create-issue")).toBe("Create a new issue");
    expect(lessonLabel("new-menu")).toBe("Open the New menu");
    expect(lessonLabel("command-menu")).toBe("Open the command menu");
    expect(lessonLabel("search-issues")).toBe("Search everything, locally");
  });

  it("refuses an entry that has no lesson wording", () => {
    expect(() => lessonLabel("tab-new")).toThrow(/no lesson/);
  });
});
