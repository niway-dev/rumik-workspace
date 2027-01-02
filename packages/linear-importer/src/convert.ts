import { repairMarkdown, type ProseDoc, type Repair } from "./repair";

export { KEPT_AS_CODE, type ProseDoc, type Repair } from "./repair";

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
 * Converts Markdown to the stored ProseMirror document with `@rumik/markdown`, repairing what the
 * converter refuses and saying what was repaired. See docs/features/linear-importer.md.
 */
export function toDocument(markdown: string): { content: ProseDoc; repairs: Repair[] } {
  return repairMarkdown(markdown);
}
