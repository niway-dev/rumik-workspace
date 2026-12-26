import { toUiMessages, UI_COPY } from "@rumik/web-ui/copy";
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";

type Leaf = { key: string; value: unknown };

function leavesOf(tree: object, prefix = ""): Leaf[] {
  return Object.entries(tree).flatMap(([name, value]) => {
    const key = prefix === "" ? name : `${prefix}.${name}`;
    return typeof value === "object" && value !== null
      ? leavesOf(value, key)
      : [{ key, value: value as unknown }];
  });
}

/** The blanks an ICU message asks for: `{name}` and `{count, plural, …}`. */
const namesOf = (message: string) =>
  [...new Set([...message.matchAll(/\{(\w+)[,}]/g)].map((match) => match[1]!))].sort();

const sample = (names: readonly string[], count: number) =>
  Object.fromEntries(names.map((name) => [name, name === "count" ? count : `<${name}>`]));

const translatorOf = (locale: "en" | "es", messages: typeof en) =>
  createTranslator({ locale, messages, timeZone: "UTC" }) as unknown as (
    key: string,
    values: Record<string, string | number>,
  ) => string;

describe("shared component copy", () => {
  it("has the English of the components in en.json (run `bun run ui:generate` in i18n)", () => {
    expect(en.ui).toEqual(toUiMessages(UI_COPY));
  });

  it("formats every English message the way the component's own default does", () => {
    const t = translatorOf("en", en);
    for (const { key, value } of leavesOf(UI_COPY)) {
      if (typeof value !== "function") continue;
      const names = namesOf((value as unknown as { icu: string }).icu);
      for (const count of [1, 2]) {
        const values = sample(names, count);
        expect(t(`ui.${key}`, values), key).toBe(
          (value as (input: typeof values) => string)(values),
        );
      }
    }
  });

  it("fills the same blanks in Spanish as in English", () => {
    const spanish = new Map(leavesOf(es.ui).map((leaf) => [leaf.key, leaf.value as string]));
    const t = translatorOf("es", es);
    for (const { key, value } of leavesOf(en.ui)) {
      const translated = spanish.get(key);
      expect(translated, key).toBeTypeOf("string");
      const names = namesOf(value as string);
      expect(namesOf(translated!), key).toEqual(names);
      if (names.length === 0) continue;
      for (const count of [1, 2]) {
        const text = t(`ui.${key}`, sample(names, count));
        for (const name of names) {
          if (name !== "count") expect(text, `${key} drops ${name}`).toContain(`<${name}>`);
        }
      }
    }
  });
});
