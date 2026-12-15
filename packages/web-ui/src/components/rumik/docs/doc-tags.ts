/**
 * Inline tags of the Docs editor (AC7): which `#word` ranges of a body count as tags, how they join
 * the manual tags of a document, and which tags a writer may see and filter by.
 *
 * Pure functions with no editor and no Convex. A tag is *derived*: it is read from the text each
 * time, never stored. The manual `doc.tags` property is a separate list nothing in this file
 * writes, so removing the last `#launch` from a body removes only the derived `launch`, and a
 * manual `launch` survives undo, an offline merge or a Markdown mirror edit untouched.
 *
 * Eligibility (spec, "Tags, people and documents"): `#` starts the block or follows whitespace,
 * then Unicode letters, numbers, hyphens and underscores, starting with a letter or a digit. Code,
 * links, inline atoms (wiki links, images), escaped text, colors (`#ff00aa`) and numeric-only
 * fragments (`#123`) are not tags. A heading line (`## Plan`) is a heading, not a tag, because its
 * hashes are followed by a space.
 */
import { isEligibleTag } from "./editor-triggers";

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

// ── Manual and inline tags together ──────────────────────────────────────────────────────────

/** A tag of one document and where it comes from. A tag can have both origins. */
export type DocTag = { tag: string; key: string; manual: boolean; inline: boolean };

/**
 * Manual tags first, in their order, then the inline ones that no manual tag already names. The
 * manual spelling wins. Inputs are read, never changed: this is a view, not a write.
 */
export function mergeDocTags(
  manual: readonly string[],
  inline: readonly (string | InlineTag)[],
): DocTag[] {
  const byKey = new Map<string, DocTag>();
  for (const raw of manual) {
    const key = tagKey(raw);
    if (key === "") continue;
    const known = byKey.get(key);
    if (known) known.manual = true;
    else byKey.set(key, { tag: raw.trim().replace(/^#+/u, ""), key, manual: true, inline: false });
  }
  for (const entry of inline) {
    const tag = typeof entry === "string" ? entry : entry.tag;
    const key = tagKey(tag);
    if (key === "") continue;
    const known = byKey.get(key);
    if (known) known.inline = true;
    else byKey.set(key, { tag, key, manual: false, inline: true });
  }
  return [...byKey.values()];
}

// ── What the viewer may see ──────────────────────────────────────────────────────────────────

/**
 * A document row as far as tags need it. `inlineTags` is what the host knows of its body (a cache
 * it keeps, or the live editor for the open doc); a doc whose body was never read has none, and
 * only its manual tags count.
 */
export type TagDocRow = {
  id: string;
  tags: readonly string[];
  inlineTags?: readonly string[];
  archivedAt?: number;
};

/**
 * Everything a tag list or filter may draw from. `docs` must already be the rows the viewer can
 * read; `canRead` lets a host veto rows again at query time (a scope or membership that changed
 * since the rows were loaded). The list is read per query and never cached in this module, so a
 * revoked doc disappears from the next suggestion.
 */
export type TagSources = {
  docs: readonly TagDocRow[];
  canRead?(row: TagDocRow): boolean;
  /** The doc being edited, with the tags read from its live text instead of its saved ones. */
  current?: { docId: string; inlineTags: readonly string[] };
};

/** The rows tags may come from: not archived, readable, with the open doc's live inline tags. */
export function visibleTagRows(sources: TagSources): TagDocRow[] {
  const rows: TagDocRow[] = [];
  for (const row of sources.docs) {
    if (row.archivedAt !== undefined) continue;
    if (sources.canRead && !sources.canRead(row)) continue;
    rows.push(
      sources.current && sources.current.docId === row.id
        ? { ...row, inlineTags: sources.current.inlineTags }
        : row,
    );
  }
  return rows;
}

/** One tag of the visible documents. */
export type TagCatalogEntry = {
  tag: string;
  key: string;
  /** Visible documents that carry it, by either origin. */
  docCount: number;
  manual: boolean;
  inline: boolean;
};

/**
 * The tags of the visible documents, deduplicated case-insensitively. The spelling shown is the
 * most common one (a manual spelling wins a tie, then code-unit order, so it never flickers).
 * Sorted by how many documents use it, then by name.
 */
export function buildTagCatalog(sources: TagSources): TagCatalogEntry[] {
  type Tally = { docs: number; manual: boolean; inline: boolean; spellings: Map<string, number> };
  const tallies = new Map<string, Tally>();
  const manualSpellings = new Set<string>();
  for (const row of visibleTagRows(sources)) {
    const seen = new Set<string>();
    const add = (raw: string, origin: "manual" | "inline") => {
      const key = tagKey(raw);
      if (key === "") return;
      const spelling = raw.trim().replace(/^#+/u, "");
      if (origin === "manual") manualSpellings.add(spelling);
      let tally = tallies.get(key);
      if (!tally) {
        tally = { docs: 0, manual: false, inline: false, spellings: new Map() };
        tallies.set(key, tally);
      }
      tally[origin] = true;
      tally.spellings.set(spelling, (tally.spellings.get(spelling) ?? 0) + 1);
      if (!seen.has(key)) {
        seen.add(key);
        tally.docs++;
      }
    };
    for (const raw of row.tags) add(raw, "manual");
    for (const raw of row.inlineTags ?? []) add(raw, "inline");
  }
  const entries: TagCatalogEntry[] = [];
  for (const [key, tally] of tallies) {
    const spelling = [...tally.spellings.entries()].sort(
      (a, b) =>
        b[1] - a[1] ||
        Number(manualSpellings.has(b[0])) - Number(manualSpellings.has(a[0])) ||
        (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
    )[0]![0];
    entries.push({
      tag: spelling,
      key,
      docCount: tally.docs,
      manual: tally.manual,
      inline: tally.inline,
    });
  }
  return entries.sort(
    (a, b) => b.docCount - a.docCount || a.key.localeCompare(b.key, undefined, { numeric: true }),
  );
}

/**
 * The visible documents that carry `tag` by either origin, case-insensitively, in the order of
 * `sources.docs`. Click-to-filter calls this with the tag it read from the text.
 */
export function filterDocsByTag(sources: TagSources, tag: string): TagDocRow[] {
  const wanted = tagKey(tag);
  if (wanted === "") return [];
  return visibleTagRows(sources).filter(
    (row) =>
      row.tags.some((raw) => tagKey(raw) === wanted) ||
      (row.inlineTags ?? []).some((raw) => tagKey(raw) === wanted),
  );
}

// ── Suggestions ──────────────────────────────────────────────────────────────────────────────

export type TagSuggestion =
  | { kind: "existing"; entry: TagCatalogEntry }
  | { kind: "new"; tag: string };

/** Lower case with accents removed, so `cafe` finds `café`. */
function foldForSearch(value: string): string {
  return tagKey(value)
    .normalize("NFD")
    .replace(/\p{M}+/gu, "");
}

export type SuggestTagsOptions = TagScanOptions & {
  /** Most existing tags to offer. Default 8. */
  limit?: number;
};

/**
 * The tags a query offers: existing tags that start with it, then those that contain it, then one
 * explicit new value when the query is a valid tag no existing tag already names (case-insensitive).
 */
export function suggestTags(
  catalog: readonly TagCatalogEntry[],
  query: string,
  options: SuggestTagsOptions = {},
): TagSuggestion[] {
  const needle = foldForSearch(query);
  if (needle === "") return [];
  const starts: TagCatalogEntry[] = [];
  const contains: TagCatalogEntry[] = [];
  for (const entry of catalog) {
    const folded = foldForSearch(entry.key);
    if (folded.startsWith(needle)) starts.push(entry);
    else if (folded.includes(needle)) contains.push(entry);
  }
  const limit = options.limit ?? 8;
  const out: TagSuggestion[] = [...starts, ...contains]
    .slice(0, limit)
    .map((entry) => ({ kind: "existing", entry }));
  const exact = catalog.some((entry) => entry.key === tagKey(query));
  if (!exact && isEligibleTag(query, { allowNumericOnly: options.allowNumericTags })) {
    out.push({ kind: "new", tag: query });
  }
  return out;
}
