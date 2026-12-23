import type { JSONContent } from "@tiptap/core";
import { neutralizeMentionLabels } from "../mentions";
import { editorSchema } from "../schema";

const isEmptyParagraph = (node: JSONContent) => node.type === "paragraph" && !node.content?.length;

/**
 * Drops what an editor stores and Markdown cannot write: an empty paragraph beside other blocks
 * (a list item still opens with one) and formatting on a line break.
 */
function writable(node: JSONContent): JSONContent {
  if (node.type === "hardBreak") return { type: "hardBreak" };
  if (node.content === undefined) return node;
  const item = node.type === "listItem" || node.type === "taskItem";
  const kept = node.content.filter(
    (child, index) => !isEmptyParagraph(child) || (item && index === 0),
  );
  // A container still needs a block: one that held only empty paragraphs keeps the first.
  return { ...node, content: (kept.length > 0 ? kept : node.content.slice(0, 1)).map(writable) };
}

/**
 * Whether a parsed mirror file holds the document the server stores. It compares documents, not
 * their Markdown, which spells some different documents alike (the text `[[RMK-1]]` and a wiki
 * link). `server` is the stored body; its mention names are neutralized, as every export does.
 */
export function sameMirrorBody(file: unknown, server: unknown): boolean {
  const canonical = (body: unknown) => editorSchema.nodeFromJSON(writable(body as JSONContent));
  try {
    return canonical(file).eq(canonical(neutralizeMentionLabels(server)));
  } catch {
    return false;
  }
}
