import { Node } from "@tiptap/core";

export const CALLOUT_KINDS = ["note", "tip", "important", "warning", "caution"] as const;
export type CalloutKind = (typeof CALLOUT_KINDS)[number];

/** The block types a callout may hold: no table and no nested callout. */
const CALLOUT_CONTENT =
  "(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | horizontalRule)+";

/** A GitHub-alert style block: `> [!NOTE] title`, then the body. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: CALLOUT_CONTENT,
  defining: true,

  addAttributes() {
    return {
      kind: {
        default: "note",
        parseHTML: (element) => element.getAttribute("data-callout") || "note",
        renderHTML: (attributes) => ({ "data-callout": attributes.kind }),
      },
      title: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-title"),
        renderHTML: (attributes) => (attributes.title ? { "data-title": attributes.title } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-callout]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", HTMLAttributes, 0];
  },
});
