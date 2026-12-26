import { SHORTCUTS, areaOfDesktopKind, type ShortcutDefinition } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";
import type { DesktopLocation } from "../desktop-location";
import { shortcutFor, type Shortcut } from "../shortcuts";

/** A range key such as `1-8` stands for each digit in it. */
function expandKey(key: string): string[] {
  const range = /^(\d)-(\d)$/.exec(key);
  if (range === null) return [key];
  return Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) =>
    String(Number(range[1]) + i),
  );
}

/** What `shortcutFor` answers for each registry id the tabs own. */
const TAB_SHORTCUTS: Record<string, (key: string) => Shortcut> = {
  "tab-new": () => ({ type: "new-tab" }),
  "tab-reopen": () => ({ type: "reopen" }),
  "tab-close": () => ({ type: "close" }),
  "tab-switch": (key) => ({ type: "switch", index: Number(key) - 1 }),
  "tab-last": () => ({ type: "switch-last" }),
  "tab-next": () => ({ type: "step", by: 1 }),
  "tab-previous": () => ({ type: "step", by: -1 }),
  "history-back": () => ({ type: "history", by: -1 }),
  "history-forward": () => ({ type: "history", by: 1 }),
  settings: () => ({ type: "settings" }),
  "new-menu": () => ({ type: "new-menu" }),
  "new-note": () => ({ type: "new-note" }),
  "command-menu": () => ({ type: "command-menu" }),
};

describe("the desktop's tab shortcuts match the shortcut registry", () => {
  for (const os of ["mac", "other"] as const) {
    it(`every desktop binding of a tab shortcut is read the same way on ${os === "mac" ? "macOS" : "another system"}`, () => {
      const mac = os === "mac";
      let checked = 0;
      for (const definition of SHORTCUTS as readonly ShortcutDefinition[]) {
        const expected = TAB_SHORTCUTS[definition.id];
        if (expected === undefined) continue;
        for (const row of definition.rows) {
          if (row.apps !== undefined && !row.apps.includes("desktop")) continue;
          if (row.os !== undefined && row.os !== os) continue;
          const { binding } = row;
          if (binding.type !== "key") continue;
          for (const key of expandKey(binding.key)) {
            const event = new KeyboardEvent("keydown", {
              key,
              metaKey: binding.mod === true && mac,
              ctrlKey: (binding.mod === true && !mac) || binding.ctrl === true,
              altKey: binding.alt === true,
              shiftKey: binding.shift === true,
            });
            // The native menu owns Cmd+W on macOS: the webview never reads it.
            const want = row.native === true ? null : expected(key);
            expect(shortcutFor(event, mac), `${definition.id} / ${key}`).toEqual(want);
            checked += 1;
          }
        }
      }
      expect(checked).toBeGreaterThan(15);
    });
  }
});

describe("every desktop location kind belongs to an area", () => {
  // A `Record` over the union's kinds: a new kind fails the type-check until it is listed here.
  const KINDS: Record<DesktopLocation["kind"], true> = {
    "team-issues": true,
    "issues-empty": true,
    settings: true,
    inbox: true,
    home: true,
    "my-day": true,
    docs: true,
    notes: true,
    workspace: true,
    team: true,
    sprints: true,
    calendar: true,
    trash: true,
  };

  it("maps each kind, with the areas the design names", () => {
    const areas = Object.fromEntries(
      Object.keys(KINDS).map((kind) => [kind, areaOfDesktopKind(kind)]),
    );
    expect(areas).toEqual({
      "team-issues": "issues",
      "issues-empty": "issues",
      settings: "settings",
      inbox: "inbox",
      home: "home",
      "my-day": "home",
      docs: "docs",
      notes: "notes",
      workspace: "settings",
      team: "issues",
      sprints: "issues",
      calendar: "calendar",
      trash: "issues",
    });
  });
});
