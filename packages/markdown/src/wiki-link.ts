import { Node } from "@tiptap/core";

/** `[[KEY]]` and `[[KEY|label]]`: a reference to an issue by its key. */
export const WikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      // Tiptap gives every attribute a null default unless `isRequired` is set, and ProseMirror
      // hands `null` to a node created with no attrs at all, so `validate` is what rejects a
      // wikiLink without a key.
      key: {
        isRequired: true,
        validate: (value: unknown) => {
          if (typeof value !== "string" || value === "") {
            throw new RangeError("A wikiLink needs a key");
          }
        },
        parseHTML: (element) => element.getAttribute("data-wiki-link"),
        renderHTML: (attributes) => ({ "data-wiki-link": attributes.key }),
      },
      label: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-label"),
        renderHTML: (attributes) => (attributes.label ? { "data-label": attributes.label } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-wiki-link]" }];
  },

  renderHTML({ node, HTMLAttributes }) {
    const label = node.attrs.label as string | null;
    return ["span", HTMLAttributes, label ?? (node.attrs.key as string)];
  },
});
