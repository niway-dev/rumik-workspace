// "Split into documents": the sections a document can be cut into. The client lists them and the
// server cuts the stored body with the same functions, so a range means the same on both sides.

export const SPLIT_MIN_SECTIONS = 2;
export const SPLIT_MAX_SECTIONS = 25;
const TITLE_MAX = 200;

/** Top-level blocks `[from, to)`: a heading and everything up to the next one of its level. */
export type DocSectionRange = { from: number; to: number };
export type DocSection = DocSectionRange & { heading: string };

type Node = {
  type?: unknown;
  text?: unknown;
  attrs?: { level?: unknown; label?: unknown; key?: unknown };
  content?: unknown;
};

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null;

function docBlocks(content: unknown): unknown[] {
  return isNode(content) && Array.isArray(content.content) ? content.content : [];
}

function textOf(node: unknown): string {
  if (!isNode(node)) return "";
  if (typeof node.text === "string") return node.text;
  if (node.type === "hardBreak") return " ";
  const named = node.attrs?.label ?? node.attrs?.key;
  if (typeof named === "string") return named;
  return Array.isArray(node.content) ? node.content.map(textOf).join("") : "";
}

/** 1 or 2 for a top-level heading that can start a section, otherwise `null`. */
function headingLevel(block: unknown): 1 | 2 | null {
  if (!isNode(block) || block.type !== "heading") return null;
  const level = block.attrs?.level ?? 1;
  return level === 1 || level === 2 ? level : null;
}

/**
 * The sections of a document, by the highest heading level present (H1, else H2). Only top-level
 * blocks count, so a heading inside a list, a quote or a table starts nothing. What comes before the
 * first section is the introduction.
 */
export function splitSections(content: unknown): DocSection[] {
  const blocks = docBlocks(content);
  const levels = blocks.map(headingLevel);
  const top = levels.includes(1) ? 1 : 2;
  const starts = levels.flatMap((level, index) => (level === top ? [index] : []));
  return starts.map((from, position) => ({
    from,
    to: starts[position + 1] ?? blocks.length,
    heading: textOf(blocks[from]).replace(/\s+/g, " ").trim(),
  }));
}

/** The title a section's document gets: never empty, at most 200 characters. */
export function splitTitle(title: string, position: number): string {
  const cut = title
    .trim()
    .slice(0, TITLE_MAX)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
  return cut === "" ? `Untitled section ${position}` : cut;
}

export type DocCut = {
  intro: unknown[];
  /** One list of blocks per chosen range. */
  sections: unknown[][];
  /** The sections that were not chosen, in order. */
  kept: unknown[];
};

/**
 * Cuts a document at the chosen sections. `null` when a range is not exactly one of its sections,
 * is repeated or is out of document order.
 */
export function cutSections(content: unknown, chosen: readonly DocSectionRange[]): DocCut | null {
  const blocks = docBlocks(content);
  const all = splitSections(content);
  let previous = -1;
  for (const range of chosen) {
    const found = all.some((section) => section.from === range.from && section.to === range.to);
    if (!found || range.from <= previous) return null;
    previous = range.from;
  }
  const taken = new Set(chosen.map((range) => range.from));
  return {
    intro: blocks.slice(0, all[0]?.from ?? blocks.length),
    sections: chosen.map((range) => blocks.slice(range.from, range.to)),
    kept: all
      .filter((section) => !taken.has(section.from))
      .flatMap((section) => blocks.slice(section.from, section.to)),
  };
}
