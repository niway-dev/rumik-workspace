// Where a doc lives inside the desktop `.md` mirror (Layer 7.6). Pure: the Rust jail checks every
// path again before it touches the disk, this only decides what to ask for.
//
//   workspace/<folders>/DOC-<n>-<slug>.md          ws
//   teams/<teamId>/<folders>/DOC-<n>-<slug>.md     team:<teamId>   (keyed by the immutable id)
//   drafts/<folders>/DOC-<n>-<slug>.md             user:<memberId> (export only)
//
// A team is a directory named by its id, never its key, so renaming a team cannot move or break a
// file; a `.team-name` hint beside the files tells a person which team it is.
import { docKey, type DocFolderRow, type DocRow } from "./explorer";

/** The one file of a team directory that is a label, not a doc. */
export const MIRROR_TEAM_HINT = ".team-name";

/** The mirror's top-level directories and the one a rejected file is moved under. */
export const MIRROR_TOP_DIRS = ["workspace", "teams", "drafts"] as const;
export const MIRROR_CONFLICTS_DIR = "conflicts";

const MAX_SEGMENT_BYTES = 80;
const MAX_FOLDER_DEPTH = 24;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|\s|$)/i;
const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type MirrorScopeKind = "workspace" | "team" | "drafts";

/** The directory of a scope, or `null` for a scope the mirror does not hold. */
export function mirrorScopeDir(
  scopeKey: string,
): { dir: string; kind: MirrorScopeKind; teamId?: string } | null {
  if (scopeKey === "ws") return { dir: "workspace", kind: "workspace" };
  if (scopeKey.startsWith("team:")) {
    const teamId = scopeKey.slice("team:".length);
    return TEAM_ID.test(teamId) ? { dir: `teams/${teamId}`, kind: "team", teamId } : null;
  }
  if (scopeKey.startsWith("user:")) return { dir: "drafts", kind: "drafts" };
  return null;
}

/** The directory a team's files live in, and the hint file's path inside it. */
export function mirrorTeamHintPath(teamId: string): string | null {
  return TEAM_ID.test(teamId) ? `teams/${teamId}/${MIRROR_TEAM_HINT}` : null;
}

function truncateBytes(text: string, max: number): string {
  if (new TextEncoder().encode(text).length <= max) return text;
  let out = "";
  for (const char of text) {
    if (new TextEncoder().encode(out + char).length > max) break;
    out += char;
  }
  return out;
}

/**
 * One path segment from a user-chosen name: NFC, no separator or control character, no `:` and no
 * reserved Windows character, no leading or trailing dot or space, at most 80 bytes. Never empty.
 */
export function mirrorSegment(name: string, fallback: string): string {
  const cleaned = name
    .normalize("NFC")
    // oxlint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s-]+/, "")
    .replace(/[.\s-]+$/, "");
  const cut = truncateBytes(cleaned, MAX_SEGMENT_BYTES).replace(/[.\s-]+$/, "");
  if (cut === "") return fallback;
  if (!WINDOWS_RESERVED.test(cut)) return cut;
  // A Windows device name (`CON`, `nul.txt`, `COM1`) cannot be a file or folder there, whatever
  // follows its dot. A leading `_` changes the stem itself (an appended one would not: the stem of
  // `nul.txt_` is still `nul`), and the cut leaves it room inside the byte limit.
  return `_${truncateBytes(cut, MAX_SEGMENT_BYTES - 1).replace(/[.\s-]+$/, "")}`;
}

/** `DOC-<n>-<slug>.md`; the number alone keeps two docs titled alike apart. */
export function mirrorFileName(doc: Pick<DocRow, "number" | "slug" | "title">): string {
  const slug = mirrorSegment(doc.slug ?? doc.title, "");
  return slug === "" ? `${docKey(doc.number)}.md` : `${docKey(doc.number)}-${slug}.md`;
}

/**
 * The relative path of a doc, or `null` when the mirror does not hold its scope. The folder chain
 * is read from `folders`; a missing or archived parent ends the chain at the scope root, and a
 * chain deeper than 24 levels (or a cycle) is cut there. Folder names that collide after
 * sanitizing merge into one directory, which is safe: the file name carries the doc number.
 */
export function mirrorPathOf(
  doc: Pick<DocRow, "number" | "slug" | "title" | "scopeKey" | "folderId">,
  folders: readonly Pick<DocFolderRow, "id" | "name" | "parentFolderId" | "archivedAt">[],
): string | null {
  const scope = mirrorScopeDir(doc.scopeKey);
  if (scope === null) return null;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: string[] = [];
  const seen = new Set<string>();
  let cursor = doc.folderId;
  while (cursor !== undefined && chain.length < MAX_FOLDER_DEPTH) {
    const folder = byId.get(cursor);
    if (folder === undefined || folder.archivedAt !== undefined || seen.has(folder.id)) break;
    seen.add(folder.id);
    chain.unshift(mirrorSegment(folder.name, "folder"));
    cursor = folder.parentFolderId;
  }
  return [scope.dir, ...chain, mirrorFileName(doc)].join("/");
}
