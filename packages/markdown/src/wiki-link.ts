import { Node } from "@tiptap/core";

/** `[[KEY]]` and `[[KEY|label]]`: a reference to an issue by its key. */
export const WIKI_LINK_KEY = /^[A-Z][A-Z0-9]*-\d+$/;

export const WikiLink = Node.create({
  name: "wikiLink",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      // No default: `key` is required, so a wikiLink without one is invalid.
      key: {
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
