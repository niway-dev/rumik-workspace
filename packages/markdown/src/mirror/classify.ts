import { UnsupportedMarkdownError } from "../errors";
import { markdownToProsemirror, type MarkdownDocument } from "../from-markdown";
import { readFrontmatterId } from "./frontmatter-id";

export type ManifestEntry = {
  path: string;
  documentId: string;
  exportedRev: number;
  contentHash: string;
};
export type ScannedFile = { path: string; content: string };
export type MirrorScanInput = {
  manifest: readonly ManifestEntry[];
  /** Every .md file found under the mirror root. */
  files: readonly ScannedFile[];
  /** documentId -> current head revision on the server. */
  heads: ReadonlyMap<string, number>;
  /** The caller supplies SHA-256 hex. */
  hash: (content: string) => string;
};
export type FileEditResult =
  | { kind: "unchanged"; path: string; documentId: string }
  | { kind: "edit"; path: string; documentId: string; baseRev: number; doc: MarkdownDocument }
  | {
      kind: "conflict";
      path: string;
      documentId: string;
      baseRev: number;
      headRev: number;
      doc: MarkdownDocument;
    }
  | {
      kind: "rename";
      fromPath: string;
      toPath: string;
      documentId: string;
      baseRev: number;
      doc: MarkdownDocument;
      changed: boolean;
    }
  /** Action: warn and restore; never delete. */
  | { kind: "deleted"; path: string; documentId: string }
  /** An unresolved draft. */
  | { kind: "unknownBase"; path: string; claimedId: string; doc: MarkdownDocument }
  | { kind: "newDocument"; path: string; doc: MarkdownDocument }
  | { kind: "importError"; path: string; line: number; construct: string };

type Parsed = { ok: true; doc: MarkdownDocument } | { ok: false; line: number; construct: string };

function parse(content: string): Parsed {
  try {
    return { ok: true, doc: markdownToProsemirror(content) };
  } catch (error) {
    if (error instanceof UnsupportedMarkdownError) {
      return { ok: false, line: error.line, construct: error.construct };
    }
    return { ok: false, line: 1, construct: "parse" };
  }
}

/** CRLF to LF and one leading BOM stripped: an editor that rewrites either is not an edit. */
function normalize(content: string): string {
  return content.replace(/\r\n/g, "\n").replace(/^﻿/, "");
}

function sortKey(result: FileEditResult): string {
  return result.kind === "rename" ? result.toPath : result.path;
}

function assertValidManifest(manifest: readonly ManifestEntry[]): void {
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const entry of manifest) {
    if (paths.has(entry.path)) throw new Error(`Invalid manifest: duplicate path ${entry.path}`);
    paths.add(entry.path);
    if (ids.has(entry.documentId)) {
      throw new Error(`Invalid manifest: duplicate documentId ${entry.documentId}`);
    }
    ids.add(entry.documentId);
  }
}

/**
 * Classifies every file of a mirror scan (spec section 6). Pure: no I/O. Results are sorted by
 * path with the default string comparison (a rename by `toPath`), one per input except a rename,
 * which covers the missing old path and the new untracked path. Never deletes a document and
 * never throws on a file; only a corrupt manifest throws.
 */
export function classifyMirrorScan(input: MirrorScanInput): FileEditResult[] {
  assertValidManifest(input.manifest);
  const { manifest, heads, hash } = input;
  const files = input.files.map((file) => ({ path: file.path, content: normalize(file.content) }));

  const tracked = new Map(manifest.map((entry) => [entry.path, entry]));
  const scanned = new Set(files.map((file) => file.path));
  const missingById = new Map(
    manifest.filter((entry) => !scanned.has(entry.path)).map((entry) => [entry.documentId, entry]),
  );
  const liveIds = new Set(
    manifest.filter((entry) => scanned.has(entry.path)).map((entry) => entry.documentId),
  );

  const results: FileEditResult[] = [];
  const renamed = new Set<string>();

  const untracked = files
    .filter((file) => !tracked.has(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  for (const file of files) {
    const entry = tracked.get(file.path);
    if (!entry) continue;
    if (hash(file.content) === entry.contentHash) {
      results.push({ kind: "unchanged", path: file.path, documentId: entry.documentId });
      continue;
    }
    const parsed = parse(file.content);
    if (!parsed.ok) {
      results.push({
        kind: "importError",
        path: file.path,
        line: parsed.line,
        construct: parsed.construct,
      });
      continue;
    }
    const head = heads.get(entry.documentId);
    if (head === undefined || head === entry.exportedRev) {
      results.push({
        kind: "edit",
        path: file.path,
        documentId: entry.documentId,
        baseRev: entry.exportedRev,
        doc: parsed.doc,
      });
    } else {
      results.push({
        kind: "conflict",
        path: file.path,
        documentId: entry.documentId,
        baseRev: entry.exportedRev,
        headRev: head,
        doc: parsed.doc,
      });
    }
  }

  for (const file of untracked) {
    const id = readFrontmatterId(file.content);
    const parsed = parse(file.content);
    if (!parsed.ok) {
      results.push({
        kind: "importError",
        path: file.path,
        line: parsed.line,
        construct: parsed.construct,
      });
      continue;
    }
    if (id === null) {
      results.push({ kind: "newDocument", path: file.path, doc: parsed.doc });
      continue;
    }
    const missing = missingById.get(id);
    if (missing && !liveIds.has(id) && !renamed.has(id)) {
      renamed.add(id);
      results.push({
        kind: "rename",
        fromPath: missing.path,
        toPath: file.path,
        documentId: id,
        baseRev: missing.exportedRev,
        doc: parsed.doc,
        changed: hash(file.content) !== missing.contentHash,
      });
      continue;
    }
    results.push({ kind: "unknownBase", path: file.path, claimedId: id, doc: parsed.doc });
  }

  for (const entry of manifest) {
    if (scanned.has(entry.path) || renamed.has(entry.documentId)) continue;
    results.push({ kind: "deleted", path: entry.path, documentId: entry.documentId });
  }

  return results.sort((a, b) => {
    const left = sortKey(a);
    const right = sortKey(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}
