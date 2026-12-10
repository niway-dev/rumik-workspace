import { getSchema, type Extensions } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import StarterKit from "@tiptap/starter-kit";
import { Callout } from "./callout";
import { WikiLink } from "./wiki-link";

export const editorExtensions: Extensions = [
  StarterKit.configure({
    underline: false,
    link: { openOnClick: false, autolink: false },
    dropcursor: false,
    gapcursor: false,
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
  Image.configure({ inline: true }),
  Callout,
  WikiLink,
];

export const editorSchema: Schema = getSchema(editorExtensions);

/** The position of a mark in the schema; the order marks are nested and sorted in. */
const markNames = Object.keys(editorSchema.marks);
export function markRank(name: string): number {
  const index = markNames.indexOf(name);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}
