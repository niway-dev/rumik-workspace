import { UnsupportedMarkdownError } from "./errors";

export const DOC_STATUSES = ["draft", "in_review", "published", "deprecated"] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export const MAX_TAGS = 12;
export const MAX_TAG_LENGTH = 32;
export const MAX_TITLE_LENGTH = 200;
export const MAX_ICON_LENGTH = 32;

/** The typed fields of a document's frontmatter; every one is optional. */
export type DocFrontmatterFields = {
  id?: string;
  key?: string;
  title?: string;
  icon?: string;
  status?: DocStatus;
  owner?: string;
  tags?: string[];
};

export type ParsedFrontmatter = {
  fields: DocFrontmatterFields;
  /** Unknown top-level entries, each the raw lines of one key and its indented continuation. */
  extra: string[];
};

/** The order typed keys are written in; unknown keys follow, in their original order. */
const TYPED_ORDER = ["id", "key", "title", "icon", "status", "owner", "tags"] as const;
type TypedKey = (typeof TYPED_ORDER)[number];
const TYPED = new Set<string>(TYPED_ORDER);

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*)|[ \t]*)$/;
const DOC_KEY = /^[A-Z][A-Z0-9]*-[1-9]\d*$/;
const ICON_TOKEN = /^[a-z][a-z0-9-]{0,31}$/;
// The same rule as the server's `validateDocIcon` (`@rumik/convex-api` `lib/docNames.ts`): keep both in step.
const EMOJI_ICON =
  /^\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*$/u;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;
const PLAIN_SCALAR = /^[A-Za-z0-9_][A-Za-z0-9_.@/-]*$/;
const RESERVED_PLAIN = /^(?:true|false|yes|no|on|off|null|~|y|n)$/i;
const NUMBERISH = /^[-+]?(?:\d[\d_]*)?\.?\d+(?:[eE][-+]?\d+)?$|^0[xob]/i;

function fail(construct: string, line: number): never {
  throw new UnsupportedMarkdownError(construct, line);
}

/** A single-line YAML scalar: double-quoted, single-quoted or plain. */
function readScalar(raw: string, construct: string, line: number): string {
  const text = raw.trim();
  if (text.startsWith('"')) {
    if (text.length < 2 || !text.endsWith('"')) fail(construct, line);
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value !== "string") fail(construct, line);
      return value;
    } catch {
      return fail(construct, line);
    }
  }
  if (text.startsWith("'")) {
    if (text.length < 2 || !text.endsWith("'")) fail(construct, line);
    const inner = text.slice(1, -1);
    if (/(?<!')'(?!')/.test(inner)) fail(construct, line);
    return inner.replace(/''/g, "'");
  }
  if (/^[[{|>&*!%@`]/.test(text) || text.includes(": ") || text.includes(" #")) {
    return fail(construct, line);
  }
  return text;
}

function readFlowList(raw: string, line: number): string[] {
  const text = raw.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) fail("frontmatter:tags", line);
  const inner = text.slice(1, -1).trim();
  if (inner === "") return [];
  return inner.split(",").map((item) => readScalar(item, "frontmatter:tags", line));
}

function normalizeTags(values: string[], line: number): string[] {
  const tags: string[] = [];
  for (const value of values) {
    const tag = value.trim().toLowerCase();
    if (tag.length < 1 || tag.length > MAX_TAG_LENGTH || !TAG.test(tag)) {
      fail("frontmatter:tags", line);
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_TAGS) fail("frontmatter:tags", line);
  return tags;
}

function validateIcon(value: string, line: number): string {
  const ok =
    value.length >= 1 &&
    value.length <= MAX_ICON_LENGTH &&
    (ICON_TOKEN.test(value) || EMOJI_ICON.test(value));
  return ok ? value : fail("frontmatter:icon", line);
}

function assign(
  fields: DocFrontmatterFields,
  key: TypedKey,
  raw: string,
  block: string[],
  line: number,
): void {
  const construct = `frontmatter:${key}`;
  if (key === "tags") {
    const values =
      raw.trim() === ""
        ? block.map((item) => {
            const match = /^[ \t]+-[ \t]+(.*)$/.exec(item);
            if (match === null) return fail(construct, line);
            return readScalar(match[1]!, construct, line);
          })
        : readFlowList(raw, line);
    if (raw.trim() !== "" && block.length > 0) fail(construct, line);
    fields.tags = normalizeTags(values, line);
    return;
  }
  if (block.length > 0 || raw.trim() === "") fail(construct, line);
  const value = readScalar(raw, construct, line);
  switch (key) {
    case "id":
      if (value === "" || value.length > 64) fail(construct, line);
      fields.id = value;
      return;
    case "key":
      if (!DOC_KEY.test(value)) fail(construct, line);
      fields.key = value;
      return;
    case "title":
      // Trimmed first, like the server's `validateDocTitle`: the length rule is on what is stored.
      if (value.trim() === "" || value.trim().length > MAX_TITLE_LENGTH || /[\r\n]/.test(value)) {
        fail(construct, line);
      }
      fields.title = value.trim();
      return;
    case "icon":
      fields.icon = validateIcon(value, line);
      return;
    case "status":
      if (!(DOC_STATUSES as readonly string[]).includes(value)) fail(construct, line);
      fields.status = value as DocStatus;
      return;
    case "owner":
      if (value === "" || value.length > 64) fail(construct, line);
      fields.owner = value;
      return;
  }
}

/**
 * Reads the raw frontmatter of a document (`MarkdownDocument.frontmatter`) into its typed fields.
 * Unknown top-level keys are kept verbatim in `extra`. An invalid typed value, a duplicate key or a
 * line that is not `key: value` (a tab, a stray list item) throws `UnsupportedMarkdownError` with the
 * file line (the opening `---` is line 1) and a `frontmatter:<field>` construct. `null` is empty.
 */
export function parseDocFrontmatter(raw: string | null): ParsedFrontmatter {
  const fields: DocFrontmatterFields = {};
  const extra: string[] = [];
  if (raw === null) return { fields, extra };
  const lines = raw.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const seen = new Set<string>();
  let index = 0;
  while (index < lines.length) {
    const text = lines[index]!;
    const line = index + 2;
    if (text.trim() === "" || text.trimStart().startsWith("#")) {
      index += 1;
      continue;
    }
    if (text.startsWith("\t")) fail("frontmatter:syntax", line);
    const match = KEY_LINE.exec(text);
    if (match === null) fail("frontmatter:syntax", line);
    const name = match[1]!;
    const block: string[] = [];
    let next = index + 1;
    while (next < lines.length && (/^[ \t]/.test(lines[next]!) || lines[next] === "")) {
      block.push(lines[next]!);
      next += 1;
    }
    // A blank line that ends the entry belongs to nobody.
    while (block.length > 0 && block[block.length - 1] === "") block.pop();
    if (block.some((item) => item.startsWith("\t"))) fail("frontmatter:syntax", line);
    if (seen.has(name)) fail("frontmatter:duplicate", line);
    seen.add(name);
    if (TYPED.has(name)) {
      assign(fields, name as TypedKey, match[2] ?? "", block, line);
    } else {
      extra.push([text, ...block].join("\n"));
    }
    index = next;
  }
  return { fields, extra };
}

function writeScalar(value: string): string {
  if (
    PLAIN_SCALAR.test(value) &&
    !RESERVED_PLAIN.test(value) &&
    !NUMBERISH.test(value) &&
    !value.endsWith(":")
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * The inverse of `parseDocFrontmatter`: typed keys in a fixed order, then `extra` verbatim. The
 * result has no fences and no trailing newline, the shape `MarkdownDocument.frontmatter` holds, and
 * parsing it again gives the same fields and the same `extra`.
 */
export function serializeDocFrontmatter(fields: DocFrontmatterFields, extra: string[]): string {
  const out: string[] = [];
  for (const key of TYPED_ORDER) {
    const value = fields[key];
    if (value === undefined) continue;
    if (key === "tags") {
      out.push(`tags: [${(value as string[]).map(writeScalar).join(", ")}]`);
    } else {
      out.push(`${key}: ${writeScalar(value as string)}`);
    }
  }
  return [...out, ...extra].join("\n");
}
