import { Node, type NodeViewRenderer } from "@tiptap/core";

export const FILE_BLOCK_NAME = "fileBlock";

/**
 * An uploaded video or PDF, as a block of its own. In Markdown it is a paragraph that holds only
 * `[name](attachment:<id>)`; `src` is that `attachment:<id>` and `name` the link text. The size and
 * type are not in the body: the view reads them from the attachment's row.
 */
export function createFileBlock(view?: NodeViewRenderer) {
  return Node.create({
    name: FILE_BLOCK_NAME,
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,

    addAttributes() {
      return {
        src: {
          default: "",
          parseHTML: (element) => element.getAttribute("data-src") ?? "",
          renderHTML: (attributes) => ({ "data-src": attributes.src }),
        },
        name: {
          default: "",
          parseHTML: (element) => element.getAttribute("data-name") ?? "",
          renderHTML: (attributes) => ({ "data-name": attributes.name }),
        },
      };
    },

    parseHTML() {
      return [{ tag: "div[data-file-block]" }];
    },

    renderHTML({ HTMLAttributes }) {
      return ["div", { ...HTMLAttributes, "data-file-block": "" }];
    },

    ...(view === undefined
      ? {}
      : {
          addNodeView() {
            return view;
          },
        }),
  });
}
