/**
 * Pure helpers for wiki links, with no dependency: Convex (V8) imports them through
 * `@rumik/markdown/links`, and nothing here pulls in `remark`, `unified` or Tiptap.
 */

/** `RMK-12`, `DOC-42`: the key of an issue or of a document. */
export const WIKI_KEY = /^[A-Z][A-Z0-9]*-\d+$/;

export const MAX_GHOST_TITLE_LENGTH = 200;

/**
 * A ghost title is the text of `[[Title]]` for a document that does not exist yet. It is limited
 * to characters Markdown reads as plain text (no emphasis, code, autolink, entity, table or link
 * syntax), so `[[Title]]` always parses back as one text run and one link. A title that is a valid
 * key (`DOC-5`) is a key link, never a ghost. A dot is allowed only between two digits (`v1.2`).
 */
const GHOST_TITLE = /^[\p{L}\p{N}](?:[\p{L}\p{N} ,'()+?!-]|(?<=\d)\.(?=\d))*$/u;

export function isGhostTitle(title: string): boolean {
  if (title.length < 1 || title.length > MAX_GHOST_TITLE_LENGTH) return false;
  if (title.endsWith(" ") || title.includes("  ")) return false;
  if (WIKI_KEY.test(title)) return false;
  return GHOST_TITLE.test(title);
}

export type ExtractedLink =
  | { kind: "key"; key: string; label?: string }
  | { kind: "ghost"; key: string; label?: string };

/**
 * Every wiki link of a ProseMirror JSON document, in document order, without duplicates (same kind
 * and same key). `key` is an issue or document key for `kind: "key"` and the title for a ghost.
 * Tolerant: anything that is not a well-formed `wikiLink` node is skipped.
 */
export function extractWikiLinks(doc: unknown): ExtractedLink[] {
  const out: ExtractedLink[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { key?: unknown; kind?: unknown; label?: unknown };
      content?: unknown;
    };
    if (type === "wikiLink" && typeof attrs?.key === "string" && attrs.key !== "") {
      const kind = attrs.kind === "ghost" ? "ghost" : "key";
      const id = `${kind}:${attrs.key}`;
      if (!seen.has(id)) {
        seen.add(id);
        const label =
          typeof attrs.label === "string" && attrs.label !== "" ? attrs.label : undefined;
        out.push({ kind, key: attrs.key, ...(label === undefined ? {} : { label }) });
      }
    }
    if (Array.isArray(content)) for (const child of content) walk(child);
  };
  walk(doc);
  return out;
}
