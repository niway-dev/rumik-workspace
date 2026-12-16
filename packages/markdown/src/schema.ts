import { getSchema, type Extensions, type Node } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableCell, TableHeader, TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { Callout } from "./callout";
import { WikiLink } from "./wiki-link";

/**
 * A Markdown table cell is one line of inline content, so a cell holds one paragraph: the default
 * `block+` would let the editor build a cell the serializer flattens or cannot write.
 */
const OneParagraphCell = TableCell.extend({ content: "paragraph" });
const OneParagraphHeader = TableHeader.extend({ content: "paragraph" });

/**
 * The editor's extensions. `codeBlock` swaps the code block for one that renders a node view (the
 * issue composer's header with a language picker and a Copy button); its schema is the same.
 */
export function createEditorExtensions(options: { codeBlock?: Node } = {}): Extensions {
  return [
    StarterKit.configure({
      underline: false,
      link: { openOnClick: false, autolink: false },
      dropcursor: false,
      gapcursor: false,
      ...(options.codeBlock === undefined ? {} : { codeBlock: false }),
    }),
    ...(options.codeBlock === undefined ? [] : [options.codeBlock]),
    ...sharedExtensions,
  ];
}

const sharedExtensions: Extensions = [
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ tableCell: false, tableHeader: false }),
  OneParagraphCell,
  OneParagraphHeader,
  Image.configure({ inline: true }),
  Callout,
  WikiLink,
];

export const editorExtensions: Extensions = createEditorExtensions();

export const editorSchema: Schema = getSchema(editorExtensions);

/** The position of a mark in the schema; the order marks are nested and sorted in. */
const markNames = Object.keys(editorSchema.marks);
export function markRank(name: string): number {
  const index = markNames.indexOf(name);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

export { docDiffTransform } from "./doc-diff";
