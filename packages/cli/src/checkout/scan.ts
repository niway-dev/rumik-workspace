import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { usageError } from "../errors";
import { parseDocFile, type ParsedDocFile } from "./docfile";
import type { Manifest, ManifestEntry } from "./manifest";
import { hashText, readFileSafe, safeRelativePath } from "./paths";

export type FileStatus = "clean" | "modified" | "new" | "deleted" | "invalid";

/** What `status` and `push` know about one file. */
export type ScanItem = {
  path: string;
  status: FileStatus;
  /** The manifest entry, for a file that is (or was) a checked-out document. */
  entry?: ManifestEntry;
  /** A modified file whose last push ended in a conflict and that has not been edited since. */
  conflicted?: boolean;
  /** The file text and its parse, for `modified` and `new`. */
  text?: string;
  parsed?: ParsedDocFile;
  /** Why an `invalid` file is refused, with the exact line and construct when it is Markdown. */
  invalid?: { reason: string; line: number; construct: string };
  /** Something the user should know that does not stop the file (an ignored frontmatter key). */
  note?: string;
};

const MAX_FILES = 5000;
const MAX_DEPTH = 24;
const MARKDOWN = /\.md$/i;

type Found = { path: string; symlink: boolean };

/** Every `.md` file under `root`, never following a link and skipping every dot-entry (the CLI's own folders, `.git`). */
function walk(root: string): Found[] {
  const found: Found[] = [];
  const visit = (dir: string, prefix: string, depth: number) => {
    if (depth > MAX_DEPTH) {
      throw usageError(`${prefix || "."} is nested more than ${MAX_DEPTH} folders deep.`);
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        // Only learn whether a link points at a folder; it is never read or entered.
        let isDir = false;
        try {
          isDir = statSync(join(dir, entry.name)).isDirectory();
        } catch {
          // A dangling link.
        }
        if (isDir || MARKDOWN.test(entry.name)) found.push({ path: rel, symlink: true });
      } else if (entry.isDirectory()) {
        visit(join(dir, entry.name), rel, depth + 1);
      } else if (entry.isFile() && MARKDOWN.test(entry.name)) {
        found.push({ path: rel, symlink: false });
        if (found.length > MAX_FILES) {
          throw usageError(
            `More than ${MAX_FILES} .md files under the checkout folder; refusing to scan it.`,
          );
        }
      }
    }
  };
  visit(root, "", 0);
  return found;
}

function invalidItem(
  path: string,
  reason: string,
  construct: string,
  extra: Partial<ScanItem> = {},
  line = 0,
): ScanItem {
  return { path, status: "invalid", invalid: { reason, line, construct }, ...extra };
}

/** Reads one file for classification; returns an `invalid` item when it cannot be used. */
function readItem(
  root: string,
  path: string,
  extra: Partial<ScanItem>,
): ScanItem | { text: string } {
  const read = readFileSafe(root, path);
  switch (read.kind) {
    case "text":
      return { text: read.text };
    case "symlink":
      return invalidItem(path, "is a symbolic link, which is never followed", "symlink", extra);
    case "tooLarge":
      return invalidItem(path, `is ${read.bytes} bytes, over the size limit`, "tooLarge", extra, 1);
    case "notFile":
      return invalidItem(path, "is not a regular file", "notFile", extra);
    case "missing":
      return invalidItem(path, "disappeared while it was read", "missing", extra);
  }
}

function classifyText(path: string, text: string, extra: Partial<ScanItem>): ScanItem {
  const result = parseDocFile(path, text);
  if (!result.ok) {
    const { blocked } = result;
    return invalidItem(path, blocked.reason, blocked.construct, { ...extra, text }, blocked.line);
  }
  return { path, status: "modified", ...extra, text, parsed: result.file };
}

/** Classifies every file of a checkout folder against its manifest. Reads only; writes nothing. */
export function scanCheckout(root: string, manifest: Manifest): ScanItem[] {
  const items: ScanItem[] = [];
  const known = new Set<string>();
  const found = walk(root);
  const foundByPath = new Map(found.map((file) => [file.path, file]));

  for (const entry of manifest.docs) {
    known.add(entry.path);
    const extra: Partial<ScanItem> = { entry };
    if (!foundByPath.has(entry.path) && readFileSafe(root, entry.path).kind === "missing") {
      items.push({ path: entry.path, status: "deleted", entry });
      continue;
    }
    const read = readItem(root, entry.path, extra);
    if ("status" in read) {
      items.push(read);
      continue;
    }
    if (hashText(read.text) === entry.baseHash) {
      items.push({ path: entry.path, status: "clean", entry });
      continue;
    }
    const item = classifyText(entry.path, read.text, extra);
    if (item.status === "modified" && entry.conflict?.mineHash === hashText(read.text)) {
      item.conflicted = true;
    }
    items.push(item);
  }

  for (const file of found) {
    if (known.has(file.path)) continue;
    if (file.symlink) {
      items.push(invalidItem(file.path, "is a symbolic link, which is never followed", "symlink"));
      continue;
    }
    if (safeRelativePath(file.path) === null) {
      items.push(invalidItem(file.path, "has a name that is not safe to use", "unsafeName"));
      continue;
    }
    const read = readItem(root, file.path, {});
    if ("status" in read) {
      items.push(read);
      continue;
    }
    const item = classifyText(file.path, read.text, {});
    if (item.status === "modified") {
      item.status = "new";
      const ignored = [item.parsed?.fields.id, item.parsed?.fields.key].some(
        (v) => v !== undefined,
      );
      if (ignored) {
        item.note = "its frontmatter id/key are ignored: a new file always creates a new document";
      }
    }
    items.push(item);
  }
  return items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function countByStatus(items: readonly ScanItem[]): Record<FileStatus, number> {
  const counts: Record<FileStatus, number> = {
    clean: 0,
    modified: 0,
    new: 0,
    deleted: 0,
    invalid: 0,
  };
  for (const item of items) counts[item.status] += 1;
  return counts;
}
