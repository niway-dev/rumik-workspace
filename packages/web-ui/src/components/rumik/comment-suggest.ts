/** One thing a trigger can insert: a person, a document or a tag. */
export type CommentSuggestion = { id: string; label: string };

export type SuggestKind = "person" | "document" | "tag";

export type SuggestTrigger = { kind: SuggestKind; start: number; query: string };

/** The marker a mention carries in the stored Markdown; the safe renderer turns it into a chip. */
export const MEMBER_SCHEME = "rumik-member:";

const MAX_SUGGESTIONS = 6;

/**
 * The trigger the caret is inside, or `null`. `[[` opens a document search and runs to the caret;
 * `@` (after a space or at the start, never inside an email) opens people; `#` followed by a letter
 * opens tags (any Unicode letter, so `#Diseño` works; a bare `#` is a heading, `#1` a number, `a#b` an anchor).
 */
export function findTrigger(value: string, caret: number): SuggestTrigger | null {
  const before = value.slice(0, caret);
  const wiki = /\[\[([^[\]\n]*)$/.exec(before);
  if (wiki !== null) return { kind: "document", start: wiki.index, query: wiki[1] ?? "" };
  const person = /(^|\s)@([^\s@[\]]*)$/.exec(before);
  if (person !== null) {
    return {
      kind: "person",
      start: person.index + (person[1]?.length ?? 0),
      query: person[2] ?? "",
    };
  }
  const tag = /(^|\s)#(\p{L}[\p{L}\p{N}_-]*)$/u.exec(before);
  if (tag !== null) {
    return { kind: "tag", start: tag.index + (tag[1]?.length ?? 0), query: tag[2] ?? "" };
  }
  return null;
}

/** Labels containing the query, prefix matches first, at most six. */
export function filterSuggestions(
  items: readonly CommentSuggestion[],
  query: string,
): CommentSuggestion[] {
  const needle = query.toLowerCase();
  const hits = items.filter((item) => item.label.toLowerCase().includes(needle));
  const prefix = hits.filter((item) => item.label.toLowerCase().startsWith(needle));
  const rest = hits.filter((item) => !item.label.toLowerCase().startsWith(needle));
  return [...prefix, ...rest].slice(0, MAX_SUGGESTIONS);
}

/** Link text may not hold brackets, or the mention would end early. */
const clean = (label: string) => label.replace(/[[\]\n]/g, "").trim();

/** Replaces the trigger text (up to the caret) with the chosen item and a trailing space. */
export function insertSuggestion(
  value: string,
  caret: number,
  trigger: SuggestTrigger,
  item: CommentSuggestion,
): { value: string; caret: number } {
  const label = clean(item.label);
  const text =
    trigger.kind === "person"
      ? `[@${label}](${MEMBER_SCHEME}${item.id}) `
      : trigger.kind === "document"
        ? `[[${label}]] `
        : `#${label.replace(/\s+/g, "-")} `;
  const next = `${value.slice(0, trigger.start)}${text}${value.slice(caret)}`;
  return { value: next, caret: trigger.start + text.length };
}
