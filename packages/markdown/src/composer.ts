import { Extension, InputRule, type Extensions, type NodeViewRenderer } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createEditorExtensions } from "./schema";

/** The languages the code block header offers; the terminal ones come first. */
export const CODE_LANGUAGES = [
  { value: "bash", label: "Bash" },
  { value: "sh", label: "Shell" },
  { value: "zsh", label: "Zsh" },
  { value: "json", label: "JSON" },
  { value: "ts", label: "TypeScript" },
  { value: "js", label: "JavaScript" },
  { value: "python", label: "Python" },
  { value: "sql", label: "SQL" },
  { value: "yaml", label: "YAML" },
  { value: "diff", label: "Diff" },
] as const;

/**
 * The issue composer's keys. A doc editor binds Cmd/Ctrl+Enter to a hard break; here the key is
 * the form's submit, so the editor takes it first and does nothing, and the event goes on to the
 * dialog's handler.
 */
const ComposerKeys = Extension.create({
  name: "composerKeys",
  priority: 1000,
  addKeyboardShortcuts() {
    return { "Mod-Enter": () => true };
  },
});

/** Typing `[text](https://…)` turns it into a link, as the other Markdown shortcuts turn their text. */
const MarkdownLink = Extension.create({
  name: "markdownLink",
  addInputRules() {
    const linkType = this.editor.schema.marks.link;
    if (linkType === undefined) return [];
    return [
      new InputRule({
        find: /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)$/,
        handler: ({ state, range, match }) => {
          const [, text, href] = match;
          if (text === undefined || href === undefined) return null;
          state.tr.replaceWith(
            range.from,
            range.to,
            state.schema.text(text, [linkType.create({ href })]),
          );
          return undefined;
        },
      }),
    ];
  },
});

/**
 * `- [ ] ` makes a task: the `- ` turns the line into a bullet, and `[ ] ` typed at the start of
 * that bullet turns the list into a task list (Tiptap's own rule only wraps a plain paragraph).
 * It acts only on a list of one item: converting a longer list would turn the earlier bullets
 * into checkboxes the author never asked for.
 */
const BulletToTask = Extension.create({
  name: "bulletToTask",
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const $from = state.doc.resolve(range.from);
          const list = $from.node(-2);
          if (list?.type.name !== "bulletList" || list.childCount !== 1) return null;
          const checked = (match[1] ?? "").toLowerCase() === "x";
          chain()
            .deleteRange(range)
            .toggleList("taskList", "taskItem")
            .updateAttributes("taskItem", { checked })
            .run();
          return undefined;
        },
      }),
    ];
  },
});

const placeholderKey = new PluginKey("composerPlaceholder");

/** The empty document's only paragraph carries the hint text, shown by CSS from `data-placeholder`. */
function Placeholder(text: string) {
  return Extension.create({
    name: "composerPlaceholder",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: placeholderKey,
          props: {
            decorations: ({ doc }) => {
              const only = doc.childCount === 1 ? doc.firstChild : null;
              if (only === null || only.type.name !== "paragraph" || only.content.size > 0) {
                return null;
              }
              return DecorationSet.create(doc, [
                Decoration.node(0, only.nodeSize, {
                  class: "rumik-md-empty",
                  "data-placeholder": text,
                }),
              ]);
            },
          },
        }),
      ];
    },
  });
}

/**
 * The extensions of the issue composer's description: the doc editor's schema (so the body round
 * trips to Markdown unchanged), the Markdown shortcuts Tiptap ships (`# `, `- `, `**bold**`,
 * `_italic_`, `` `code` ``, a fence with a language), links, and the key handling a modal needs.
 * No block handles and no `/` menu: this is a one-screen form, not a page.
 */
export function createComposerExtensions(options: {
  placeholder: string;
  /** A node view for the code block (header with the language and Copy); the plain block when omitted. */
  codeBlockView?: NodeViewRenderer;
  /** A node view for images; the plain image when omitted. */
  imageView?: NodeViewRenderer;
  /** A node view for file blocks (a video player or a file card); the bare block when omitted. */
  fileBlockView?: NodeViewRenderer;
  /** More extensions, placed last (the image upload of the app that has uploads). */
  extra?: Extensions;
}): Extensions {
  const view = options.codeBlockView;
  const codeBlock =
    view === undefined
      ? CodeBlock
      : CodeBlock.extend({
          addNodeView() {
            return view;
          },
        });
  return [
    ComposerKeys,
    ...createEditorExtensions({
      codeBlock,
      ...(options.imageView === undefined ? {} : { imageView: options.imageView }),
      ...(options.fileBlockView === undefined ? {} : { fileBlockView: options.fileBlockView }),
    }),
    MarkdownLink,
    BulletToTask,
    Placeholder(options.placeholder),
    ...(options.extra ?? []),
  ];
}
