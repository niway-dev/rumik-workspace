// Where a doc lives and how its key is written, for the surfaces that list docs outside the
// explorer's tree (the command menu).
import type { DocFolderRow } from "./explorer";

/** `DOC-3`, `doc 3`, `doc3`, `#3` or `3`: the ways a member writes a doc key. */
const DOC_KEY_QUERY = /^(?:doc[\s-]*|#)?(\d+)$/i;

/** The doc number a search query names, when it names one by key. */
export function docKeyNumber(query: string): number | undefined {
  const number = DOC_KEY_QUERY.exec(query.trim())?.[1];
  return number === undefined ? undefined : Number(number);
}

/**
 * The folder names from the scope root to the doc's folder, outermost first. A folder that is not
 * held ends the walk, and so does a loop of folders that contain each other.
 */
export function docFolderPath(
  doc: { folderId?: string },
  folders: readonly DocFolderRow[],
): string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const names: string[] = [];
  const seen = new Set<string>();
  let id = doc.folderId;
  while (id !== undefined && !seen.has(id)) {
    seen.add(id);
    const folder = byId.get(id);
    if (folder === undefined) break;
    names.unshift(folder.name);
    id = folder.parentFolderId;
  }
  return names;
}

/**
 * `Engineering / Specs`: the scope's label, then the folder names down to the doc's folder. A team
 * scope that is not in `teams` reads `Shared with me`. A folder that is not held ends the path
 * there, as the explorer does.
 */
export function docPathLabel(
  doc: { scopeKey: string; folderId?: string },
  teams: readonly { id: string; name: string }[],
  folders: readonly DocFolderRow[],
): string {
  return [scopeLabel(doc.scopeKey, teams), ...docFolderPath(doc, folders)].join(" / ");
}

function scopeLabel(scopeKey: string, teams: readonly { id: string; name: string }[]): string {
  if (scopeKey === "ws") return "Workspace";
  if (scopeKey.startsWith("user:")) return "Private";
  return teams.find((team) => `team:${team.id}` === scopeKey)?.name ?? "Shared with me";
}
