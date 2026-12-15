/**
 * The grammar of inline `#tags`, with no dependency: the Docs editor (web-ui) and Convex (V8, the
 * body-save projection of a doc's `inlineTags`) both import it through `@rumik/markdown/tags`, so
 * the text that decorates as a tag in the editor is exactly the text the server derives.
 *
 * Pure functions with no editor and no Convex. A tag is *derived*: it is read from the text each
 * time. The manual `doc.tags` property is a separate list nothing in this file writes.
 *
 * Eligibility (spec, "Tags, people and documents"): `#` starts the block or follows whitespace,
 * then Unicode letters, numbers, hyphens and underscores, starting with a letter or a digit. Code,
 * links, inline atoms (wiki links, images), escaped text, colors (`#ff00aa`) and numeric-only
 * fragments (`#123`) are not tags. A heading line (`## Plan`) is a heading, not a tag, because its
 * hashes are followed by a space.
 */

export const LETTER_OR_DIGIT = /^[\p{L}\p{N}]/u;
export const TAG_CHAR = /^[\p{L}\p{N}_-]$/u;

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

/** Stands in for text a tag must not be read from (an atom, code, a link): it is not whitespace. */
const OPAQUE = "￼";
/** The longest tag the `#` trigger offers; the same limit applies to what the text can hold. */
export const MAX_TAG_LENGTH = 60;

const TAG_RUN = /[\p{L}\p{N}_-]+/uy;
/** A `#` run followed by one of these is part of something else (`#a#b`, `#a/b`, `#a\b`, `#a@b`). */
const BAD_FOLLOWER = new Set(["#", "/", "\\", "@"]);

export type TagScanOptions = {
  /** Allow a tag made only of digits (`#2026`). Off by default: it reads as an issue number. */
  allowNumericTags?: boolean;
};

/** A tag found in the flattened text of one block. `end` is exclusive. */
export type TagMatch = { start: number; end: number; tag: string };

/** The comparison key of a tag: no leading `#`, Unicode-composed, lower case. */
export function tagKey(tag: string): string {
  return tag.trim().replace(/^#+/u, "").normalize("NFC").toLowerCase();
}

/**
 * The tags in one block of flattened text (see {@link flattenInline}): one entry per eligible
 * occurrence, in order. Offsets are positions in `text`.
 */
export function scanTags(text: string, options: TagScanOptions = {}): TagMatch[] {
  const found: TagMatch[] = [];
  let index = text.indexOf("#");
  while (index !== -1) {
    const next = scanOne(text, index, options);
    if (next) {
      found.push(next);
      index = text.indexOf("#", next.end);
    } else {
      index = text.indexOf("#", index + 1);
    }
  }
  return found;
}

function scanOne(text: string, hash: number, options: TagScanOptions): TagMatch | null {
  if (hash > 0 && !/\s/u.test(text[hash - 1]!)) return null;
  TAG_RUN.lastIndex = hash + 1;
  const run = TAG_RUN.exec(text);
  if (!run) return null;
  const tag = run[0];
  const end = hash + 1 + tag.length;
  if (BAD_FOLLOWER.has(text[end] ?? "")) return null;
  if (tag.length > MAX_TAG_LENGTH) return null;
  if (!isEligibleTag(tag, { allowNumericOnly: options.allowNumericTags })) return null;
  return { start: hash, end, tag };
}

/** One piece of inline content of a block, as far as tag reading cares. */
export type InlinePiece =
  | { kind: "text"; text: string; opaque: boolean }
  | { kind: "break" }
  | { kind: "atom" };

/**
 * One string for a block, so that a position in it is a position in the block: each character of
 * text is one character, a soft break is a newline, and an atom or opaque text (code, a link) is
 * one placeholder per position. Neighboring marks therefore never split or join a tag.
 */
export function flattenInline(pieces: readonly InlinePiece[]): string {
  let out = "";
  for (const piece of pieces) {
    if (piece.kind === "text") out += piece.opaque ? OPAQUE.repeat(piece.text.length) : piece.text;
    else out += piece.kind === "break" ? "\n" : OPAQUE;
  }
  return out;
}

/** Marks whose text is never read for tags. */
export const OPAQUE_MARKS: ReadonlySet<string> = new Set(["code", "link"]);

const INLINE_TYPES = new Set(["text", "hardBreak", "image", "wikiLink"]);
const MAX_DEPTH = 64;

type JsonNode = { type?: unknown; text?: unknown; marks?: unknown; content?: unknown };

function isNode(value: unknown): value is JsonNode {
  return typeof value === "object" && value !== null;
}

function piecesOf(content: readonly unknown[]): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  for (const child of content) {
    if (!isNode(child)) continue;
    if (child.type === "text") {
      if (typeof child.text !== "string") continue;
      const marks = Array.isArray(child.marks) ? child.marks : [];
      const opaque = marks.some(
        (mark) => isNode(mark) && typeof mark.type === "string" && OPAQUE_MARKS.has(mark.type),
      );
      pieces.push({ kind: "text", text: child.text, opaque });
    } else if (child.type === "hardBreak") pieces.push({ kind: "break" });
    else pieces.push({ kind: "atom" });
  }
  return pieces;
}

/** A tag of a body: first spelling met, and how many times it occurs. */
export type InlineTag = { tag: string; key: string; count: number };

/**
 * The inline tags of a stored body (ProseMirror JSON), deduplicated case-insensitively across
 * paragraphs, in order of first appearance. Anything that is not a well-formed node is skipped, so
 * a damaged body yields fewer tags and never throws.
 */
export function extractInlineTags(content: unknown, options: TagScanOptions = {}): InlineTag[] {
  const byKey = new Map<string, InlineTag>();
  const visit = (node: unknown, depth: number) => {
    if (!isNode(node) || depth > MAX_DEPTH) return;
    if (node.type === "codeBlock" || !Array.isArray(node.content)) return;
    if (node.content.some((child) => isNode(child) && INLINE_TYPES.has(String(child.type)))) {
      for (const match of scanTags(flattenInline(piecesOf(node.content)), options)) {
        const key = tagKey(match.tag);
        const known = byKey.get(key);
        if (known) known.count++;
        else byKey.set(key, { tag: match.tag, key, count: 1 });
      }
      return;
    }
    for (const child of node.content) visit(child, depth + 1);
  };
  visit(content, 0);
  return [...byKey.values()];
}

/** The most inline tags a saved row projects (first appearance wins); the body itself is untouched. */
export const MAX_INLINE_TAGS = 100;

/**
 * The inline tags of a body as stored on a saved row: comparison keys ({@link tagKey}, lower case),
 * in order of first appearance, at most {@link MAX_INLINE_TAGS}. A body with no tag, or one that is
 * not a document at all, gives `[]`. This is what the server projects into `docs.inlineTags`.
 */
export function inlineTagKeys(content: unknown, options: TagScanOptions = {}): string[] {
  return extractInlineTags(content, options)
    .slice(0, MAX_INLINE_TAGS)
    .map((entry) => entry.key);
}
