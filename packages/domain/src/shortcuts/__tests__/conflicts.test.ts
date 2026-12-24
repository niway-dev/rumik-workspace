import { describe, expect, it } from "vitest";
import { assertNoConflicts, findShortcutConflicts, SHORTCUT_LIST, type ShortcutSpec } from "..";

const spec = (id: string, key: string, extra: object = {}): ShortcutSpec => ({
  id,
  scope: "global",
  label: id,
  description: id,
  i18nKey: `shortcuts.inApp.${id}`,
  rows: [{ binding: { type: "key", key, ...extra } }],
});

const chord = (id: string, keys: string[]): ShortcutSpec => ({
  id,
  scope: "global",
  label: id,
  description: id,
  i18nKey: `shortcuts.inApp.${id}`,
  rows: [{ binding: { type: "sequence", keys } }],
});

describe("the shortcut table", () => {
  it("binds no key twice on one app and operating system", () => {
    expect(findShortcutConflicts(SHORTCUT_LIST)).toEqual([]);
  });

  it("keeps a bare key off the first key of every real chord, on each app and system", () => {
    const first = new Set<string>();
    for (const definition of SHORTCUT_LIST) {
      for (const row of definition.rows) {
        if (row.binding.type === "sequence") first.add(row.binding.keys[0]!.toLowerCase());
      }
    }
    expect([...first]).toEqual(["g"]);
  });
});

describe("conflict detection", () => {
  it("rejects two entries bound to the same key on one app and operating system", () => {
    const table = [spec("a", "x"), spec("b", "x")];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "mac",
      signature: "x",
      ids: ["a", "b"],
    });
    expect(() => assertNoConflicts(table)).toThrow(/a and b/);
  });

  it("treats Cmd on macOS and Ctrl elsewhere as the same mod key", () => {
    const table = [spec("a", "t", { mod: true }), spec("b", "t", { ctrl: true })];
    expect(findShortcutConflicts(table).map(({ os }) => os)).toEqual(["other", "other"]);
  });

  it("allows the same key on different apps or operating systems", () => {
    const table: ShortcutSpec[] = [
      { ...spec("a", "x"), rows: [{ apps: ["web"], binding: { type: "key", key: "x" } }] },
      { ...spec("b", "x"), rows: [{ apps: ["desktop"], binding: { type: "key", key: "x" } }] },
      { ...spec("c", "y"), rows: [{ os: "mac", binding: { type: "key", key: "y" } }] },
      { ...spec("d", "y"), rows: [{ os: "other", binding: { type: "key", key: "y" } }] },
    ];
    expect(findShortcutConflicts(table)).toEqual([]);
  });

  it("finds a digit range that overlaps a single digit", () => {
    const table = [spec("range", "1-8", { mod: true }), spec("one", "3", { mod: true })];
    expect(findShortcutConflicts(table).length).toBeGreaterThan(0);
  });

  it("finds two chords with the same keys, and a repeated id", () => {
    expect(() => assertNoConflicts([chord("a", ["g", "i"]), chord("b", ["g", "i"])])).toThrow();
    expect(() => assertNoConflicts([chord("a", ["g", "i"]), chord("a", ["g", "i"])])).toThrow(
      /twice/,
    );
  });

  it("finds a repeated i18n key", () => {
    const table: ShortcutSpec[] = [
      { ...spec("a", "x"), i18nKey: "shortcuts.inApp.same" },
      { ...spec("b", "y"), i18nKey: "shortcuts.inApp.same" },
    ];
    expect(() => assertNoConflicts(table)).toThrow(/i18n key/);
  });

  it("finds an alias or shared physical code that overlaps another binding", () => {
    const copyBranch = spec("copy", ".", {
      mod: true,
      shift: true,
      codes: ["Period"],
      aliases: [">"],
    });
    expect(
      findShortcutConflicts([copyBranch, spec("greater", ">", { mod: true, shift: true })]).length,
    ).toBeGreaterThan(0);
    expect(
      findShortcutConflicts([
        copyBranch,
        spec("other-code", ":", { mod: true, shift: true, codes: ["Period"] }),
      ]),
    ).toContainEqual({
      app: "web",
      os: "mac",
      signature: "meta+shift+code:period",
      ids: ["copy", "other-code"],
    });
  });

  it("finds a bare key that is also the first key of a chord", () => {
    const table = [spec("bare-g", "g"), chord("go", ["g", "i"])];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "mac",
      signature: "g",
      ids: ["bare-g", "go"],
    });
    expect(() => assertNoConflicts(table)).toThrow(/bare-g and go/);
  });

  it("checks every chord that starts with the same key, whatever scope the first one has", () => {
    const table: ShortcutSpec[] = [
      { ...spec("bare-g", "g"), scope: "merge" },
      { ...chord("issues-go", ["g", "i"]), scope: "issues" },
      chord("global-go", ["g", "h"]),
    ];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "mac",
      signature: "g",
      ids: ["bare-g", "global-go"],
    });
  });

  it("lets a chord start on a key another app or a modifier chord uses", () => {
    const table: ShortcutSpec[] = [
      spec("mod-g", "g", { mod: true }),
      { ...spec("desk-g", "g"), rows: [{ apps: ["desktop"], binding: { type: "key", key: "g" } }] },
      {
        ...chord("go", ["g", "i"]),
        rows: [{ apps: ["web"], binding: { type: "sequence", keys: ["g", "i"] } }],
      },
    ];
    expect(findShortcutConflicts(table)).toEqual([]);
  });

  it("deduplicates mod+ctrl on other systems so it conflicts with ctrl alone", () => {
    const table = [spec("a", "x", { mod: true, ctrl: true }), spec("b", "x", { ctrl: true })];
    expect(findShortcutConflicts(table)).toContainEqual({
      app: "web",
      os: "other",
      signature: "ctrl+x",
      ids: ["a", "b"],
    });
    expect(findShortcutConflicts(table).every(({ os }) => os === "other")).toBe(true);
  });

  it("ignores shift on a bare key, since it only types the capital", () => {
    const table = [spec("a", "c"), spec("b", "c", { shift: true })];
    expect(findShortcutConflicts(table).length).toBeGreaterThan(0);
  });

  it("allows the same key on mutually exclusive screen scopes, but rejects overlapping scopes", () => {
    const exclusive: ShortcutSpec[] = [
      { ...spec("issue-next", "j"), scope: "issues" },
      { ...spec("merge-next", "j"), scope: "merge" },
    ];
    expect(findShortcutConflicts(exclusive)).toEqual([]);

    const overlapping: ShortcutSpec[] = [
      { ...spec("doc-key", "x"), scope: "docs" },
      { ...spec("merge-key", "x"), scope: "merge" },
    ];
    expect(findShortcutConflicts(overlapping).length).toBeGreaterThan(0);

    const globalOverlap: ShortcutSpec[] = [
      { ...spec("global-key", "x"), scope: "global" },
      { ...spec("merge-key", "x"), scope: "merge" },
    ];
    expect(findShortcutConflicts(globalOverlap).length).toBeGreaterThan(0);
  });
});
