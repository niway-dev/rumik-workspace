/** Test helper: what a document looks like after it was saved as Markdown and opened again. */
import { markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import type { Editor, JSONContent } from "@tiptap/react";

/** Without the empty paragraphs at the end, which Markdown has no way to write. */
function withoutTrailingParagraphs(editor: Editor, doc: JSONContent): JSONContent {
  const content = [...((editor.schema.nodeFromJSON(doc).toJSON() as JSONContent).content ?? [])];
  while (content.length > 1) {
    const last = content[content.length - 1];
    if (last?.type !== "paragraph" || last.content?.length) break;
    content.pop();
  }
  return { type: "doc", content };
}

/** `[what the editor holds, what comes back from its Markdown]`, both in the same shape. */
export function roundTrip(editor: Editor): [JSONContent, JSONContent] {
  const markdown = prosemirrorToMarkdown({ frontmatter: null, content: editor.getJSON() });
  return [
    withoutTrailingParagraphs(editor, editor.getJSON()),
    withoutTrailingParagraphs(editor, markdownToProsemirror(markdown).content),
  ];
}
