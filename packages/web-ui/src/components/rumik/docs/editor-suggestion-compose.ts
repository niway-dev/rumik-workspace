/**
 * Several sources behind one trigger. The suggestion menu serves a trigger with the first provider
 * that lists it, so `@` shows Documents and People together only if one provider answers for both.
 * `composeSuggestionProviders` builds that provider from independent ones:
 *
 *   const menu = useEditorSuggestions(editor, [
 *     createCommandProvider(),
 *     composeSuggestionProviders([documentProvider, memberProvider], { triggers: ["mention"] }),
 *     documentProvider, // still serves `[[` alone: the composite does not claim that trigger
 *   ]);
 *
 * Groups appear in the order of the sources. A source that fails or is slow does not take the
 * others down: its rows are dropped, and the menu reports an error only when every source failed.
 * Option ids are prefixed with the source index, so two sources may reuse an id.
 */
import { defineSuggestionProvider, type SuggestionProvider } from "./editor-suggestions";

export type ComposedItem = { source: number; item: unknown };

export type ComposeOptions = {
  /** Triggers the composite claims (default `mention`). Each source must serve at least one. */
  triggers?: readonly string[];
  /** Accessible name of the combined list (default `Mentions`). */
  label?: string;
};

export function composeSuggestionProviders(
  sources: readonly SuggestionProvider[],
  options: ComposeOptions = {},
): SuggestionProvider {
  const triggers = options.triggers ?? ["mention"];
  const active = sources
    .map((source, index) => ({ source, index }))
    .filter(({ source }) => source.triggers.some((trigger) => triggers.includes(trigger)));
  const tag = (index: number, items: unknown[]): ComposedItem[] =>
    items.map((item) => ({ source: index, item }));

  return defineSuggestionProvider<ComposedItem>({
    triggers,
    label: options.label ?? "Mentions",
    groupLabels: Object.assign({}, ...active.map(({ source }) => source.groupLabels ?? {})),
    getItems(query, context) {
      const answers = active.map(({ source, index }) => {
        try {
          return { index, result: source.getItems(query, context) };
        } catch (error) {
          return { index, result: Promise.reject(error) as Promise<unknown[]> };
        }
      });
      if (answers.every(({ result }) => Array.isArray(result))) {
        return answers.flatMap(({ index, result }) => tag(index, result as unknown[]));
      }
      return Promise.allSettled(answers.map(({ result }) => Promise.resolve(result))).then(
        (settled) => {
          if (settled.length > 0 && settled.every((entry) => entry.status === "rejected")) {
            throw (settled[0] as PromiseRejectedResult).reason;
          }
          return settled.flatMap((entry, position) =>
            entry.status === "fulfilled" ? tag(answers[position]!.index, entry.value) : [],
          );
        },
      );
    },
    toOption({ source, item }) {
      const option = sources[source]!.toOption(item);
      return { ...option, id: `${source}:${option.id}` };
    },
    onSelect({ source, item }, context) {
      sources[source]!.onSelect(item, context);
    },
  });
}
