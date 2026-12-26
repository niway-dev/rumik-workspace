/**
 * The words of the shared components, as data. A leaf is either a plain string or a message built
 * with `msg` or `plural`: a function that formats the English text and carries the same message in
 * ICU syntax. The ICU form is what the `ui` block of `en.json` is generated from, so English is
 * written once, here.
 */
export type UiValue = string | number;

export type UiMessage<Name extends string = string> = {
  (values: Record<Name, UiValue>): string;
  readonly icu: string;
};

type NamesOf<Template extends string> = Template extends `${string}{${infer Name}}${infer Rest}`
  ? Name | NamesOf<Rest>
  : never;

const fill = (template: string, values: Record<string, UiValue>) =>
  template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    values[name] === undefined ? whole : String(values[name]),
  );

/** A sentence with named blanks: `msg("Delete {name}?")`. */
export function msg<const Template extends string>(
  template: Template,
): UiMessage<NamesOf<Template>> {
  return Object.assign((values: Record<string, UiValue>) => fill(template, values), {
    icu: template,
  }) as UiMessage<NamesOf<Template>>;
}

/** Two wordings chosen by `{count}`: `plural("{count} issue", "{count} issues")`. */
export function plural<const One extends string, const Other extends string>(
  one: One,
  other: Other,
): UiMessage<"count" | NamesOf<One> | NamesOf<Other>> {
  return Object.assign(
    (values: Record<string, UiValue>) => fill(Number(values.count) === 1 ? one : other, values),
    { icu: `{count, plural, one {${one}} other {${other}}}` },
  ) as UiMessage<"count" | NamesOf<One> | NamesOf<Other>>;
}

/** The shape a language fills: the same tree, without the ICU source. */
export type Localized<T> = T extends string
  ? string
  : T extends (values: infer Values) => string
    ? (values: Values) => string
    : { [Key in keyof T]: Localized<T[Key]> };

export type UiMessageTree = { [key: string]: string | UiMessageTree };

/** The catalog form of a copy tree: what the `ui` block of `en.json` must equal. */
export function toUiMessages(copy: object): UiMessageTree {
  return Object.fromEntries(
    Object.entries(copy).map(([key, value]) => {
      if (typeof value === "string") return [key, value];
      if (typeof value === "function") return [key, (value as UiMessage).icu];
      return [key, toUiMessages(value as object)];
    }),
  );
}

export type UiTranslator = {
  /** The message at `key`, as written: it has no blanks to fill. */
  text(key: string): string;
  /** The message at `key` with its blanks filled. */
  format(key: string, values: Record<string, UiValue>): string;
};

/** A copy tree of one language, read from a catalog with the same shape. */
export function localizeCopy<T extends object>(
  defaults: T,
  translator: UiTranslator,
  path = "",
): Localized<T> {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => {
      const at = path === "" ? key : `${path}.${key}`;
      if (typeof value === "string") return [key, translator.text(at)];
      if (typeof value === "function") {
        return [key, (values: Record<string, UiValue>) => translator.format(at, values)];
      }
      return [key, localizeCopy(value as object, translator, at)];
    }),
  ) as Localized<T>;
}
