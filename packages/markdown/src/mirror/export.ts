import { serializeDocFrontmatter, type DocFrontmatterFields } from "../frontmatter";
import type { JSONContent } from "@tiptap/core";
import { neutralizeMentionLabels } from "../mentions";
import { prosemirrorToMarkdown } from "../to-markdown";

/** The frontmatter of an exported doc: its id is what lets a moved or edited file find its doc. */
export type ExportedDocFields = Pick<
  DocFrontmatterFields,
  "id" | "key" | "title" | "icon" | "status" | "tags"
>;

/**
 * The Markdown file of a doc for the desktop mirror (Layer 7.6): typed frontmatter, then the body.
 * `content` is a ProseMirror `doc` as `bodies.contentJson` stores it; a doc with no body yet is
 * passed as `null` and writes only the frontmatter.
 */
export function exportDocMarkdown(fields: ExportedDocFields, content: unknown): string {
  const doc: JSONContent =
    typeof content === "object" && content !== null && (content as JSONContent).type === "doc"
      ? (content as JSONContent)
      : { type: "doc", content: [{ type: "paragraph" }] };
  const clean: DocFrontmatterFields = {};
  for (const [key, value] of Object.entries(fields)) {
    // An untitled doc has `title: ""`; the parser rejects an empty title, so the key is left out.
    if (value === "") continue;
    if (value !== undefined && !(Array.isArray(value) && value.length === 0)) {
      (clean as Record<string, unknown>)[key] = value;
    }
  }
  return prosemirrorToMarkdown({
    frontmatter: serializeDocFrontmatter(clean, []),
    content: neutralizeMentionLabels(doc),
  });
}
