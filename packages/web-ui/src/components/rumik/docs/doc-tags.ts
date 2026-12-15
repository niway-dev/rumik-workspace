/**
 * Inline tags of the Docs editor (AC7): which `#word` ranges of a body count as tags, how they join
 * the manual tags of a document, and which tags a writer may see and filter by.
 *
 * Pure functions with no editor and no Convex. A tag is *derived*: it is read from the text, never
 * written to `doc.tags`. The manual `doc.tags` property is a separate list nothing in this file
 * writes, so removing the last `#launch` from a body removes only the derived `launch`, and a
 * manual `launch` survives undo, an offline merge or a Markdown mirror edit untouched.
 *
 * The reading rules (which `#word` counts as a tag) live in `@rumik/markdown/tags`, shared with
 * the server, which projects them into the saved row's `inlineTags` for documents that are not
 * open. This file adds the merge with manual tags and what the viewer may see.
 */
import { isEligibleTag, tagKey, type InlineTag, type TagScanOptions } from "@rumik/markdown/tags";

export {
  MAX_TAG_LENGTH,
  OPAQUE_MARKS,
  extractInlineTags,
  flattenInline,
  scanTags,
  tagKey,
  type InlinePiece,
  type InlineTag,
  type TagMatch,
  type TagScanOptions,
} from "@rumik/markdown/tags";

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
