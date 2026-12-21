import { describe, expect, it } from "vitest";
import { GLOBAL_SHORTCUT_ACTIONS, GLOBAL_SHORTCUT_CATALOG } from "..";

describe("GLOBAL_SHORTCUT_CATALOG", () => {
  it("holds the three OS-global Quick Notes actions with unique deep links", () => {
    expect(GLOBAL_SHORTCUT_ACTIONS).toEqual(["newNote", "toggleRecord", "openNotes"]);
    const specs = Object.values(GLOBAL_SHORTCUT_CATALOG);
    expect(specs).toHaveLength(3);
    expect(new Set(specs.map((spec) => spec.deepLink)).size).toBe(3);
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const spec = GLOBAL_SHORTCUT_CATALOG[action];
      expect(spec.action).toBe(action);
      expect(spec.deepLink).toMatch(/^rumik:\/\/notes\//);
      expect(spec.i18nKey).toBe(`shortcuts.actions.${action}`);
      expect(spec.label.length).toBeGreaterThan(0);
      expect(spec.description.length).toBeGreaterThan(0);
    }
  });

  it("matches the i18n English copy verbatim", () => {
    expect(GLOBAL_SHORTCUT_CATALOG.newNote.label).toBe("New Quick Note");
    expect(GLOBAL_SHORTCUT_CATALOG.newNote.description).toBe(
      "Opens a new private note, ready to type.",
    );
    expect(GLOBAL_SHORTCUT_CATALOG.toggleRecord.label).toBe("Toggle dictation");
    expect(GLOBAL_SHORTCUT_CATALOG.toggleRecord.description).toBe(
      "Starts or stops dictation in a new note. While dictation is off in Settings, it only opens the note.",
    );
    expect(GLOBAL_SHORTCUT_CATALOG.openNotes.label).toBe("Open Notes");
    expect(GLOBAL_SHORTCUT_CATALOG.openNotes.description).toBe("Shows your notes.");
  });

  it("defines per-OS defaults for newNote and toggleRecord, and none for openNotes", () => {
    for (const key of ["newNote", "toggleRecord"] as const) {
      expect(GLOBAL_SHORTCUT_CATALOG[key].defaultAccelerator.mac).toBeTruthy();
      expect(GLOBAL_SHORTCUT_CATALOG[key].defaultAccelerator.other).toBeTruthy();
    }
    expect(GLOBAL_SHORTCUT_CATALOG.openNotes.defaultAccelerator).toEqual({
      mac: null,
      other: null,
    });
  });
});
