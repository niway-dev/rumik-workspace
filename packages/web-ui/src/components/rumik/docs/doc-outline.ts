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
 * Where the reader's eye rests, as a share of the scroll viewport's height from its top. A heading
 * above this line has its section under the reader.
 */
export const READING_LINE = 0.3;

/** One listed heading as the reader sees it: `top` is its distance from the viewport's top, in px. */
export type HeadingPlacement = { index: number; top: number };

/**
 * The index of the section the reader is in: the last heading that starts above the reading line.
 * At the bottom of a document that scrolls, the last heading is the section in view, even when that
 * section is too short to reach the line. `null` when no heading is above the line, or there are none.
 */
export function readingSectionIndex(input: {
  headings: HeadingPlacement[];
  viewportHeight: number;
  atBottom: boolean;
}): number | null {
  const { headings } = input;
  if (headings.length === 0) return null;
  if (input.atBottom) return headings[headings.length - 1]?.index ?? null;
  const line = input.viewportHeight * READING_LINE;
  let active: number | null = null;
  for (const heading of headings) {
    if (heading.top <= line) active = heading.index;
  }
  return active;
}

const SCROLLABLE = /(auto|scroll|overlay)/;

/** The element that scrolls the editor: its nearest scrollable ancestor, else the page. */
function scrollRootOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (SCROLLABLE.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.scrollingElement instanceof HTMLElement
    ? document.scrollingElement
    : document.documentElement;
}

/**
 * The section in view of the editor as it is laid out now (see {@link readingSectionIndex}), or
 * `null` when there is no listed heading. It reads layout, which the browser may have to compute
 * first, so it runs on a scroll, an edit and a selection move, not on a timer.
 */
export function activeOutlineIndex(editor: Editor): number | null {
  const root = scrollRootOf(editor.view.dom);
  const rootIsPage = root === document.scrollingElement || root === document.documentElement;
  const top = rootIsPage ? 0 : root.getBoundingClientRect().top;
  const viewportHeight = rootIsPage ? window.innerHeight : root.clientHeight;
  const atBottom =
    root.scrollHeight > root.clientHeight &&
    root.scrollTop + root.clientHeight >= root.scrollHeight - 2;
  const headings: HeadingPlacement[] = [];
  let index = 0;
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name !== "heading") return true;
    if (node.textContent.trim() !== "") {
      const element = editor.view.nodeDOM(pos);
      if (element instanceof HTMLElement) {
        headings.push({ index, top: element.getBoundingClientRect().top - top });
      }
    }
    index += 1;
    return false;
  });
  return readingSectionIndex({ headings, viewportHeight, atBottom });
}
