import {
  GLOBAL_SHORTCUT_ACTIONS,
  GLOBAL_SHORTCUT_CATALOG,
  SHORTCUT_CATALOG,
  SHORTCUT_KEYS,
  type ShortcutSpec,
} from "@rumik/domain/shortcuts";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";

type Messages = Record<string, unknown>;

const enMessages = en as Messages;
const esMessages = es as Messages;

function at(catalog: Messages, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((current, part) => {
    if (current === null || typeof current !== "object") return undefined;
    return (current as Messages)[part];
  }, catalog);
}

function entryOf(catalog: Messages, key: string): Messages {
  const value = at(catalog, `shortcuts.inApp.${key}`);
  expect(value, `missing shortcuts.inApp.${key}`).toBeTypeOf("object");
  return value as Messages;
}

describe("shortcuts.inApp catalog parity", () => {
  it("defines non-empty labels and descriptions for every shortcut in en and es", () => {
    for (const key of SHORTCUT_KEYS) {
      for (const catalog of [enMessages, esMessages]) {
        const entry = entryOf(catalog, key);
        expect(entry.label, `${key}.label`).toBeTypeOf("string");
        expect((entry.label as string).length, `${key}.label`).toBeGreaterThan(0);
        expect(entry.description, `${key}.description`).toBeTypeOf("string");
        expect((entry.description as string).length, `${key}.description`).toBeGreaterThan(0);
      }
    }
  });

  it("points every catalog i18nKey at its entry and keeps the English labels in sync", () => {
    for (const key of SHORTCUT_KEYS) {
      const spec: ShortcutSpec = SHORTCUT_CATALOG[key];
      expect(spec.i18nKey).toBe(`shortcuts.inApp.${key}`);
      for (const catalog of [enMessages, esMessages]) {
        expect(at(catalog, spec.i18nKey), `${key} via ${spec.i18nKey}`).toBeTypeOf("object");
      }
      const entry = entryOf(enMessages, key);
      expect(entry.label).toBe(spec.label);
      expect(entry.description).toBe(spec.description);
      if (spec.labels?.web !== undefined) expect(entry.webLabel).toBe(spec.labels.web);
      if (spec.labels?.desktop !== undefined) expect(entry.desktopLabel).toBe(spec.labels.desktop);
      if (spec.lesson !== undefined) expect(entry.lesson).toBe(spec.lesson);
    }
  });

  it("has no orphan keys under shortcuts.inApp", () => {
    const expected = [...SHORTCUT_KEYS].sort();
    for (const catalog of [enMessages, esMessages]) {
      const inApp = at(catalog, "shortcuts.inApp") as Messages;
      expect(Object.keys(inApp).sort()).toEqual(expected);
    }
  });
});

describe("shortcuts.actions global parity", () => {
  it("defines label and hint for every OS-global action through its i18nKey", () => {
    for (const action of GLOBAL_SHORTCUT_ACTIONS) {
      const spec = GLOBAL_SHORTCUT_CATALOG[action];
      expect(spec.action).toBe(action);
      expect(spec.i18nKey).toBe(`shortcuts.actions.${action}`);
      const enRaw = at(enMessages, spec.i18nKey);
      expect(enRaw, `en ${spec.i18nKey}`).toBeTypeOf("object");
      const enEntry = enRaw as Messages;
      expect(enEntry.label, `en ${action}.label`).toBe(spec.label);
      expect(enEntry.hint, `en ${action}.hint`).toBe(spec.description);
      const esRaw = at(esMessages, spec.i18nKey);
      expect(esRaw, `es ${spec.i18nKey}`).toBeTypeOf("object");
      const esEntry = esRaw as Messages;
      for (const field of ["label", "hint"] as const) {
        const value = esEntry[field];
        expect(value, `es ${action}.${field}`).toBeTypeOf("string");
        expect((value as string).length, `es ${action}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it("has no extra action entries beyond GLOBAL_SHORTCUT_CATALOG", () => {
    for (const catalog of [enMessages, esMessages]) {
      const actions = at(catalog, "shortcuts.actions") as Messages;
      expect(Object.keys(actions).sort()).toEqual([...GLOBAL_SHORTCUT_ACTIONS].sort());
    }
  });
});

describe("home empty-state placeholders", () => {
  it("keeps the {key} placeholder in both languages instead of a hardcoded key", () => {
    for (const catalog of [enMessages, esMessages]) {
      for (const key of ["emptySprints", "emptyAssigned", "emptyCreated"]) {
        const text = at(catalog, `home.${key}`);
        expect(text, `home.${key}`).toBeTypeOf("string");
        expect(text).toContain("{key}");
      }
    }
  });
});
