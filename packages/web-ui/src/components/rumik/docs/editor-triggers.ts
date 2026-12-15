/**
 * Pure trigger rules for the Docs editor menus (`/`, `@`, `#`, `[[`). No editor, no DOM: the
 * controller feeds in the text before the caret and gets back the open trigger, or null.
 *
 * A trigger never opens inside code, a link, an email, a URL, escaped text or an IME composition;
 * the context checks (code, link, composition, read-only) live in the controller because they need
 * the document, and everything about the text itself lives here so it can be tested without one.
 */

/** One trigger the editor can open a picker for. */
export type TriggerDefinition = {
  /** Stable id the host keys its provider on: `command`, `mention`, `tag`, `wiki`. */
  id: string;
  /** The characters that open it. May be more than one (`[[`). */
  char: string;
  /** Opens only when the trigger is the first text of its block (`/`). */
  blockStartOnly?: boolean;
  /** The query may contain single spaces (`@Release plan`). Never at its start. */
  allowSpaces?: boolean;
  /** The menu opens once the query is this long. `#` waits for a first character. Default 0. */
  minQuery?: number;
  /** The menu closes when the query gets longer. Default 40. */
  maxQuery?: number;
  /** Every character of the query must match. Default: anything but the trigger itself. */
  queryChar?: RegExp;
  /** The first character of a non-empty query must match (`#` needs a letter or a digit). */
  queryStart?: RegExp;
  /** A final veto on the whole query (hex colors, numeric-only tags). */
  accept?: (query: string) => boolean;
};

/** An open trigger in the text before the caret. */
export type TriggerMatch = {
  definition: TriggerDefinition;
  query: string;
  /** Index of the trigger character in the text before the caret. */
  offset: number;
  /** Characters from the trigger to the caret: trigger plus query. */
  length: number;
};

const DEFAULT_MAX_QUERY = 40;
/** Stands in for an inline atom (an image, a wiki link) in the text before the caret. */
export const ATOM_CHAR = "￼";

const LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u;
const TAG_CHAR = /^[\p{L}\p{N}_-]$/u;

/**
 * Tag rules from the spec: Unicode letters, numbers, hyphens and underscores, starting with a
 * letter or a digit. `#ff00aa` (a color) and `#123` (an issue-like number) are not tags unless the
 * host opts in; an all-letter word that happens to be hex, like `#facade`, stays a tag.
 */
export function isEligibleTag(
  query: string,
  options: { allowNumericOnly?: boolean } = {},
): boolean {
  if (query === "" || !LETTER_OR_DIGIT.test(query)) return false;
  for (const char of query) if (!TAG_CHAR.test(char)) return false;
  if (!options.allowNumericOnly && /^\p{N}+$/u.test(query)) return false;
  if (/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(query) && /\d/.test(query)) return false;
  return true;
}

export type DefaultTriggerOptions = {
  /** Allow a tag made only of digits (`#2026`). Off by default: it reads as an issue number. */
  allowNumericTags?: boolean;
};

/** The four triggers of the Docs editor, in the order they are tried. */
export function defaultTriggers(options: DefaultTriggerOptions = {}): TriggerDefinition[] {
  return [
    {
      id: "command",
      char: "/",
      blockStartOnly: true,
      allowSpaces: true,
      maxQuery: 32,
    },
    { id: "mention", char: "@", allowSpaces: true, maxQuery: 60, queryChar: /^[^@\n]$/u },
    {
      id: "tag",
      char: "#",
      minQuery: 1,
      maxQuery: 60,
      queryChar: TAG_CHAR,
      queryStart: LETTER_OR_DIGIT,
      accept: (query) => isEligibleTag(query, { allowNumericOnly: options.allowNumericTags }),
    },
    { id: "wiki", char: "[[", allowSpaces: true, maxQuery: 200, queryChar: /^[^[\]\n]$/u },
  ];
}

/** True when an odd number of backslashes sit right before `index`: the character is escaped. */
export function isEscapedAt(text: string, index: number): boolean {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) count++;
  return count % 2 === 1;
}

function queryIsValid(definition: TriggerDefinition, query: string): boolean {
  if (query.length > (definition.maxQuery ?? DEFAULT_MAX_QUERY)) return false;
  if (query === "") return (definition.minQuery ?? 0) === 0;
  if (query.length < (definition.minQuery ?? 0)) return false;
  if (/^\s/u.test(query) || query.includes("  ")) return false;
  if (query.includes(definition.char)) return false;
  for (const char of query) {
    if (char === " ") {
      if (!definition.allowSpaces) return false;
    } else if (/\s/u.test(char)) {
      return false;
    } else if (definition.queryChar && !definition.queryChar.test(char)) {
      return false;
    }
  }
  if (definition.queryStart && !definition.queryStart.test(query)) return false;
  return definition.accept ? definition.accept(query) : true;
}

/**
 * The open trigger, or null. Only the last occurrence of each trigger can be open: anything before
 * it already has text after it that closed it.
 *
 * - A trigger must start its block, or follow whitespace: `a@b.c`, `https://x/#top` and `a/b` stay
 *   literal.
 * - A backslash before it escapes it.
 * - When two triggers are open (`#tag @Ana`), the one nearest the caret wins.
 */
export function detectTrigger(
  textBefore: string,
  definitions: readonly TriggerDefinition[],
): TriggerMatch | null {
  let best: TriggerMatch | null = null;
  for (const definition of definitions) {
    const offset = textBefore.lastIndexOf(definition.char);
    if (offset === -1) continue;
    if (
      definition.blockStartOnly ? offset !== 0 : offset > 0 && !/\s/u.test(textBefore[offset - 1]!)
    )
      continue;
    if (isEscapedAt(textBefore, offset)) continue;
    const query = textBefore.slice(offset + definition.char.length);
    if (query.includes(ATOM_CHAR) || !queryIsValid(definition, query)) continue;
    const match: TriggerMatch = {
      definition,
      query,
      offset,
      length: textBefore.length - offset,
    };
    if (best === null || match.offset > best.offset) best = match;
  }
  return best;
}

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * A URL the editor accepts for a link made by typing or by a menu action: absolute `http`, `https`
 * or `mailto`. Anything else (`javascript:`, `data:`, a bare word) is refused and stays text.
 */
export function isSafeHref(value: string): boolean {
  const href = value.trim();
  if (href === "" || /[\s<>"]/u.test(href)) return false;
  try {
    return SAFE_PROTOCOLS.has(new URL(href).protocol);
  } catch {
    return false;
  }
}

/** A URL for an image command: `http` or `https` only. */
export function isSafeImageSrc(value: string): boolean {
  return isSafeHref(value) && !value.trim().toLowerCase().startsWith("mailto:");
}
