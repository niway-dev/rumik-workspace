import { usageError } from "../errors";
import { stableStringify } from "../json";
import {
  BASE_DIR,
  MANIFEST_FILE,
  isDocKey,
  readFileSafe,
  safeRelativePath,
  writeFileAtomic,
} from "./paths";

/** A conflict a push reported for one document; kept so a later edit of the file can resolve it. */
export type ConflictRecord = {
  /** The body revision of the remote text the report holds (`.rumik-conflicts/<KEY>/theirs.md`). */
  theirsBodyRev: number;
  theirsHash: string;
  /** The hash of the local file when the conflict was reported; a different hash means it was edited. */
  mineHash: string;
};

/** One checked-out document. The manifest, never the file's frontmatter, says which document a file is. */
export type ManifestEntry = {
  docId: string;
  key: string;
  scopeKey: string;
  teamKey?: string;
  /** Relative to the checkout folder, `/`-separated. */
  path: string;
  baseBodyRev: number;
  /** The document's own revision (bumps on title/metadata edits too); absent in older manifests. */
  docRev?: number;
  baseHash: string;
  conflict?: ConflictRecord;
};

export type Manifest = {
  version: 1;
  /** The workspace the checkout came from; absent in checkouts made by an older CLI. */
  workspaceId?: string;
  /** The team a `--team` checkout was made for; the default team of the new files a push creates. */
  teamKey?: string;
  /** Sorted by key. */
  docs: ManifestEntry[];
};

export const emptyManifest = (teamKey?: string): Manifest => ({
  version: 1,
  ...(teamKey === undefined ? {} : { teamKey }),
  docs: [],
});

/** `.rumik-base/DOC-3.md`, the text a file was written from. */
export const basePathOf = (key: string): string => `${BASE_DIR}/${key}.md`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function bad(reason: string): never {
  throw usageError(
    `${MANIFEST_FILE} is not a valid checkout manifest (${reason}). Remove the folder's manifest and run \`rumik docs checkout\` again, or restore it from version control.`,
  );
}

function parseConflict(raw: unknown, where: string): ConflictRecord {
  if (!isRecord(raw)) return bad(`${where}.conflict is not an object`);
  const { theirsBodyRev, theirsHash, mineHash } = raw;
  if (!Number.isInteger(theirsBodyRev) || (theirsBodyRev as number) < 0) {
    return bad(`${where}.conflict.theirsBodyRev`);
  }
  if (typeof theirsHash !== "string" || typeof mineHash !== "string") {
    return bad(`${where}.conflict hashes`);
  }
  return { theirsBodyRev: theirsBodyRev as number, theirsHash, mineHash };
}

/** Validates what was read from disk; nothing in a hand-edited manifest can name a path outside the folder. */
export function parseManifest(text: string): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad("not JSON");
  }
  if (!isRecord(raw) || raw.version !== 1) return bad("unknown version");
  if (!Array.isArray(raw.docs)) return bad("docs is not a list");
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const docs: ManifestEntry[] = [];
  for (const [index, item] of raw.docs.entries()) {
    const where = `docs[${index}]`;
    if (!isRecord(item)) return bad(`${where} is not an object`);
    const { docId, key, scopeKey, teamKey, path, baseBodyRev, docRev, baseHash, conflict } = item;
    if (typeof docId !== "string" || docId === "") return bad(`${where}.docId`);
    if (!isDocKey(key)) return bad(`${where}.key`);
    if (typeof scopeKey !== "string" || scopeKey === "") return bad(`${where}.scopeKey`);
    if (teamKey !== undefined && typeof teamKey !== "string") return bad(`${where}.teamKey`);
    const safe = safeRelativePath(path);
    if (safe === null)
      return bad(`${where}.path "${String(path)}" is not a safe relative .md path`);
    if (!Number.isInteger(baseBodyRev) || (baseBodyRev as number) < 0) {
      return bad(`${where}.baseBodyRev`);
    }
    if (docRev !== undefined && (!Number.isInteger(docRev) || (docRev as number) < 0)) {
      return bad(`${where}.docRev`);
    }
    if (typeof baseHash !== "string" || baseHash === "") return bad(`${where}.baseHash`);
    const pathKey = safe.toLowerCase();
    if (seenKeys.has(key) || seenIds.has(docId) || seenPaths.has(pathKey)) {
      return bad(`${where} repeats a key, id or path`);
    }
    seenKeys.add(key);
    seenIds.add(docId);
    seenPaths.add(pathKey);
    docs.push({
      docId,
      key,
      scopeKey,
      ...(teamKey === undefined ? {} : { teamKey }),
      path: safe,
      baseBodyRev: baseBodyRev as number,
      ...(docRev === undefined ? {} : { docRev: docRev as number }),
      baseHash,
      ...(conflict === undefined ? {} : { conflict: parseConflict(conflict, where) }),
    });
  }
  if (raw.teamKey !== undefined && typeof raw.teamKey !== "string") return bad("teamKey");
  if (
    raw.workspaceId !== undefined &&
    (typeof raw.workspaceId !== "string" || raw.workspaceId === "")
  ) {
    return bad("workspaceId");
  }
  return {
    version: 1,
    ...(raw.workspaceId === undefined ? {} : { workspaceId: raw.workspaceId as string }),
    ...(raw.teamKey === undefined ? {} : { teamKey: raw.teamKey as string }),
    docs: sortDocs(docs),
  };
}

const sortDocs = (docs: ManifestEntry[]): ManifestEntry[] =>
  [...docs].sort(
    (a, b) =>
      Number(a.key.split("-").pop()) - Number(b.key.split("-").pop()) || a.key.localeCompare(b.key),
  );

/** The folder's manifest, or `null` when it has none (a folder not yet checked out). */
export function readManifest(root: string): Manifest | null {
  const read = readFileSafe(root, MANIFEST_FILE);
  if (read.kind === "missing") return null;
  if (read.kind !== "text") return bad(`${MANIFEST_FILE} is not a plain file`);
  return parseManifest(read.text);
}

export function writeManifest(root: string, manifest: Manifest): void {
  writeFileAtomic(
    root,
    MANIFEST_FILE,
    `${JSON.stringify(JSON.parse(stableStringify({ ...manifest, docs: sortDocs(manifest.docs) })), null, 2)}\n`,
  );
}

/** A copy of the manifest with `entry` added or replaced (by key). */
export function withEntry(manifest: Manifest, entry: ManifestEntry): Manifest {
  return {
    ...manifest,
    docs: sortDocs([...manifest.docs.filter((item) => item.key !== entry.key), entry]),
  };
}
