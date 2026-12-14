// Top-level blocks <-> Markdown, the form the offline merge hands to a conflict resolver
// (Layer 7.3). The three versions of one conflict are lists of ProseMirror blocks; a resolver
// reads and writes Markdown, so these two functions are the only bridge, and `markdownToBlocks`
// is the validation of whatever a resolver answers: text outside the editor schema throws.
import { UnsupportedMarkdownError } from "./errors";
import { markdownToProsemirror } from "./from-markdown";
import { prosemirrorToMarkdown } from "./to-markdown";

/** A top-level node of a ProseMirror `doc`. */
type Block = Record<string, unknown>;

export function blocksToMarkdown(blocks: Block[]): string {
  if (blocks.length === 0) return "";
  return prosemirrorToMarkdown({
    frontmatter: null,
    content: { type: "doc", content: blocks },
  } as Parameters<typeof prosemirrorToMarkdown>[0]);
}

/**
 * The blocks of `markdown`. Throws {@link UnsupportedMarkdownError} for a construct the editor
 * cannot hold, and for a front-matter block: a proposal for a few blocks has no metadata.
 */
export function markdownToBlocks(markdown: string): Block[] {
  const parsed = markdownToProsemirror(markdown);
  if (parsed.frontmatter !== null) throw new UnsupportedMarkdownError("yaml", 1);
  return (parsed.content.content ?? []) as Block[];
}
