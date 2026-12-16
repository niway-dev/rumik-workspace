import type { JSONContent } from "@tiptap/core";
import { UnsupportedMarkdownError } from "./errors";
import { markdownToProsemirror } from "./from-markdown";
import {
  MAX_TITLE_LENGTH,
  parseDocFrontmatter,
  type DocFrontmatterFields,
  type DocStatus,
} from "./frontmatter";

/** A source file larger than this is refused before parsing; the server caps a body at 512 KiB of JSON. */
export const MAX_IMPORT_BYTES = 524_288;
/** How many source lines are shown on each side of the blocking line. */
const CONTEXT_RADIUS = 2;

export type ImportTitleSource = "frontmatter" | "heading" | "fileName";

export type ImportContextLine = { line: number; text: string; highlight: boolean };

export type MarkdownImportReady = {
  status: "ready";
  fileName: string;
  sizeBytes: number;
  title: string;
  titleSource: ImportTitleSource;
  /** The typed frontmatter, shown read-only; `id` and `key` are listed but never applied. */
  frontmatter: DocFrontmatterFields;
  /** Frontmatter keys the document model has no field for; they are not imported. */
  ignoredKeys: string[];
  content: JSONContent;
};

export type MarkdownImportBlocked = {
  status: "blocked";
  fileName: string;
  sizeBytes: number;
  /** 1-based line of the first construct the dialect cannot hold. */
  line: number;
  /** The mdast node type or a specific reason (`html`, `frontmatter:status`, `tooLarge`, `binary`). */
  construct: string;
  /** The sentence the row shows, such as `raw HTML at line 9 (html)`. */
  reason: string;
  context: ImportContextLine[];
};

export type MarkdownImportInspection = MarkdownImportReady | MarkdownImportBlocked;

const CONSTRUCT_LABEL: Record<string, string> = {
  html: "raw HTML",
  footnoteDefinition: "a footnote",
  footnoteReference: "a footnote",
  linkReference: "a reference link",
  imageReference: "a reference image",
  definition: "a link definition",
  tableAlign: "an aligned table column",
  tableExtraCell: "a table row wider than its header",
  taskListMixed: "a list mixing checkboxes and plain items",
  orderedTaskList: "an ordered checkbox list",
  listItemStart: "a list item that does not start with text",
  codeMeta: "a code fence with extra info",
  codeWithMarks: "inline code inside another mark",
  emptyLink: "a link with no text",
  tooLarge: "a file over the size limit",
  binary: "binary content",
  invalidUtf8: "text that is not valid UTF-8",
};

function describeConstruct(construct: string): string {
  if (construct.startsWith("callout:")) return "an unsupported callout";
  if (construct.startsWith("frontmatter:")) return "invalid frontmatter";
  return CONSTRUCT_LABEL[construct] ?? "an unsupported construct";
}

function blocked(
  fileName: string,
  sizeBytes: number,
  source: string,
  construct: string,
  line: number,
): MarkdownImportBlocked {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const first = Math.max(1, line - CONTEXT_RADIUS);
  const last = Math.min(lines.length, line + CONTEXT_RADIUS);
  const context: ImportContextLine[] = [];
  for (let number = first; number <= last; number += 1) {
    context.push({ line: number, text: lines[number - 1] ?? "", highlight: number === line });
  }
  return {
    status: "blocked",
    fileName,
    sizeBytes,
    line,
    construct,
    reason:
      construct === "tooLarge"
        ? `file over ${MAX_IMPORT_BYTES / 1024} KiB (tooLarge)`
        : `${describeConstruct(construct)} at line ${line} (${construct})`,
    context: construct === "tooLarge" ? [] : context,
  };
}

function plainText(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  return (node.content ?? []).map(plainText).join("");
}

function headingTitle(content: JSONContent): string | null {
  for (const node of content.content ?? []) {
    if (node.type !== "heading") continue;
    const text = plainText(node).replace(/\s+/g, " ").trim();
    if (text !== "") return text;
  }
  return null;
}

function stem(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const name = base.replace(/\.(md|markdown|mdown|mkd)$/i, "").trim();
  return name === "" ? "Untitled" : name;
}

/** At most `MAX_TITLE_LENGTH` UTF-16 units, as the server counts, never splitting a character. */
function truncateTitle(title: string): string {
  let out = "";
  for (const character of title) {
    if (out.length + character.length > MAX_TITLE_LENGTH) break;
    out += character;
  }
  return out.trim();
}

/** A file whose size is known to pass the limit, so its text is never read. */
export function tooLargeInspection(fileName: string, sizeBytes: number): MarkdownImportBlocked {
  return blocked(fileName, sizeBytes, "", "tooLarge", 1);
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * Validates one `.md` file for import with the strict parser and reads what the import shows: the
 * title and where it came from, the typed frontmatter and the ignored keys. A file that holds a
 * construct outside the dialect is blocked whole, with the line and the lines around it; nothing of
 * it is imported (the docs-bank "Unsupported constructs" contract). Pure: it does no I/O.
 */
export function inspectMarkdownFile(fileName: string, text: string): MarkdownImportInspection {
  const sizeBytes = byteLength(text);
  if (sizeBytes > MAX_IMPORT_BYTES) return blocked(fileName, sizeBytes, "", "tooLarge", 1);
  if (text.includes("\u0000")) return blocked(fileName, sizeBytes, text, "binary", 1);
  // A reader replaces bytes that are not UTF-8 with U+FFFD, so one means the file was not text.
  if (text.includes("\u{fffd}")) return blocked(fileName, sizeBytes, text, "invalidUtf8", 1);
  try {
    const { frontmatter: rawFrontmatter, content } = markdownToProsemirror(text);
    const { fields, extra } = parseDocFrontmatter(rawFrontmatter);
    const ignoredKeys = extra.map((entry) => /^([^:]+):/.exec(entry)?.[1] ?? entry);
    let title: string;
    let titleSource: ImportTitleSource;
    const heading = headingTitle(content);
    if (fields.title !== undefined) {
      title = fields.title;
      titleSource = "frontmatter";
    } else if (heading !== null) {
      title = heading;
      titleSource = "heading";
    } else {
      title = stem(fileName);
      titleSource = "fileName";
    }
    title = truncateTitle(title);
    if (byteLength(JSON.stringify(content)) > MAX_IMPORT_BYTES) {
      return blocked(fileName, sizeBytes, "", "tooLarge", 1);
    }
    return {
      status: "ready",
      fileName,
      sizeBytes,
      title,
      titleSource,
      frontmatter: fields,
      ignoredKeys,
      content,
    };
  } catch (error) {
    if (error instanceof UnsupportedMarkdownError) {
      return blocked(fileName, sizeBytes, text, error.construct, error.line);
    }
    throw error;
  }
}

/**
 * The `createDocWithBody` fields of a ready file. The title always applies; `status` and `tags`
 * only when the owner opts in. `id`, `key`, `owner` and `icon` never apply: an import makes a new
 * document, so a pasted identity must not collide with or impersonate an existing one.
 */
export function importFields(
  file: MarkdownImportReady,
  options: { applyStatusAndTags: boolean },
): { title: string; status?: DocStatus; tags?: string[] } {
  const out: { title: string; status?: DocStatus; tags?: string[] } = { title: file.title };
  if (options.applyStatusAndTags) {
    if (file.frontmatter.status !== undefined) out.status = file.frontmatter.status;
    if (file.frontmatter.tags !== undefined && file.frontmatter.tags.length > 0) {
      out.tags = [...file.frontmatter.tags];
    }
  }
  return out;
}
