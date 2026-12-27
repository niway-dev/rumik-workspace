import { describe, expect, it } from "vitest";
import {
  SHORTCUT_CATALOG,
  SHORTCUT_KEYS,
  SHORTCUT_LIST,
  SHORTCUTS,
  lessonShortcuts,
  menuShortcuts,
  resolveShortcut,
  shortcutById,
  shortcutCrossOsLabel,
  shortcutKeys,
  shortcutKeysLabel,
} from "..";

const ids = SHORTCUTS.map((definition) => definition.id);

describe("SHORTCUT_CATALOG", () => {
  it("holds every shortcut the apps handle today, in command menu order", () => {
    expect(SHORTCUT_KEYS).toHaveLength(43);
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
    expect(SHORTCUT_LIST).toHaveLength(SHORTCUT_KEYS.length);
    expect(SHORTCUT_KEYS[0]).toBe("commandMenu");
    expect(SHORTCUT_CATALOG.createIssue.commandId).toBe("new-issue");
  });

  it("resolves an entry by camelCase key or kebab-case id, and throws on unknown", () => {
    expect(resolveShortcut("createIssue").id).toBe("create-issue");
    expect(resolveShortcut("create-issue").label).toBe("Create issue");
    expect(shortcutById("go-issues").id).toBe("go-issues");
    expect(() => resolveShortcut("nope" as never)).toThrow(/Unknown shortcut/);
  });

  it("gives every entry at least one binding somewhere and an i18n key", () => {
    for (const definition of SHORTCUT_LIST) {
      expect(definition.rows.length).toBeGreaterThan(0);
      expect(definition.i18nKey).toBe(
        `shortcuts.inApp.${definition.id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())}`,
      );
    }
  });
});

describe("formatting helpers", () => {
  it("keeps the web build clear of the browser's own keys: no Cmd+N, no Cmd/Alt digit chord", () => {
    for (const os of ["mac", "other"] as const) {
      for (const definition of SHORTCUT_LIST) {
        for (const row of definition.rows) {
          if (row.apps !== undefined && !row.apps.includes("web")) continue;
          if (row.os !== undefined && row.os !== os) continue;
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
    expect(shortcutKeys("createIssue", "web", "mac")).toEqual(["C"]);
    expect(shortcutKeys("createIssue", "desktop", "mac")).toEqual(["C"]);
    expect(shortcutKeys("createIssue", "desktop", "other")).toEqual(["C"]);
    expect(shortcutKeys("newMenu", "web", "mac")).toEqual(["N"]);
    expect(shortcutKeys("newMenu", "desktop", "mac")).toEqual(["⌘", "N"]);
    expect(shortcutKeys("newMenu", "desktop", "other")).toEqual(["Ctrl", "N"]);
  });

  it("keeps the tab chords on the desktop only", () => {
    for (const id of ["tabNew", "tabSwitch", "tabLast", "tabNext", "settings"] as const) {
      expect(shortcutKeys(id, "web", "mac")).toBeNull();
      expect(shortcutKeys(id, "desktop", "mac")).not.toBeNull();
    }
  });

  it("keeps the copy-branch tooltip OS-neutral", () => {
    expect(shortcutCrossOsLabel("copyBranch", "web")).toBe("Ctrl/⌘ Shift .");
  });

  it("gives Status, Priority and Assignee the same labels on web and desktop", () => {
    for (const ref of ["setStatus", "setPriority", "setAssignee"] as const) {
      expect(shortcutCrossOsLabel(ref, "desktop")).toBe(shortcutCrossOsLabel(ref, "web"));
      for (const os of ["mac", "other"] as const) {
        expect(shortcutKeysLabel(ref, "desktop", os)).toBe(shortcutKeysLabel(ref, "web", os));
      }
    }
  });

  it("binds New note to Cmd/Ctrl+Shift+N on the desktop only", () => {
    expect(shortcutKeys("new-note", "desktop", "mac")).toEqual(["⌘", "⇧", "N"]);
    expect(shortcutKeys("new-note", "desktop", "other")).toEqual(["Ctrl", "⇧", "N"]);
    expect(shortcutKeys("new-note", "web", "mac")).toBeNull();
    expect(shortcutKeys("new-note", "web", "other")).toBeNull();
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

  it("accepts a label resolver for localization", () => {
    expect(menuShortcuts("web", "mac", (spec) => `t:${spec.id}`)[0]).toEqual({
      label: "t:command-menu",
      keys: ["⌘", "K"],
    });
  });
});

describe("the onboarding keyboard lesson", () => {
  it("returns the four lessons in canonical order with their keys and wording", () => {
    expect(lessonShortcuts("web", "mac")).toEqual([
      { id: "create", shortcutId: "create-issue", keys: ["C"], label: "Create a new issue" },
      {
        id: "command",
        shortcutId: "command-menu",
        keys: ["⌘", "K"],
        label: "Open the command menu",
      },
      {
        id: "search",
        shortcutId: "search-issues",
        keys: ["/"],
        label: "Search everything, locally",
      },
      { id: "issues", shortcutId: "go-issues", keys: ["G", "I"], label: "Go to Issues" },
    ]);
  });

  it("uses the desktop lesson order with Go to Home and never emits empty keys", () => {
    const lessons = lessonShortcuts("desktop", "mac");
    expect(lessons).toEqual([
      { id: "create", shortcutId: "create-issue", keys: ["C"], label: "Create a new issue" },
      {
        id: "command",
        shortcutId: "command-menu",
        keys: ["⌘", "K"],
        label: "Open the command menu",
      },
      { id: "home", shortcutId: "go-home", keys: ["G", "H"], label: "Go to Home" },
      { id: "issues", shortcutId: "go-issues", keys: ["G", "I"], label: "Go to Issues" },
    ]);
    for (const lesson of lessons) {
      expect(lesson.keys.length).toBeGreaterThan(0);
    }
  });
});
