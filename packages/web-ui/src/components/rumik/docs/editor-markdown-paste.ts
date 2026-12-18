/**
 * Explicit "Paste as Markdown" for the Docs editor, built on the shared `@rumik/markdown` parser.
 *
 * It is a separate action on purpose: an ordinary paste keeps the browser and Tiptap behavior for
 * plain text and compatible rich content. This one parses the whole fragment first and touches the
 * document only when every block is valid, so an unsupported construct leaves the selection and the
 * body exactly as they were and the caller can offer a literal paste instead.
 */
import { markdownToProsemirror, UnsupportedMarkdownError } from "@rumik/markdown";
import { neutralizeMentionLabels } from "@rumik/markdown/mentions";
import type { Editor } from "@tiptap/react";
import { isSafeHref, isSafeImageSrc } from "./editor-triggers";

/** The saved body limit (512 KiB). A larger fragment is refused before it is parsed. */
export const MAX_MARKDOWN_PASTE_BYTES = 512 * 1024;

export type MarkdownPasteResult =
  /** Inserted. `ignoredFrontmatter` is true when the fragment opened with a `---` block: it is
   *  never applied to the document's title, tags or permissions, and was not inserted either. */
  | { status: "inserted"; ignoredFrontmatter: boolean }
  /** The Markdown uses something the editor cannot represent. Nothing changed. */
  | { status: "unsupported"; construct: string; line: number }
  /** Nothing to paste, or the editor refused the parsed blocks. Nothing changed. */
  | { status: "empty" }
  | { status: "rejected" }
  | { status: "too-large" }
  | { status: "read-only" };

type JsonNode = {
  type?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
  [key: string]: unknown;
};

/** Rejects pasted Markdown carrying unsafe link hrefs or image srcs (`javascript:`, `data:`, etc.). */
function hasUnsafeUrl(node: JsonNode): boolean {
  if (node.type === "image") {
    const src = node.attrs?.src;
    if (typeof src !== "string" || !isSafeImageSrc(src)) return true;
  }
  if (Array.isArray(node.marks)) {
    for (const mark of node.marks) {
      if (mark.type === "link") {
        const href = mark.attrs?.href;
        if (typeof href !== "string" || !isSafeHref(href)) return true;
      }
    }
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (hasUnsafeUrl(child)) return true;
    }
  }
  return false;
}

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/**
 * Parses `markdown` into blocks this editor's schema accepts, or says why it cannot. Pure with
 * respect to the document: it reads only the schema.
 */
export function parseMarkdownFragment(
  editor: Editor,
  markdown: string,
):
  | { status: "ok"; blocks: JsonNode[]; ignoredFrontmatter: boolean }
  | Exclude<MarkdownPasteResult, { status: "inserted" } | { status: "read-only" }> {
  if (markdown.trim() === "") return { status: "empty" };
  if (utf8Length(markdown) > MAX_MARKDOWN_PASTE_BYTES) return { status: "too-large" };
  let parsed: ReturnType<typeof markdownToProsemirror>;
  try {
    parsed = markdownToProsemirror(markdown);
  } catch (error) {
    if (error instanceof UnsupportedMarkdownError) {
      return { status: "unsupported", construct: error.construct, line: error.line };
    }
    return { status: "rejected" };
  }
  const neutralized = neutralizeMentionLabels(parsed.content) as JsonNode;
  const blocks = (neutralized.content ?? []) as JsonNode[];
  const onlyEmptyParagraph =
    blocks.length === 1 && blocks[0]?.type === "paragraph" && !blocks[0]?.content?.length;
  if (blocks.length === 0 || onlyEmptyParagraph) return { status: "empty" };
  for (const block of blocks) {
    if (hasUnsafeUrl(block)) return { status: "rejected" };
  }
  try {
    // `check()` validates content expressions and marks, which `nodeFromJSON` alone does not.
    for (const block of blocks) editor.schema.nodeFromJSON(block).check();
  } catch {
    return { status: "rejected" };
  }
  return { status: "ok", blocks, ignoredFrontmatter: parsed.frontmatter !== null };
}

/**
 * Replaces the selection (or inserts at the caret) with the parsed Markdown, in one undo step.
 * The selection is only replaced after the whole fragment parsed and validated.
 */
export function pasteMarkdown(editor: Editor, markdown: string): MarkdownPasteResult {
  if (!editor.isEditable) return { status: "read-only" };
  const parsed = parseMarkdownFragment(editor, markdown);
  if (parsed.status !== "ok") return parsed;
  const { from, to } = editor.state.selection;
  const inserted = editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, parsed.blocks, { updateSelection: true })
    .run();
  return inserted
    ? { status: "inserted", ignoredFrontmatter: parsed.ignoredFrontmatter }
    : { status: "rejected" };
}

/**
 * Inserts `text` exactly as written, with no Markdown or HTML interpretation: one paragraph per
 * line, or the raw text inside a code block. The fallback after an unsupported Markdown paste.
 */
export function pasteLiteral(editor: Editor, text: string): boolean {
  if (!editor.isEditable || text === "") return false;
  const { from, to, $from } = editor.state.selection;
  const normalized = text.replace(/\r\n?/g, "\n");
  if ($from.parent.type.spec.code) {
    return editor
      .chain()
      .focus()
      .insertContentAt({ from, to }, { type: "text", text: normalized })
      .run();
  }
  const lines = normalized.replace(/\n+$/u, "").split("\n");
  const content: JsonNode[] = lines.map((line) =>
    line === ""
      ? { type: "paragraph" }
      : { type: "paragraph", content: [{ type: "text", text: line }] },
  );
  return editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, content, { updateSelection: true })
    .run();
}
