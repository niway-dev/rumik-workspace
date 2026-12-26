import { MAX_FOLDER_DEPTH } from "@rumik/domain/docs";
import { appError } from "./errors";

export { MAX_FOLDER_DEPTH };

/**
 * Validation of the names a docs bank holds: folder names (which become directory names in the
 * Desktop `.md` mirror, so they must be safe on every filesystem), document titles and slugs, tags
 * and icons. Pure; every refusal is `VALIDATION`.
 */

export const MAX_FOLDER_NAME = 80;
export const MAX_DOC_TITLE = 200;
export const MAX_SLUG_LENGTH = 80;
export const MAX_DOC_TAGS = 12;
export const MAX_TAG_LENGTH = 32;
/** The longest icon token `ICON_TOKEN` allows (1 + 31); the Markdown package's `frontmatter.ts` keeps the same value. */
export const MAX_ICON_LENGTH = 32;

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const FORBIDDEN_CHARS = /[/\\\p{Cc}]/u;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;
const EMOJI =
  /^\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*$/u;
const ICON_TOKEN = /^[a-z][a-z0-9-]{0,31}$/;

function invalid(field: string, message: string): never {
  throw appError("VALIDATION", message, { field });
}

/**
 * A folder name: 1 to 80 characters, NFC-normalized, with no `/`, `\` or control character, not
 * `.` or `..`, no leading or trailing dot or space, and not a Windows reserved device name (with or
 * without an extension). Returns the NFC form.
 */
export function validateFolderName(value: string, field = "name"): string {
  const name = value.normalize("NFC");
  if (name.length < 1 || name.length > MAX_FOLDER_NAME) {
    return invalid(field, `${field} must be 1 to ${MAX_FOLDER_NAME} characters`);
  }
  if (FORBIDDEN_CHARS.test(name)) return invalid(field, `${field} holds a forbidden character`);
  if (name === "." || name === ".." || name.startsWith(".") || name.endsWith(".")) {
    return invalid(field, `${field} must not start or end with a dot`);
  }
  if (name.startsWith(" ") || name.endsWith(" ")) {
    return invalid(field, `${field} must not start or end with a space`);
  }
  if (WINDOWS_RESERVED.test(name.split(".")[0]!.trimEnd())) {
    return invalid(field, `${field} is a reserved name`);
  }
  return name;
}

/**
 * The folder a document's title names: a valid folder name, cut to fit. `attempt` 2 and up adds
 * ` (2)`, for when a sibling already has the name.
 */
export function folderNameFromTitle(title: string, attempt = 1): string {
  const suffix = attempt === 1 ? "" : ` (${attempt})`;
  const cut = (value: string, length: number) =>
    value
      .slice(0, length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .replace(/[. ]+$/, "");
  let base = title
    .normalize("NFC")
    .replace(new RegExp(FORBIDDEN_CHARS, "gu"), "-")
    .replace(/^[. ]+/, "");
  if (WINDOWS_RESERVED.test((base.split(".")[0] ?? "").trimEnd())) base = `Folder ${base}`;
  return `${cut(base, MAX_FOLDER_NAME - suffix.length) || "Untitled"}${suffix}`;
}

/** The form the sibling-uniqueness index compares. */
export function folderNameLower(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

export function validateDocTitle(value: string): string {
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_DOC_TITLE) {
    return invalid("title", `title must be 1 to ${MAX_DOC_TITLE} characters`);
  }
  return title;
}

/** kebab-case ASCII `[a-z0-9-]`, at most 80 characters; `doc` when nothing ASCII is left. */
export function slugFromTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, "");
  return slug === "" ? "doc" : slug;
}

/** Trimmed, lowercase, deduplicated in order; at most 12 tags of 1 to 32 letters, digits, `_` or `-`. */
export function validateDocTags(values: readonly string[]): string[] {
  const tags: string[] = [];
  for (const value of values) {
    const tag = value.trim().toLowerCase();
    if (tag.length < 1 || tag.length > MAX_TAG_LENGTH || !TAG.test(tag)) {
      return invalid("tags", `a tag must be 1 to ${MAX_TAG_LENGTH} letters, digits, _ or -`);
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > MAX_DOC_TAGS) return invalid("tags", `at most ${MAX_DOC_TAGS} tags`);
  return tags;
}

/** A closed lucide-style token (`file-text`) or one emoji grapheme, at most 32 characters. */
export function validateDocIcon(value: string): string {
  if (value.length < 1 || value.length > MAX_ICON_LENGTH) {
    return invalid("icon", `icon must be 1 to ${MAX_ICON_LENGTH} characters`);
  }
  if (ICON_TOKEN.test(value)) return value;
  if (EMOJI.test(value)) return value;
  return invalid("icon", "icon must be an icon name or one emoji");
}
