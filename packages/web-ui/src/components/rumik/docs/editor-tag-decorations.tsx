/**
 * Inline tag decoration for the Docs editor (AC7). `#launch` stays ordinary Markdown text in the
 * document; this extension only paints the eligible ranges and reports a click on one.
 *
 *   extensions: [...editorExtensions, DocTagHighlights.configure({ onTagClick })]
 *   setTagClickHandler(editor, (tag) => setFilter(tag));   // a handler that changes per render
 *   const tags = readInlineTags(editor);                    // derived tags of the live text
 *
 * It uses Tiptap's decoration manager (`changedRanges`), so a transaction re-reads only the text
 * blocks it touched and typing in a long body does not rescan the page. Nothing here writes to the
 * document, and no ProseMirror package is imported directly: web-ui does not depend on one.
 */
import * as stylex from "@stylexjs/stylex";
import { DECORATION_MANAGER_PLUGIN_KEY, Decoration, Extension, type Editor } from "@tiptap/react";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5Accent } from "@rumik/tokens/v5.stylex";
import {
  flattenInline,
  OPAQUE_MARKS,
  scanTags,
  tagKey,
  type InlinePiece,
  type InlineTag,
  type TagMatch,
  type TagScanOptions,
} from "./doc-tags";

const styles = stylex.create({
  tag: {
    borderRadius: radii.chip,
    color: v5Accent.acc,
    cursor: "pointer",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
});

/** The attribute a tag decoration carries: its tag, as typed. */
export const TAG_ATTRIBUTE = "data-doc-tag";
const EXTENSION_NAME = "docTagHighlights";

/** What a tag click reports. `from` and `to` are the range of the whole `#tag` in the document. */
export type TagClick = { tag: string; from: number; to: number };
export type TagClickHandler = (tag: string, click: TagClick) => void;

export type DocTagHighlightsOptions = TagScanOptions & {
  /** Called when a writer clicks a tag (a plain primary click, no selection being dragged). */
  onTagClick?: TagClickHandler;
};

type Storage = { onTagClick: TagClickHandler | undefined; detach: (() => void) | null };

/** The slice of a ProseMirror node this file reads, so no ProseMirror type is imported. */
type ChildNode = {
  isText: boolean;
  text?: string | null;
  type: { name: string };
  marks: readonly { type: { name: string } }[];
};
type BlockNode = {
  isTextblock: boolean;
  type: { spec: { code?: boolean } };
  forEach(callback: (child: ChildNode) => void): void;
};
type DocNode = {
  content: { size: number };
  descendants(callback: (node: BlockNode, pos: number) => boolean | void): void;
  nodesBetween(
    from: number,
    to: number,
    callback: (node: BlockNode, pos: number) => boolean | void,
  ): void;
};

export type TagRange = TagMatch & { from: number; to: number };

function piecesOfBlock(block: BlockNode): InlinePiece[] {
  const pieces: InlinePiece[] = [];
  block.forEach((child) => {
    if (child.isText) {
      pieces.push({
        kind: "text",
        text: child.text ?? "",
        opaque: child.marks.some((mark) => OPAQUE_MARKS.has(mark.type.name)),
      });
    } else pieces.push(child.type.name === "hardBreak" ? { kind: "break" } : { kind: "atom" });
  });
  return pieces;
}

/** Tag ranges of one text block, as document positions. Code blocks have none. */
export function tagRangesInBlock(
  block: BlockNode,
  blockPos: number,
  options: TagScanOptions = {},
): TagRange[] {
  if (!block.isTextblock || block.type.spec.code) return [];
  const start = blockPos + 1;
  return scanTags(flattenInline(piecesOfBlock(block)), options).map((match) => ({
    ...match,
    from: start + match.start,
    to: start + match.end,
  }));
}

/** Every tag range of a document, in order. The reference the incremental set must agree with. */
export function findTagRanges(doc: unknown, options: TagScanOptions = {}): TagRange[] {
  const found: TagRange[] = [];
  (doc as DocNode).descendants((node, pos) => {
    if (!node.isTextblock) return true;
    found.push(...tagRangesInBlock(node, pos, options));
    return false;
  });
  return found;
}

function decorationFor(range: TagRange) {
  const { className } = stylex.props(styles.tag);
  return Decoration.Inline(
    range.from,
    range.to,
    { class: className ?? "", [TAG_ATTRIBUTE]: range.tag },
    { tag: range.tag, inclusiveStart: false, inclusiveEnd: false },
  );
}

/**
 * Paints `#tag` ranges and reports clicks. Eligibility is the one in `doc-tags.ts`, so what is
 * painted is exactly what {@link extractInlineTags} would derive from the saved body.
 */
export const DocTagHighlights = Extension.create<DocTagHighlightsOptions, Storage>({
  name: EXTENSION_NAME,

  addOptions() {
    return { onTagClick: undefined, allowNumericTags: false };
  },

  addStorage() {
    return { onTagClick: this.options.onTagClick, detach: null };
  },

  addDecorations() {
    const scan: TagScanOptions = { allowNumericTags: this.options.allowNumericTags };
    return {
      update: "changedRanges",
      create: ({ state }) => findTagRanges(state.doc, scan).map(decorationFor),
      createInRange: ({ state, from, to }) => {
        const docSize = state.doc.content.size;
        const out: ReturnType<typeof decorationFor>[] = [];
        (state.doc as unknown as DocNode).nodesBetween(from, to, (node, pos) => {
          if (!node.isTextblock) return true;
          for (const range of tagRangesInBlock(node, pos, scan)) {
            // The manager gives each block range to one owner: keep what starts inside it.
            if (range.from >= from && (range.from < to || to >= docSize)) {
              out.push(decorationFor(range));
            }
          }
          return false;
        });
        return out;
      },
    };
  },

  onCreate() {
    const { editor, storage } = this;
    const dom = editor.view.dom;
    const onClick = (event: MouseEvent) => {
      const handler = storage.onTagClick;
      if (!handler || event.button !== 0) return;
      if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
      if (!editor.state.selection.empty) return;
      const target = event.target instanceof Element ? event.target : null;
      const element = target?.closest(`[${TAG_ATTRIBUTE}]`);
      if (!element || !dom.contains(element)) return;
      const tag = element.getAttribute(TAG_ATTRIBUTE) ?? "";
      if (tag === "") return;
      // The click still places the caret: filtering never swallows editing. The caret may not have
      // moved yet, so the range is read from the painted span, not from the selection.
      handler(tag, { tag, ...rangeOfElement(editor, element, tag) });
    };
    dom.addEventListener("click", onClick);
    storage.detach = () => dom.removeEventListener("click", onClick);
  },

  onDestroy() {
    this.storage.detach?.();
    this.storage.detach = null;
  },
});

function rangeOfElement(
  editor: Editor,
  element: Element,
  tag: string,
): { from: number; to: number } {
  try {
    const from = editor.view.posAtDOM(element, 0);
    return { from, to: from + tag.length + 1 };
  } catch {
    const caret = editor.state.selection.from;
    return { from: caret, to: caret };
  }
}

/**
 * Sets the click handler of an editor built with {@link DocTagHighlights}, for a handler that
 * changes between renders (the editor keeps the options of its first render).
 */
export function setTagClickHandler(editor: Editor, handler: TagClickHandler | undefined): void {
  const storage = (editor.storage as unknown as Record<string, Storage | undefined>)[
    EXTENSION_NAME
  ];
  if (storage) storage.onTagClick = handler;
}

/**
 * The tag ranges the decoration manager holds for the editor, in document order. Null when the
 * extension is absent.
 */
export function readTagRanges(editor: Editor): TagRange[] | null {
  const state = DECORATION_MANAGER_PLUGIN_KEY.getState(editor.state);
  const set = state?.decorationSetsByExtension[EXTENSION_NAME];
  if (!set) return null;
  return set
    .find()
    .map((decoration) => {
      const spec = decoration.spec as { tag?: string } | undefined;
      const tag = spec?.tag ?? "";
      return { tag, start: 0, end: tag.length + 1, from: decoration.from, to: decoration.to };
    })
    .filter((range) => range.tag !== "")
    .sort((a, b) => a.from - b.from);
}

/**
 * The inline tags of the live text, deduplicated case-insensitively in order of appearance. Reads
 * the decoration set (cost: the number of tags), and scans the document only for an editor without
 * the extension. Never a write.
 */
export function readInlineTags(
  editor: Editor,
  options: TagScanOptions & {
    /** A caret position: the tag the writer is typing there is not a tag yet, so it is skipped. */
    excludeAt?: number;
  } = {},
): InlineTag[] {
  const ranges = readTagRanges(editor) ?? findTagRanges(editor.state.doc, options);
  const byKey = new Map<string, InlineTag>();
  for (const { tag, from, to } of ranges) {
    if (options.excludeAt !== undefined && from <= options.excludeAt && options.excludeAt <= to) {
      continue;
    }
    const key = tagKey(tag);
    const known = byKey.get(key);
    if (known) known.count++;
    else byKey.set(key, { tag, key, count: 1 });
  }
  return [...byKey.values()];
}
