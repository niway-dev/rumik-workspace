import { markdownToProsemirror } from "@rumik/markdown";

/** A ProseMirror `doc` node, as `@rumik/markdown` returns it and the issue body stores it. */
export type ProseDoc = { type: "doc"; content?: unknown[] };

/** The line a description ends with, so an imported issue keeps its Linear identity. */
export function footerFor(issue: { identifier: string; url: string }): string {
  return `---\n\nImported from Linear: [${issue.identifier}](${issue.url})`;
}

/**
 * The Markdown of an imported issue body: the Linear description, then the footer. An empty
 * description gives the footer alone.
 */
export function bodyMarkdown(issue: {
  description: string | null;
  identifier: string;
  url: string;
}): string {
  const description = (issue.description ?? "").trim();
  const footer = footerFor(issue);
  return description === "" ? footer : `${description}\n\n${footer}`;
}

/**
 * Converts Markdown to the stored ProseMirror document with `@rumik/markdown`. Markdown the
 * converter rejects is kept as plain paragraphs (one per line group), never dropped, and flagged
 * so the report can say so.
 */
export function toDocument(markdown: string): { content: ProseDoc; fallback: boolean } {
  try {
    // A leading newline keeps a description that opens with `---` (a thematic break) from being
    // read as YAML frontmatter and dropped; it does not change how the Markdown renders.
    const { content } = markdownToProsemirror(`\n${markdown}`);
    return { content: content as ProseDoc, fallback: false };
  } catch {
    const paragraphs = markdown
      .split(/\n{2,}/)
      .map((block) => block.trim())
      .filter((block) => block !== "")
      .map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));
    return { content: { type: "doc", content: paragraphs }, fallback: true };
  }
}
