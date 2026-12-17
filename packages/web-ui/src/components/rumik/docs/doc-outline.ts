import type { Editor } from "@tiptap/react";

/** One heading of the document being edited. `index` counts every heading, empty ones included. */
export type DocOutlineEntry = { level: number; text: string; index: number };

type EditorDoc = Editor["state"]["doc"];

/**
 * The headings of the live editor document, in order. An empty heading takes an index but is not
 * listed, so an entry's index always names the same heading `headingPosition` finds.
 */
export function liveOutline(doc: EditorDoc): DocOutlineEntry[] {
  const entries: DocOutlineEntry[] = [];
  let index = 0;
  doc.descendants((node) => {
    if (node.type.name !== "heading") return true;
    const text = node.textContent.trim();
    const level = typeof node.attrs.level === "number" ? node.attrs.level : 1;
    if (text !== "") entries.push({ level, text, index });
    index += 1;
    return false;
  });
  return entries;
}

/** The position of the `index`-th heading of the document, or `null` when it no longer exists. */
export function headingPosition(doc: EditorDoc, index: number): number | null {
  let seen = 0;
  let found: number | null = null;
  doc.descendants((node, pos) => {
    if (found !== null) return false;
    if (node.type.name !== "heading") return true;
    if (seen === index) found = pos;
    seen += 1;
    return false;
  });
  return found;
}

/**
 * The index (as in {@link liveOutline}) of the heading whose section holds `pos`: the last heading
 * that starts at or before it. `null` before the first heading, or in a document without any.
 */
export function activeHeadingIndex(doc: EditorDoc, pos: number): number | null {
  let seen = 0;
  let active: number | null = null;
  doc.descendants((node, nodePos) => {
    if (node.type.name !== "heading") return nodePos <= pos;
    if (nodePos <= pos && node.textContent.trim() !== "") active = seen;
    seen += 1;
    return false;
  });
  return active;
}
