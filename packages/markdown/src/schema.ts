import { getSchema, type Extensions, type NodeViewRenderer } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { Callout } from "./callout";
import { createFileBlock } from "./file-block";
import { createRecordingBlock } from "./recording-block";
import { WikiLink } from "./wiki-link";

/**
 * A Markdown table cell is one line of inline content, so a cell holds one paragraph: the default
 * `block+` would let the editor build a cell the serializer flattens or cannot write.
 */
const OneParagraphCell = TableCell.extend({ content: "paragraph" });
const OneParagraphHeader = TableHeader.extend({ content: "paragraph" });

/**
 * The editor's extensions. `codeBlockView` gives the code block a node view (the shared header
 * with a searchable language selector and an icon Copy button); `imageView` gives images a node
 * view (an uploaded image resolved to a signed URL, a remote one as a link); `fileBlockView` does
 * the same for the video player and PDF card, and `recordingBlockView` for a recording's
 * transcript card. None changes the schema.
 */
export function createEditorExtensions(
  options: {
    codeBlockView?: NodeViewRenderer;
    imageView?: NodeViewRenderer;
    fileBlockView?: NodeViewRenderer;
    recordingBlockView?: NodeViewRenderer;
  } = {},
): Extensions {
  const codeBlockView = options.codeBlockView;
  const codeBlock =
    codeBlockView === undefined
      ? undefined
      : CodeBlock.extend({
          addNodeView() {
            return codeBlockView;
          },
        });
  const image =
    options.imageView === undefined
      ? Image.configure({ inline: true })
      : Image.configure({ inline: true }).extend({
          addNodeView() {
            return options.imageView as NodeViewRenderer;
          },
        });
  return [
    StarterKit.configure({
      underline: false,
      link: { openOnClick: false, autolink: false },
      // The drop indicator: a dragged file or block shows where it will land, between blocks.
      dropcursor: { width: 2, color: false, class: "rumik-dropcursor" },
      gapcursor: false,
      ...(codeBlock === undefined ? {} : { codeBlock: false }),
    }),
    ...(codeBlock === undefined ? [] : [codeBlock]),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ tableCell: false, tableHeader: false }),
    OneParagraphCell,
    OneParagraphHeader,
    image,
    createFileBlock(options.fileBlockView),
    createRecordingBlock(options.recordingBlockView),
    Callout,
    WikiLink,
  ];
}

export const editorExtensions: Extensions = createEditorExtensions();

export const editorSchema: Schema = getSchema(editorExtensions);

/** The position of a mark in the schema; the order marks are nested and sorted in. */
const markNames = Object.keys(editorSchema.marks);
export function markRank(name: string): number {
  const index = markNames.indexOf(name);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

export { docDiffTransform } from "./doc-diff";
