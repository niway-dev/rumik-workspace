/**
 * Member names in the Docs editor, painted at view time only.
 *
 * A mention is stored as `[@member](https://mention.rumik.invalid/v1/member/<id>)`: neutral text
 * and an id (see `@rumik/markdown/mentions`). This extension shows each one as the viewer's own
 * directory names it, without writing anything into the document:
 *
 *   extensions: [...editorExtensions, MemberMentionView.configure({ directory })]
 *   setMentionViewDirectory(editor, createMentionDirectory(rows));   // when the directory changes
 *
 * - A member the viewer may see: their current name (`@Ana Ruiz`), so a rename shows at once.
 * - Anyone else (missing, removed, hidden, an unknown link version, no directory yet): the same
 *   neutral `@Unavailable member`, with no id on the painted element, so the view cannot tell which it was
 *   (the saved body still holds its own link, as it always did).
 * - The stored text is hidden by an inline decoration and the name is a widget in front of it. The
 *   body, its JSON, its Markdown export, the mirror and every save are untouched. It works in a
 *   read-only editor too. Clicks on the painted element never navigate; pair it with
 *   `createMentionDomHandlers` (`./editor-member-mentions`) to hear which member was activated.
 * - In an editable editor, Backspace and Delete next to a mention remove the whole mention (its
 *   hidden characters would otherwise vanish one invisible key at a time).
 *
 * The decoration set is cached per document and directory, so selection moves and unrelated
 * transactions cost nothing; a document edit rescans text blocks' link marks once.
 */
import * as stylex from "@stylexjs/stylex";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  isMentionHref,
  resolveMention,
  type MentionDirectory,
  type MentionResolution,
} from "@rumik/markdown/mentions";
import {
  MENTION_MEMBER_ATTRIBUTE,
  MENTION_STATE_ATTRIBUTE,
  MENTION_VIEW_ATTRIBUTE,
} from "./editor-member-mentions";

const styles = stylex.create({
  available: {
    borderRadius: radii.chip,
    color: v5Accent.acc,
    cursor: "pointer",
    paddingInline: "1px",
  },
  unavailable: {
    borderRadius: radii.chip,
    color: v5.ink3,
    cursor: "default",
    paddingInline: "1px",
  },
  source: { display: "none" },
});

export type MemberMentionViewOptions = {
  /** The viewer's directory (`createMentionDirectory`). Absent: every mention is unavailable. */
  directory?: MentionDirectory;
  /** The label of the unavailable state, without the `@`. */
  unavailableName?: string;
};

type Storage = {
  directory: MentionDirectory | undefined;
  /** Bumped when the directory changes, so the cached set is rebuilt. */
  generation: number;
};

const viewKey = new PluginKey("rumikMemberMentionView");

export type MentionRange = { from: number; to: number; href: string };

/**
 * Every mention of a document as a range, in order. A mention the writer partly formatted (two
 * adjacent text nodes with one href) is one range. Code is literal text, never a mention.
 */
export function findMentionRanges(doc: ProseMirrorNode): MentionRange[] {
  const found: MentionRange[] = [];
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true;
    let open: MentionRange | null = null;
    block.forEach((child, offset) => {
      const start = pos + 1 + offset;
      const href = mentionHrefOfNode(child);
      if (href !== null && open !== null && open.href === href && open.to === start) {
        open.to = start + child.nodeSize;
      } else if (href !== null) {
        open = { from: start, to: start + child.nodeSize, href };
        found.push(open);
      } else {
        open = null;
      }
    });
    return false;
  });
  return found;
}

function mentionHrefOfNode(node: ProseMirrorNode): string | null {
  if (!node.isText) return null;
  if (node.marks.some((mark) => mark.type.name === "code")) return null;
  const link = node.marks.find((mark) => mark.type.name === "link");
  const href: unknown = link?.attrs.href;
  return typeof href === "string" && isMentionHref(href) ? href : null;
}

function widgetFor(result: MentionResolution): (() => HTMLElement) & { key: string } {
  const available = result.status === "member";
  const toDOM = (): HTMLElement => {
    const element = document.createElement("span");
    element.setAttribute(MENTION_VIEW_ATTRIBUTE, "");
    element.setAttribute(MENTION_STATE_ATTRIBUTE, available ? "available" : "unavailable");
    if (result.status === "member") element.setAttribute(MENTION_MEMBER_ATTRIBUTE, result.memberId);
    element.contentEditable = "false";
    element.className =
      stylex.props(available ? styles.available : styles.unavailable).className ?? "";
    element.textContent = result.label;
    return element;
  };
  return Object.assign(toDOM, {
    key: `${result.status}\u0000${result.status === "member" ? result.memberId : ""}\u0000${result.label}`,
  });
}

function buildDecorations(
  doc: ProseMirrorNode,
  directory: MentionDirectory,
  unavailableName: string | undefined,
): DecorationSet {
  const { className } = stylex.props(styles.source);
  const decorations: Decoration[] = [];
  for (const range of findMentionRanges(doc)) {
    const result = resolveMention(
      range.href,
      directory,
      unavailableName === undefined ? {} : { unavailableName },
    );
    const widget = widgetFor(result);
    decorations.push(
      Decoration.widget(range.from, widget, { side: -1, key: widget.key, ignoreSelection: true }),
      Decoration.inline(
        range.from,
        range.to,
        { class: className ?? "", "aria-hidden": "true" },
        { inclusiveStart: false, inclusiveEnd: false },
      ),
    );
  }
  return DecorationSet.create(doc, decorations);
}

/** The mention that ends at `pos` (Backspace) or starts at `pos` (Delete), if any. */
function adjacentMention(
  state: EditorState,
  direction: "backward" | "forward",
): MentionRange | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const pos = selection.from;
  return (
    findMentionRanges(state.doc).find((range) =>
      direction === "backward"
        ? pos > range.from && pos <= range.to
        : pos >= range.from && pos < range.to,
    ) ?? null
  );
}

/**
 * Shows the viewer's name for every stored mention. Nothing here writes to the document; the
 * only transactions are the ones that delete a whole mention on Backspace or Delete.
 */
export const MemberMentionView = Extension.create<MemberMentionViewOptions, Storage>({
  name: "memberMentionView",

  addOptions() {
    return { directory: undefined, unavailableName: undefined };
  },

  addStorage() {
    return { directory: this.options.directory, generation: 0 };
  },

  addProseMirrorPlugins() {
    const storage = this.storage;
    const unavailableName = this.options.unavailableName;
    const nobody: MentionDirectory = () => undefined;
    let cache: { doc: ProseMirrorNode; generation: number; set: DecorationSet } | null = null;
    return [
      new Plugin({
        key: viewKey,
        props: {
          decorations: (state) => {
            if (cache && cache.doc === state.doc && cache.generation === storage.generation) {
              return cache.set;
            }
            const set = buildDecorations(state.doc, storage.directory ?? nobody, unavailableName);
            cache = { doc: state.doc, generation: storage.generation, set };
            return set;
          },
          handleKeyDown: (view, event) => {
            if (!view.editable || event.isComposing) return false;
            if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
            const direction =
              event.key === "Backspace" ? "backward" : event.key === "Delete" ? "forward" : null;
            if (direction === null) return false;
            const range = adjacentMention(view.state, direction);
            if (range === null) return false;
            view.dispatch(view.state.tr.delete(range.from, range.to).scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});

/**
 * Replaces the directory of an editor built with {@link MemberMentionView} and repaints. For a
 * directory that loads or changes after the editor was created. A view refresh, never a document
 * edit: it adds nothing to the undo history and marks nothing dirty.
 */
export function setMentionViewDirectory(
  editor: Editor,
  directory: MentionDirectory | undefined,
): void {
  const storage = (editor.storage as { memberMentionView?: Storage }).memberMentionView;
  if (!storage) return;
  storage.directory = directory;
  storage.generation += 1;
  editor.view.dispatch(editor.state.tr.setMeta(viewKey, true).setMeta("addToHistory", false));
}
