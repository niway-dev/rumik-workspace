import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { usageError } from "../errors";

/** The manifest of a checkout folder, next to its files. */
export const MANIFEST_FILE = ".rumik-checkout.json";
/** One snapshot per document, the text each file was written from (the base of a three-way merge). */
export const BASE_DIR = ".rumik-base";
/** Where a push that met a conflict writes its report. */
export const CONFLICTS_DIR = ".rumik-conflicts";

const DOC_KEY = /^[A-Z][A-Z0-9]*-[1-9]\d*$/;
const MAX_PATH_CHARS = 512;
const MAX_SEGMENT_BYTES = 255;
/** A file bigger than this is never read: the server caps a body at 512 KiB of JSON. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export const isDocKey = (value: unknown): value is string =>
  typeof value === "string" && DOC_KEY.test(value);

// See docs/features/cli.md (server data).
export function assertKey(key: unknown, kind: "a document" | "an issue"): asserts key is string {
  if (!isDocKey(key)) {
    throw usageError(
      `The server returned ${JSON.stringify(key)} as ${kind} key, which is not one. Refusing to use it in a file path.`,
    );
  }
}

// See docs/features/cli.md (server data).
function segmentsOf(rel: string): string[] {
  const segments = rel.split("/");
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("\\"))) {
    throw usageError(`Refusing "${rel}": it is not a path inside the checkout folder.`);
  }
  return segments;
}

/**
 * A checkout-relative path as it is stored in the manifest: `/`-separated, no empty, `.` or `..`
 * segment, no drive letter, backslash or control character, ending in `.md`. `null` when it is not
 * one, so nothing a hand-edited manifest says can reach outside the folder.
 */
export function safeRelativePath(path: unknown): string | null {
  if (typeof path !== "string" || path === "" || path.length > MAX_PATH_CHARS) return null;
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return null;
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return null;
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") return null;
    if (new TextEncoder().encode(segment).length > MAX_SEGMENT_BYTES) return null;
  }
  // Names the CLI owns, and any dot-folder (`.git`, `.rumik-base`): a document never lives there.
  if (segments.slice(0, -1).some((segment) => segment.startsWith("."))) return null;
  if (!/\.md$/i.test(path) || segments.at(-1)!.startsWith(".")) return null;
  return path;
}

/** The absolute path of `rel` inside `root`; a path that is not a safe relative one is refused. */
export function resolveInside(root: string, rel: string): string {
  const safe = safeRelativePath(rel);
  if (safe === null)
    throw usageError(`Unsafe path "${rel}": a checkout holds only relative .md files.`);
  return join(root, ...safe.split("/"));
}

function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Throws when `rel` or any folder on the way to it is a symbolic link. A link is never followed:
 * not to read a file, and not to write one (a pre-planted link would send a write outside).
 */
export function assertNoSymlinks(root: string, rel: string): void {
  let current = root;
  for (const segment of rel.split("/")) {
    current = join(current, segment);
    const stat = lstatOrNull(current);
    if (stat === null) return;
    if (stat.isSymbolicLink()) {
      throw usageError(
        `Refusing "${rel}": ${current} is a symbolic link, and links are never followed.`,
      );
    }
  }
}

/** Creates the folders of `rel`'s parent one by one, refusing a link or a file in the way. */
function ensureParents(root: string, rel: string): void {
  let current = root;
  for (const segment of rel.split("/").slice(0, -1)) {
    current = join(current, segment);
    const stat = lstatOrNull(current);
    if (stat === null) mkdirSync(current);
    else if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw usageError(`Refusing "${rel}": ${current} is not a plain folder.`);
    }
  }
}

/**
 * Writes `content` to `rel` under `root` through a fresh temporary file renamed into place, so a
 * link at the target is replaced rather than followed and a crash never leaves half a file. The
 * path may name a dot-folder of the CLI (`.rumik-base/DOC-3.md`), so it is checked by
 * {@link assertNoSymlinks}, not by {@link safeRelativePath}.
 */
export function writeFileAtomic(root: string, rel: string, content: string): void {
  const segments = segmentsOf(rel);
  assertNoSymlinks(root, rel);
  ensureParents(root, rel);
  const target = join(root, ...segments);
  const temp = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.rumik-tmp`;
  try {
    writeFileSync(temp, content, { flag: "wx", mode: 0o644 });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export type ReadResult =
  | { kind: "text"; text: string }
  | { kind: "missing" }
  | { kind: "symlink" }
  | { kind: "tooLarge"; bytes: number }
  | { kind: "notFile" };

/** Reads `rel` as text without following a link; says why when it cannot. */
export function readFileSafe(root: string, rel: string): ReadResult {
  const parts = rel.split("/");
  let current = root;
  for (const [index, segment] of parts.entries()) {
    current = join(current, segment);
    const stat = lstatOrNull(current);
    if (stat === null) return { kind: "missing" };
    if (stat.isSymbolicLink()) return { kind: "symlink" };
    if (index === parts.length - 1) {
      if (!stat.isFile()) return { kind: "notFile" };
      if (stat.size > MAX_FILE_BYTES) return { kind: "tooLarge", bytes: stat.size };
    } else if (!stat.isDirectory()) return { kind: "notFile" };
  }
  return { kind: "text", text: readFileSync(current, "utf8") };
}

// See docs/features/cli.md (server data).
export function removeOwnDir(root: string, rel: string): void {
  const segments = segmentsOf(rel);
  if (segments[0] !== CONFLICTS_DIR || segments.length < 2) {
    throw usageError(`Refusing to remove "${rel}": it is not a folder inside ${CONFLICTS_DIR}.`);
  }
  const target = join(root, ...segments);
  const stat = lstatOrNull(target);
  if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) return;
  assertNoSymlinks(root, rel);
  rmSync(target, { recursive: true, force: true });
}

/** The text a hash is taken of: no byte order mark, LF line ends, exactly one trailing newline. */
export function normalizeText(text: string): string {
  const unix = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  return `${unix.replace(/\n+$/, "")}\n`;
}

export const hashText = (text: string): string =>
  `sha256:${createHash("sha256").update(normalizeText(text)).digest("hex")}`;

/**
 * A UUIDv7-shaped id derived from `parts`: the same file at the same base revision always gets the
 * same `operationId`, so a retry of a push that already landed replays instead of writing twice.
 */
export function deriveId(...parts: string[]): string {
  const bytes = Buffer.from(
    createHash("sha256").update(parts.join("\u0000")).digest().subarray(0, 16),
  );
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
