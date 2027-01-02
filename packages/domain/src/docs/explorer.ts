import { compareSortKeys } from "../sync/sort-key";
import { docFolderPath } from "./path";
import { normalizeDocTags } from "./tags";

/** Deepest folder nesting the docs bank accepts; shared with the server's validation. */
export const MAX_FOLDER_DEPTH = 8;

/** A `docFolders` row as the replica holds it (only what the tree needs). */
export type DocFolderRow = {
  id: string;
  scopeKey: string;
  parentFolderId?: string;
  name: string;
  sortKey: string;
  archivedAt?: number;
};

export type DocStatus = "draft" | "in_review" | "published" | "deprecated";

/** A `docs` row as the replica holds it (only what the tree and the table need). */
export type DocRow = {
  id: string;
  number: number;
  scopeKey: string;
  folderId?: string;
  title: string;
  slug?: string;
  icon?: string;
  status: DocStatus | string;
  ownerMemberId: string;
  /** The manual tags: what a person set on the doc. Nothing derived from the body is written here. */
  tags: string[];
  /**
   * The `#tags` of the saved body, as the server projected them (comparison keys). Absent on a row
   * from before the projection or from an older server: read it as none. Never merged into `tags`.
   */
  inlineTags?: string[];
  updatedAt?: number;
  publishedAt?: number;
  archivedAt?: number;
  /** Set while the doc is in the Trash; `archivedAt` is then set too. */
  deletedAt?: number;
  /** The doc's revision, as the replica holds it: every change to the doc raises it. */
  rev?: number;
  /** `publish`: the body only changes by publishing. Absent is live. */
  editMode?: "publish";
};

/** A `docGrants` row: the minimal shell that rides the grantee team's feed. */
export type DocGrantRow = {
  id: string;
  docId: string;
  scopeKey: string;
  sourceTeamId: string;
  granteeTeamId: string;
  role: "view" | "edit";
  docNumber: number;
  docTitle: string;
  docStatus: string;
  docIcon?: string;
  archivedAt?: number;
};

export type TreeNode =
  | {
      kind: "folder";
      id: string;
      label: string;
      children: TreeNode[];
      /** On a joined `a/b` row, its folders outermost first; the last is the row itself. */
      chain?: { id: string; name: string }[];
    }
  | { kind: "doc"; id: string; label: string; key: string; status: string; icon?: string }
  | {
      kind: "shared";
      id: string;
      label: string;
      key: string;
      status: string;
      number: number;
      role: "view" | "edit";
      sourceLabel: string;
      icon?: string;
    };

export type ExplorerSectionKind = "workspace" | "team" | "shared" | "drafts";

export type ExplorerSection = {
  kind: ExplorerSectionKind;
  /** The uppercase section label: `WORKSPACE`, the team key, `SHARED WITH <KEY>`, `PRIVATE`. */
  title: string;
  /** The scope the section lists (`ws`, `team:<id>`, `user:<id>`); a shared section has the grantee team's. */
  scopeKey: string;
  /** The team's name, on a team section and on a shared section (the grantee team). Absent otherwise. */
  teamName?: string;
  nodes: TreeNode[];
};

/** `DOC-<number>`: the immutable workspace-wide key of a doc. */
export function docKey(number: number): string {
  return `DOC-${number}`;
}

const byLabel = (a: { label: string }, b: { label: string }) =>
  a.label.localeCompare(b.label, undefined, { sensitivity: "base" });

/** How the explorer orders the docs of a folder: by title, or by the last edit (newest first). */
export type DocsSort = "name" | "updated";

/** The folder tree of one scope: folders first (by sort key, then name), then docs (by `sort`). */
function buildScopeTree(folders: DocFolderRow[], docs: DocRow[], sort: DocsSort): TreeNode[] {
  const liveFolders = folders.filter((folder) => folder.archivedAt === undefined);
  const known = new Set(liveFolders.map((folder) => folder.id));
  const childrenOf = (parent: string | undefined): TreeNode[] => {
    const subfolders = liveFolders
      .filter((folder) =>
        parent === undefined
          ? folder.parentFolderId === undefined || !known.has(folder.parentFolderId)
          : folder.parentFolderId === parent,
      )
      .sort((a, b) => compareSortKeys(a.sortKey, b.sortKey) || a.name.localeCompare(b.name))
      .map((folder): TreeNode => ({
        kind: "folder",
        id: folder.id,
        label: folder.name,
        children: childrenOf(folder.id),
      }));
    const leaves = docs
      .filter((entry) =>
        parent === undefined
          ? entry.folderId === undefined || !known.has(entry.folderId)
          : entry.folderId === parent,
      )
      .sort(
        (a, b) =>
          (sort === "updated" ? (b.updatedAt ?? 0) - (a.updatedAt ?? 0) : 0) ||
          byLabel({ label: a.title }, { label: b.title }),
      )
      .map((entry): TreeNode => ({
        kind: "doc",
        id: entry.id,
        label: entry.title,
        key: docKey(entry.number),
        status: entry.status,
        ...(entry.icon === undefined ? {} : { icon: entry.icon }),
      }));
    return [...subfolders, ...leaves];
  };
  return childrenOf(undefined);
}

export type ExplorerInput = {
  folders: DocFolderRow[];
  docs: DocRow[];
  grants: DocGrantRow[];
  /** The teams the explorer is about: the one team in a team's Docs, every joined team in Workspace Docs. */
  teams: { id: string; name: string; key: string }[];
  memberId: string;
  /** Names of teams that are not in `teams` (the source side of a grant). */
  teamNames?: Record<string, string>;
  /** The order of the docs inside each folder. A grant carries no edit time: shared docs stay by name. */
  sort?: DocsSort;
};

/**
 * The four explorer trees: `WORKSPACE` (`ws`), one `<TEAM>` per team, `SHARED WITH <TEAM>`
 * (active grants, minimal shell only) and `PRIVATE` (`user:<member>`). Archived rows are hidden;
 * a draft of another member never appears.
 */
export function buildExplorerSections(input: ExplorerInput): ExplorerSection[] {
  const { folders, docs, grants, teams, memberId, sort = "name" } = input;
  const live = docs.filter((entry) => entry.archivedAt === undefined);
  const scoped = (scopeKey: string): TreeNode[] =>
    buildScopeTree(
      folders.filter((folder) => folder.scopeKey === scopeKey),
      live.filter((entry) => entry.scopeKey === scopeKey),
      sort,
    );
  const sections: ExplorerSection[] = [
    { kind: "workspace", title: "WORKSPACE", scopeKey: "ws", nodes: scoped("ws") },
  ];
  for (const team of teams) {
    sections.push({
      kind: "team",
      title: team.key.toUpperCase(),
      scopeKey: `team:${team.id}`,
      teamName: team.name,
      nodes: scoped(`team:${team.id}`),
    });
  }
  for (const team of teams) {
    const nodes = grants
      .filter((grant) => grant.granteeTeamId === team.id && grant.archivedAt === undefined)
      .map((grant): TreeNode => {
        const sourceName =
          input.teamNames?.[grant.sourceTeamId] ??
          teams.find((entry) => entry.id === grant.sourceTeamId)?.name ??
          "Team";
        return {
          kind: "shared",
          id: grant.docId,
          label: grant.docTitle,
          key: docKey(grant.docNumber),
          status: grant.docStatus,
          number: grant.docNumber,
          role: grant.role,
          sourceLabel: `${sourceName} (shared)`,
          ...(grant.docIcon === undefined ? {} : { icon: grant.docIcon }),
        };
      })
      .sort(byLabel);
    sections.push({
      kind: "shared",
      title: `SHARED WITH ${team.key.toUpperCase()}`,
      scopeKey: `team:${team.id}`,
      teamName: team.name,
      nodes,
    });
  }
  sections.push({
    kind: "drafts",
    title: "PRIVATE",
    scopeKey: `user:${memberId}`,
    nodes: scoped(`user:${memberId}`),
  });
  return sections;
}

/**
 * `a/b`: a folder whose only child is one folder is shown as one row named `a/b` that acts as the
 * inner folder (so `+ Doc` on it creates a doc in `b`). A folder with a doc, or with two children,
 * stays as it is.
 */
export function compactTree(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) => {
    if (node.kind !== "folder") return node;
    let current = node;
    const chain = [{ id: node.id, name: node.label }];
    while (current.children.length === 1) {
      const only = current.children[0];
      if (only?.kind !== "folder") break;
      chain.push({ id: only.id, name: only.label });
      current = only;
    }
    const children = compactTree(current.children);
    if (chain.length === 1) return { ...current, children };
    return { ...current, label: chain.map((link) => link.name).join("/"), chain, children };
  });
}

/** The latest updated docs that are not archived, newest first. */
export function recentDocs(docs: DocRow[], limit = 8): DocRow[] {
  return docs
    .filter((doc) => doc.archivedAt === undefined)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || b.number - a.number)
    .slice(0, limit);
}

type DocsHome = { recent: DocRow[]; fromTeam: DocRow[] };

/** One pass per explorer value: the home and the owner names both ask, on every render. */
const homes = new WeakMap<object, DocsHome>();

/**
 * The rows of the Docs home, from the scopes the explorer shows: what was updated last, and what
 * other members published that is not already one of those. `input` is read as immutable.
 */
export function docsHome(input: {
  docs: readonly DocRow[];
  sections: readonly { scopeKey: string }[];
  memberId: string;
}): DocsHome {
  const known = homes.get(input);
  if (known !== undefined) return known;
  const scopes = new Set(input.sections.map((section) => section.scopeKey));
  const shown = input.docs.filter(
    (doc) => scopes.has(doc.scopeKey) && doc.archivedAt === undefined,
  );
  const recent = recentDocs(shown, 3);
  const listed = new Set(recent.map((doc) => doc.id));
  const fromTeam = shown
    .filter(
      (doc) =>
        !doc.scopeKey.startsWith("user:") &&
        doc.ownerMemberId !== input.memberId &&
        doc.publishedAt !== undefined &&
        !listed.has(doc.id),
    )
    .sort((a, b) => b.publishedAt! - a.publishedAt! || b.number - a.number)
    .slice(0, 4);
  const home = { recent, fromTeam };
  homes.set(input, home);
  return home;
}

/** Whether `compactTree` would change anything: some folder's only child is a folder. */
export function canCompactTree(nodes: TreeNode[]): boolean {
  return nodes.some(
    (node) =>
      node.kind === "folder" &&
      ((node.children.length === 1 && node.children[0]?.kind === "folder") ||
        canCompactTree(node.children)),
  );
}

/**
 * Where a doc made with no explicit target goes. On a team's Docs it is that team's section; on
 * Workspace Docs (every joined team has a section) it is the member's own drafts, so nothing is
 * filed in a team by accident. Without drafts it falls back to the workspace. Only an admin may
 * write `WORKSPACE`, so it comes last; a shared section is read-only and is never chosen.
 */
export function defaultNewDocSection(
  sections: ExplorerSection[],
  options: { inTeam: boolean },
): ExplorerSection | undefined {
  const team = sections.find((section) => section.kind === "team");
  const drafts = sections.find((section) => section.kind === "drafts");
  const workspace = sections.find((section) => section.kind === "workspace");
  return options.inTeam ? (team ?? drafts ?? workspace) : (drafts ?? workspace ?? team);
}

export type OutlineItem = { level: number; text: string };

function textOf(node: unknown): string {
  if (typeof node !== "object" || node === null) return "";
  const record = node as { text?: unknown; content?: unknown };
  if (typeof record.text === "string") return record.text;
  return Array.isArray(record.content) ? record.content.map(textOf).join("") : "";
}

/** The headings of a ProseMirror document, in order. A malformed body gives an empty outline. */
export function extractOutline(content: unknown): OutlineItem[] {
  if (typeof content !== "object" || content === null) return [];
  const blocks = (content as { content?: unknown }).content;
  if (!Array.isArray(blocks)) return [];
  const out: OutlineItem[] = [];
  const visit = (node: unknown) => {
    if (typeof node !== "object" || node === null) return;
    const record = node as { type?: unknown; attrs?: { level?: unknown }; content?: unknown };
    if (record.type === "heading") {
      const text = textOf(record).trim();
      const level = typeof record.attrs?.level === "number" ? record.attrs.level : 1;
      if (text !== "") out.push({ level, text });
      return;
    }
    if (Array.isArray(record.content)) record.content.forEach(visit);
  };
  blocks.forEach(visit);
  return out;
}

export type SpecDocCandidate = {
  id: string;
  key: string;
  title: string;
  source: "workspace" | "team" | "shared";
  /** The owning team of a team doc, or the source team of a shared doc; absent for workspace docs. */
  teamId?: string;
  /** The folder names from the scope root to the doc's folder; empty at the root or for a shared doc. */
  folderPath: string[];
  /** The manual tags and the `#tags` of the body together, normalized, in order. */
  tags: string[];
};

/**
 * The docs an issue of `teamId` may use as its spec or other documents: what the whole team can
 * read, as the server enforces it (`ws`, the team's own scope, an active grant to the team). A
 * draft or an archived doc is never offered.
 */
export function specDocCandidates(input: {
  docs: DocRow[];
  grants: DocGrantRow[];
  folders: readonly DocFolderRow[];
  teamId: string;
}): SpecDocCandidate[] {
  const { docs, grants, folders, teamId } = input;
  const own: SpecDocCandidate[] = [];
  const tagsOf = (entry: DocRow) => normalizeDocTags([...entry.tags, ...(entry.inlineTags ?? [])]);
  for (const entry of docs) {
    if (entry.archivedAt !== undefined) continue;
    if (entry.scopeKey === "ws") {
      own.push({
        id: entry.id,
        key: docKey(entry.number),
        title: entry.title,
        source: "workspace",
        folderPath: docFolderPath(entry, folders),
        tags: tagsOf(entry),
      });
    } else if (entry.scopeKey === `team:${teamId}`) {
      own.push({
        id: entry.id,
        key: docKey(entry.number),
        title: entry.title,
        source: "team",
        teamId,
        folderPath: docFolderPath(entry, folders),
        tags: tagsOf(entry),
      });
    }
  }
  const shared = grants
    .filter((grant) => grant.granteeTeamId === teamId && grant.archivedAt === undefined)
    .map((grant): SpecDocCandidate => ({
      id: grant.docId,
      key: docKey(grant.docNumber),
      title: grant.docTitle,
      source: "shared",
      teamId: grant.sourceTeamId,
      folderPath: [],
      tags: [],
    }));
  return [...own, ...shared];
}

/** One place a `.md` import can write: the structural shape of the web-ui `ImportDestination`. */
export type ImportDestinationView = {
  scopeKey: string;
  kind: "drafts" | "workspace" | "team";
  label: string;
  folders: { id: string; label: string }[];
  existingTitles: string[];
};

function collect(
  nodes: TreeNode[],
  path: string[],
  out: { folders: { id: string; label: string }[]; titles: string[] },
): void {
  for (const node of nodes) {
    if (node.kind === "doc") {
      out.titles.push(node.label);
    } else if (node.kind === "folder") {
      const next = [...path, node.label];
      out.folders.push({ id: node.id, label: next.join(" / ") });
      collect(node.children, next, out);
    }
  }
}

/**
 * Where a `.md` import may write, from the explorer sections: the member's private drafts first (the
 * default), then the workspace (any active member writes `ws` docs), then each team they belong to (named by
 * `teams`, else by the section title). Shared sections are left out (read-only shells). Each destination
 * carries its folders (by path) and the titles already there, for the same-title choice.
 */
export function buildImportDestinations(
  sections: ExplorerSection[],
  teams: { id: string; name: string }[] = [],
): ImportDestinationView[] {
  const make = (
    section: ExplorerSection,
    kind: "drafts" | "workspace" | "team",
    label: string,
  ): ImportDestinationView => {
    const out = { folders: [] as { id: string; label: string }[], titles: [] as string[] };
    collect(section.nodes, [], out);
    return {
      scopeKey: section.scopeKey,
      kind,
      label,
      folders: out.folders,
      existingTitles: out.titles,
    };
  };
  const drafts = sections.filter((section) => section.kind === "drafts");
  const workspace = sections.filter((section) => section.kind === "workspace");
  const teamSections = sections.filter((section) => section.kind === "team");
  return [
    ...drafts.map((section) => make(section, "drafts", "Drafts")),
    ...workspace.map((section) => make(section, "workspace", "Workspace")),
    ...teamSections.map((section) =>
      make(
        section,
        "team",
        teams.find((team) => `team:${team.id}` === section.scopeKey)?.name ?? section.title,
      ),
    ),
  ];
}
