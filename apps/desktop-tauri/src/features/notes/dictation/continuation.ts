/** What a note with no title is called in the continuation links and titles. */
export const UNTITLED = "Untitled";

const PART_SUFFIX = /\s*\(part (\d+)\)\s*$/i;

/** The title without any `(part K)` suffix, or `Untitled` when nothing is left. */
function baseTitle(title: string): string {
  const base = title.replace(PART_SUFFIX, "").trim();
  return base === "" ? UNTITLED : base;
}

/** The part number a title carries (`Plan (part 3)` is 3); a title with no suffix is part 1. */
export function partOf(title: string): number {
  const match = PART_SUFFIX.exec(title);
  const part = match === null ? 1 : Number(match[1]);
  return Number.isSafeInteger(part) && part >= 1 ? part : 1;
}

/** `"<title or Untitled> (part N)"`, replacing an existing `(part K)` suffix. */
export function continuationTitle(title: string, part: number): string {
  return `${baseTitle(title)} (part ${part})`;
}

/** The display title of a note in a link line: the stored one, or `Untitled`. */
export function displayTitle(title: string): string {
  const trimmed = title.trim();
  return trimmed === "" ? UNTITLED : trimmed;
}

/**
 * The last paragraph of the full note. Plain text on purpose: a `[[wiki link]]` that matches no
 * document would create one.
 */
export function continuedInParagraph(newTitle: string): string {
  return `Continued in: ${displayTitle(newTitle)}`;
}

/** The first paragraph of the continuation note. Plain text, for the same reason. */
export function continuedFromParagraph(oldTitle: string): string {
  return `Continued from: ${displayTitle(oldTitle)}`;
}
