import { MEMBER_SCHEME } from "@rumik/domain/people";

import { normalizeTitle } from "./docs/editor-document-links";

/** One thing a trigger can insert: a person (who may have a username), a document or a tag. */
export type CommentSuggestion = { id: string; label: string; username?: string };

export type SuggestKind = "person" | "document" | "tag";

export type SuggestTrigger = { kind: SuggestKind; start: number; query: string };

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

/** The people a comment can mention: active members. */
export function mentionablePeople(
  members: readonly {
    memberId: string;
    displayName: string;
    username?: string | null;
    status?: string;
  }[],
): CommentSuggestion[] {
  return members
    .filter((member) => member.status === undefined || member.status === "active")
    .map(({ memberId, displayName, username }) => ({
      id: memberId,
      label: displayName,
      ...(username ? { username } : {}),
    }));
}

/** Names and usernames containing the query, prefix matches first, at most six. */
export function filterSuggestions(
  items: readonly CommentSuggestion[],
  query: string,
): CommentSuggestion[] {
  const needle = normalizeTitle(query);
  const prefix: CommentSuggestion[] = [];
  const rest: CommentSuggestion[] = [];
  for (const item of items) {
    const names = [normalizeTitle(item.label), item.username ?? ""];
    if (names.some((name) => name.startsWith(needle))) prefix.push(item);
    else if (names.some((name) => name.includes(needle))) rest.push(item);
  }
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
