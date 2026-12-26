// The data of the Docs explorer: the docs, folders and grants of every warm scope, read once from
// the replica and shaped into the four trees by the shared domain code, plus the doc search by
// key (read from the rows) and by title (`doc_search`, FTS5 on the replica).
import { useMemo, useState } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import {
  buildExplorerSections,
  docKey,
  docKeyNumber,
  docPathLabel,
  docsHome,
  type DocsSort,
} from "@rumik/domain/docs";
import { titleWords } from "@rumik/domain/sync";
import type { DocFolderRow, DocGrantRow, DocRow, ExplorerSection } from "@rumik/domain/docs";
import { useReplicaSnapshot } from "./hooks";

type TeamInfo = { id: string; key: string; name: string };

export type DocsSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      /** Warm scopes with no cursor yet: a doc missing from them may only be not downloaded. */
      pendingScopes: string[];
      memberId: string;
      /** The warm teams of the viewer. */
      teams: TeamInfo[];
      /** Every team of the workspace by id, for the source side of a grant. */
      teamNames: Record<string, string>;
      folders: DocFolderRow[];
      docs: DocRow[];
      grants: DocGrantRow[];
    };

const DOCS_TABLES = ["$access", "$cursors", "teams", "docFolders", "docs", "docGrants"] as const;

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const optStr = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const optNum = (value: unknown): number | undefined =>
  typeof value === "number" ? value : undefined;

export function docRowOf(row: LocalRow): DocRow {
  const { data } = row;
  const folderId = optStr(data.folderId);
  const slug = optStr(data.slug);
  const icon = optStr(data.icon);
  const inlineTags = Array.isArray(data.inlineTags)
    ? data.inlineTags.filter((tag) => typeof tag === "string")
    : undefined;
  const updatedAt = optNum(data.updatedAt);
  const publishedAt = optNum(data.publishedAt);
  const archivedAt = optNum(data.archivedAt);
  const deletedAt = optNum(data.deletedAt);
  return {
    id: row.id,
    number: typeof data.number === "number" ? data.number : 0,
    scopeKey: row.scopeKey,
    ...(folderId === undefined ? {} : { folderId }),
    title: str(data.title),
    ...(slug === undefined ? {} : { slug }),
    ...(icon === undefined ? {} : { icon }),
    status: str(data.status, "draft"),
    ownerMemberId: str(data.ownerMemberId),
    tags: Array.isArray(data.tags) ? data.tags.filter((tag) => typeof tag === "string") : [],
    ...(inlineTags === undefined ? {} : { inlineTags }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
    rev: row.rev,
    ...(data.editMode === "publish" ? { editMode: "publish" as const } : {}),
  };
}

export function folderRowOf(row: LocalRow): DocFolderRow {
  const { data } = row;
  const parentFolderId = optStr(data.parentFolderId);
  const archivedAt = optNum(data.archivedAt);
  return {
    id: row.id,
    scopeKey: row.scopeKey,
    ...(parentFolderId === undefined ? {} : { parentFolderId }),
    name: str(data.name),
    sortKey: str(data.sortKey),
    ...(archivedAt === undefined ? {} : { archivedAt }),
  };
}

function grantRowOf(row: LocalRow): DocGrantRow {
  const { data } = row;
  const docIcon = optStr(data.docIcon);
  const archivedAt = optNum(data.archivedAt);
  return {
    id: row.id,
    docId: str(data.docId),
    scopeKey: row.scopeKey,
    sourceTeamId: str(data.sourceTeamId),
    granteeTeamId: str(data.granteeTeamId),
    role: data.role === "edit" ? "edit" : "view",
    docNumber: typeof data.docNumber === "number" ? data.docNumber : 0,
    docTitle: str(data.docTitle),
    docStatus: str(data.docStatus, "draft"),
    ...(docIcon === undefined ? {} : { docIcon }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
  };
}

/**
 * Reads the docs of every warm scope in one pass. It says `syncing` until the `ws` and `user:`
 * scopes have a cursor: before that, an empty tree cannot be told from one not yet downloaded.
 */
export async function readDocsSnapshot(store: ILocalStore): Promise<DocsSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { state: "syncing" };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return { state: "syncing" };
  const memberId = userScope.slice("user:".length);

  const warmTeamIds = access.scopes
    .filter((scope) => scope.startsWith("team:"))
    .map((scope) => scope.slice("team:".length));
  const teamRows = await store.listRows("teams", { scopeKey: "ws" });
  const live = teamRows.filter((row) => row.data.archivedAt === undefined);
  const teamNames: Record<string, string> = {};
  for (const row of live) teamNames[row.id] = str(row.data.name);
  const teams = live
    .filter((row) => warmTeamIds.includes(row.id))
    .map((row) => ({ id: row.id, key: str(row.data.key), name: str(row.data.name) }));

  const scopes = ["ws", userScope, ...teams.map((team) => `team:${team.id}`)];
  const folders: DocFolderRow[] = [];
  const docs: DocRow[] = [];
  const grants: DocGrantRow[] = [];
  for (const scopeKey of scopes) {
    const [folderRows, docRows, grantRows] = await Promise.all([
      store.listRows("docFolders", { scopeKey }),
      store.listRows("docs", { scopeKey }),
      store.listRows("docGrants", { scopeKey }),
    ]);
    folders.push(...folderRows.map(folderRowOf));
    docs.push(...docRows.map(docRowOf));
    grants.push(...grantRows.map(grantRowOf));
  }
  const pendingScopes = access.scopes.filter((scope) => cursors[scope] === undefined);
  return { state: "ready", pendingScopes, memberId, teams, teamNames, folders, docs, grants };
}

export type DocsExplorer =
  | {
      state: "syncing";
      /** The replica has not answered yet, so nothing is known about what it holds. */
      unread?: true;
    }
  | {
      state: "ready";
      /** Every scope this view shows has a cursor: only then is an empty tree really empty. */
      complete: boolean;
      memberId: string;
      sections: ExplorerSection[];
      /** The teams the explorer shows: one on a team's Docs, every joined team otherwise. */
      teams: TeamInfo[];
      /** Every team the member has joined, whatever the explorer is narrowed to (a doc's Scope menu). */
      memberTeams: TeamInfo[];
      /** Every live doc the replica holds (the Table tab and the spec picker read it). */
      docs: DocRow[];
      folders: DocFolderRow[];
      grants: DocGrantRow[];
      teamNames: Record<string, string>;
    };

const SYNCING: DocsExplorer = { state: "syncing" };
const UNREAD: DocsExplorer = { state: "syncing", unread: true };

/**
 * The four explorer trees. `teamId` narrows the team sections to one team (a team's Docs); without
 * it every joined team gets its own (Workspace Docs). `sort` orders the docs of each folder.
 */
export function useDocsExplorer(options: { teamId?: string; sort?: DocsSort } = {}): DocsExplorer {
  const snapshot = useReplicaSnapshot("docs", readDocsSnapshot, DOCS_TABLES);
  const { teamId, sort } = options;
  return useMemo<DocsExplorer>(() => {
    if (snapshot === undefined) return UNREAD;
    if (snapshot.state !== "ready") return SYNCING;
    const teams =
      teamId === undefined ? snapshot.teams : snapshot.teams.filter((team) => team.id === teamId);
    return {
      state: "ready",
      // A team's Docs does not wait for another team.
      complete: snapshot.pendingScopes.every(
        (scope) => teamId !== undefined && scope.startsWith("team:") && scope !== `team:${teamId}`,
      ),
      memberId: snapshot.memberId,
      sections: buildExplorerSections({
        folders: snapshot.folders,
        docs: snapshot.docs,
        grants: snapshot.grants,
        teams,
        memberId: snapshot.memberId,
        teamNames: snapshot.teamNames,
        ...(sort === undefined ? {} : { sort }),
      }),
      teams,
      memberTeams: snapshot.teams,
      docs: snapshot.docs.filter((entry) => entry.archivedAt === undefined),
      folders: snapshot.folders.filter((entry) => entry.archivedAt === undefined),
      grants: snapshot.grants,
      teamNames: snapshot.teamNames,
    };
  }, [snapshot, teamId, sort]);
}

/**
 * The display names of the owners the Docs home shows under the team, by member id. Reads only
 * those rows, and nothing when there are none. `undefined` until the first read; after it, the
 * names it has stay while a new set of owners is read.
 */
export function useDocOwnerNames(explorer: DocsExplorer): Record<string, string> | undefined {
  const owners =
    explorer.state === "ready"
      ? [...new Set(docsHome(explorer).fromTeam.map((doc) => doc.ownerMemberId))].sort()
      : [];
  const found = useReplicaSnapshot(
    owners.length === 0 ? null : `docowners|${owners.join(",")}`,
    async (store) => {
      const { rows } = await store.getRows(owners.map((id) => ({ table: "members", id })));
      return Object.fromEntries(
        rows.flatMap((row) => (row === null ? [] : [[row.id, str(row.data.displayName)]])),
      );
    },
    ["members"],
  );
  const [answered, setAnswered] = useState<Record<string, string>>();
  const names = owners.length === 0 ? undefined : (found ?? answered);
  if (names !== answered) setAnswered(names);
  return names;
}

export type DocHit = {
  id: string;
  number: number;
  key: string;
  title: string;
  scopeKey: string;
  folderId?: string;
  /** `Engineering / Specs`; a shared doc says `Shared with me`, never its source team. */
  path: string;
  /** Listed from a grant: the member reads it through one of their teams. */
  shared: boolean;
  matchedByKey: boolean;
};

const SEARCH_LIMIT = 50;

/** The rule `doc_search` matches a title by: every query word starts some word of the title. */
function hasWordPrefixes(title: string, words: string[]): boolean {
  const own = titleWords(title);
  return words.length > 0 && words.every((word) => own.some((w) => w.startsWith(word)));
}

/** The team names and folders a doc's path is made of. */
export async function readDocPlaces(store: ILocalStore) {
  const [teamRows, folderRows] = await Promise.all([
    store.listRows("teams", { scopeKey: "ws" }),
    store.listRows("docFolders"),
  ]);
  return {
    teams: teamRows.map((row) => ({ id: row.id, name: str(row.data.name) })),
    folders: folderRows.map(folderRowOf).filter((folder) => folder.archivedAt === undefined),
  };
}

/**
 * The doc with the typed key first, then the title matches, then the docs shared with the member's
 * teams whose title matches the same way; each doc once. A doc the member holds itself is never listed as
 * shared.
 */
async function searchDocHits(store: ILocalStore, query: string): Promise<DocHit[]> {
  const words = titleWords(query);
  const number = docKeyNumber(query);
  // The whole `docs` table is read only to look a key up: a title is answered by the index.
  const [docRows, grantRows, byTitle] = await Promise.all([
    number === undefined ? [] : store.listRows("docs"),
    store.listRows("docGrants"),
    store.searchDocs(query),
  ]);
  const matched = grantRows
    .map(grantRowOf)
    .filter(
      (grant) =>
        grant.archivedAt === undefined &&
        (grant.docNumber === number || hasWordPrefixes(grant.docTitle, words)),
    );
  // Only the matched grants are checked against the replica. A held doc, archived or not, is
  // never listed as shared.
  const held =
    matched.length === 0
      ? []
      : (await store.getRows(matched.map((grant) => ({ table: "docs", id: grant.docId })))).rows;
  const ownIds = new Set(held.flatMap((row) => (row === null ? [] : [row.id])));
  const shared = matched.filter((grant) => !ownIds.has(grant.docId));

  const byKey = docRows
    .map(docRowOf)
    .filter((doc) => doc.archivedAt === undefined && doc.number === number);
  const titled = byTitle.map(docRowOf);
  const needsPlaces = [...byKey, ...titled].some(
    (doc) => doc.folderId !== undefined || doc.scopeKey.startsWith("team:"),
  );
  const places = needsPlaces ? await readDocPlaces(store) : { teams: [], folders: [] };

  const hits = new Map<string, DocHit>();
  const addOwn = (doc: DocRow, matchedByKey: boolean) => {
    if (hits.has(doc.id)) return;
    hits.set(doc.id, {
      id: doc.id,
      number: doc.number,
      key: docKey(doc.number),
      title: doc.title,
      scopeKey: doc.scopeKey,
      ...(doc.folderId === undefined ? {} : { folderId: doc.folderId }),
      path: docPathLabel(doc, places.teams, places.folders),
      shared: false,
      matchedByKey,
    });
  };
  const addShared = (grant: DocGrantRow, matchedByKey: boolean) => {
    if (hits.has(grant.docId)) return;
    hits.set(grant.docId, {
      id: grant.docId,
      number: grant.docNumber,
      key: docKey(grant.docNumber),
      title: grant.docTitle,
      scopeKey: `team:${grant.sourceTeamId}`,
      path: "Shared with me",
      shared: true,
      matchedByKey,
    });
  };
  for (const doc of byKey) addOwn(doc, true);
  for (const grant of shared) if (grant.docNumber === number) addShared(grant, true);
  for (const doc of titled) addOwn(doc, false);
  // A grant matched by its key is already listed, so the rest matched by their title.
  for (const grant of shared) addShared(grant, false);
  return [...hits.values()].slice(0, SEARCH_LIMIT);
}

const SEARCH_TABLES = ["docs", "docGrants", "docFolders", "teams"] as const;

export type DocSearch = {
  /** `undefined` until the replica has answered a first query. */
  hits: DocHit[] | undefined;
  /** The typed query is still being read: `hits` answer an earlier one, or none. */
  loading: boolean;
};

const NO_HITS: DocHit[] = [];

/** Docs whose key or title matches the typed text. Empty text finds nothing. */
export function useDocSearch(text: string): DocSearch {
  const query = text.trim();
  const found = useReplicaSnapshot(
    `docsearch|${query}`,
    async (store) => (query === "" ? NO_HITS : searchDocHits(store, query)),
    SEARCH_TABLES,
  );
  // The last answered rows stay while the next query is read, so a list does not blink.
  const [answered, setAnswered] = useState<DocHit[]>();
  const hits = query === "" ? undefined : (found ?? answered);
  if (hits !== answered) setAnswered(hits);
  if (query === "") return { hits: NO_HITS, loading: false };
  return { hits, loading: found === undefined };
}
