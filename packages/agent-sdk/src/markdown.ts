import {
  type MarkdownDocument,
  UnsupportedMarkdownError,
  editorSchema,
  markdownToProsemirror,
  prosemirrorToMarkdown,
} from "@rumik/markdown";
import { localError } from "./errors";

/** A ProseMirror `doc` as the server stores and returns it. */
export type ProseMirrorDoc = { type: "doc"; content?: unknown[]; [key: string]: unknown };

export type ParsedMarkdown = {
  content: ProseMirrorDoc;
  /** The raw YAML between the `---` fences, or `null` when the file has none. */
  frontmatter: string | null;
};

/**
 * Markdown to the editor's ProseMirror JSON, checked locally: a construct the editor cannot hold
 * fails here with its line and construct (`RumikApiError` with `line`, `construct`, `field`), and a
 * document the schema rejects fails with `reason: "schema"`. Nothing is sent to the server.
 * `field` names where the text came from (`description`, `body`) so the message points at it.
 */
export function parseMarkdown(markdown: string, field: string): ParsedMarkdown {
  let parsed: ReturnType<typeof markdownToProsemirror>;
  try {
    parsed = markdownToProsemirror(markdown);
  } catch (error) {
    if (error instanceof UnsupportedMarkdownError) {
      throw localError(
        `${field}: Markdown line ${error.line} uses "${error.construct}", which the editor cannot hold.`,
        {
          field,
          reason: "unsupported_markdown",
          line: error.line,
          construct: error.construct,
          cause: error,
        },
      );
    }
    throw error;
  }
  const content = parsed.content as ProseMirrorDoc;
  try {
    editorSchema.nodeFromJSON(content).check();
  } catch (cause) {
    throw localError(`${field}: the Markdown does not fit the editor schema.`, {
      field,
      reason: "schema",
      cause,
    });
  }
  return { content, frontmatter: parsed.frontmatter };
}

/**
 * The body of a write as ProseMirror JSON: `markdown` (parsed and checked) or `content` already in
 * the editor's JSON. The body never carries YAML frontmatter (title, tags and status are separate
 * arguments), so a file that has some is refused instead of silently losing it.
 */
export function resolveBodyInput(
  input: { markdown?: string | undefined; content?: ProseMirrorDoc | undefined },
  field: string,
): ProseMirrorDoc {
  if (input.markdown !== undefined && input.content !== undefined) {
    throw localError(`${field}: send markdown or content, not both.`, {
      field,
      reason: "exclusive",
    });
  }
  if (input.content !== undefined) {
    if (input.content.type !== "doc") {
      throw localError(`${field}: content must be a ProseMirror doc.`, { field, reason: "schema" });
    }
    return input.content;
  }
  if (input.markdown === undefined) {
    throw localError(`${field}: send markdown or content.`, { field, reason: "missing" });
  }
  const parsed = parseMarkdown(input.markdown, field);
  if (parsed.frontmatter !== null) {
    throw localError(
      `${field}: the Markdown starts with YAML frontmatter; send the body without it and use the title, tags and status arguments.`,
      { field, reason: "frontmatter" },
    );
  }
  return parsed.content;
}

/** A stored body as Markdown, no frontmatter; a missing body is the empty string. */
export function bodyToMarkdown(content: unknown): string {
  if (
    typeof content !== "object" ||
    content === null ||
    (content as { type?: unknown }).type !== "doc"
  ) {
    return "";
  }
  return prosemirrorToMarkdown({
    frontmatter: null,
    content: content as MarkdownDocument["content"],
  });
}
