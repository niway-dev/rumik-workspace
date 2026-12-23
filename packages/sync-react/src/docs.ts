// The data of the Docs explorer: the docs, folders and grants of every warm scope, read once from
// the replica and shaped into the four trees by the shared domain code, plus the doc search by
// key (read from the rows) and by title (`doc_search`, FTS5 on the replica).
import { useMemo, useState } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { buildExplorerSections, docKey } from "@rumik/domain/docs";
import type { DocFolderRow, DocGrantRow, DocRow, ExplorerSection } from "@rumik/domain/docs";
import { useReplicaSnapshot } from "./hooks";

type TeamInfo = { id: string; key: string; name: string };

export type DocsSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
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
    rev: row.rev,
  };
}

function folderRowOf(row: LocalRow): DocFolderRow {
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
  return { state: "ready", memberId, teams, teamNames, folders, docs, grants };
}

export type DocsExplorer =
  | { state: "syncing" }
  | {
      state: "ready";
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

/**
 * The four explorer trees. `teamId` narrows the team sections to one team (a team's Docs); without
 * it every joined team gets its own (Workspace Docs).
 */
export function useDocsExplorer(options: { teamId?: string } = {}): DocsExplorer {
  const snapshot = useReplicaSnapshot("docs", readDocsSnapshot, DOCS_TABLES);
  const { teamId } = options;
  return useMemo<DocsExplorer>(() => {
    if (snapshot === undefined || snapshot.state !== "ready") return SYNCING;
    const teams =
      teamId === undefined ? snapshot.teams : snapshot.teams.filter((team) => team.id === teamId);
    return {
      state: "ready",
      memberId: snapshot.memberId,
      sections: buildExplorerSections({
        folders: snapshot.folders,
        docs: snapshot.docs,
        grants: snapshot.grants,
        teams,
        memberId: snapshot.memberId,
        teamNames: snapshot.teamNames,
      }),
      teams,
      memberTeams: snapshot.teams,
      docs: snapshot.docs.filter((entry) => entry.archivedAt === undefined),
      folders: snapshot.folders.filter((entry) => entry.archivedAt === undefined),
      grants: snapshot.grants,
      teamNames: snapshot.teamNames,
    };
  }, [snapshot, teamId]);
}

export type DocHit = { id: string; number: number; key: string; title: string; scopeKey: string };

const SEARCH_LIMIT = 50;

/** `DOC-3`, `doc 3`, `doc3`, `#3` or `3`: the ways a member writes a doc key. */
const DOC_KEY_QUERY = /^(?:doc[\s-]*|#)?(\d+)$/i;

const toHit = (doc: { id: string; number: number; title: string; scopeKey: string }): DocHit => ({
  id: doc.id,
  number: doc.number,
  key: docKey(doc.number),
  title: doc.title,
  scopeKey: doc.scopeKey,
});

/**
 * The live doc that carries this number: an own-scope doc, or one a `docGrants` row shares with
 * one of the member's teams (the doc itself lives in the source team's scope).
 */
async function hitsByNumber(store: ILocalStore, number: number): Promise<DocHit[]> {
  const [docs, grants] = await Promise.all([store.listRows("docs"), store.listRows("docGrants")]);
  return [
    ...docs
      .map(docRowOf)
      .filter((doc) => doc.number === number && doc.archivedAt === undefined)
      .map(toHit),
    ...grants
      .map(grantRowOf)
      .filter((grant) => grant.docNumber === number && grant.archivedAt === undefined)
      .map((grant) =>
        toHit({
          id: grant.docId,
          number: grant.docNumber,
          title: grant.docTitle,
          scopeKey: `team:${grant.sourceTeamId}`,
        }),
      ),
  ];
}

/** The doc with the typed key first, then the title matches; each doc once. */
async function searchDocHits(store: ILocalStore, query: string): Promise<DocHit[]> {
  if (query === "") return [];
  const number = DOC_KEY_QUERY.exec(query)?.[1];
  const [byKey, byTitle] = await Promise.all([
    number === undefined ? [] : hitsByNumber(store, Number(number)),
    store.searchDocs(query),
  ]);
  const hits = new Map<string, DocHit>();
  for (const hit of [...byKey, ...byTitle.map(docRowOf).map(toHit)]) {
    if (!hits.has(hit.id)) hits.set(hit.id, hit);
  }
  return [...hits.values()].slice(0, SEARCH_LIMIT);
}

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
  const found = useReplicaSnapshot(`docsearch|${query}`, (store) => searchDocHits(store, query), [
    "docs",
    "docGrants",
  ]);
  // The last answered rows stay while the next query is read, so a list does not blink.
  const [answered, setAnswered] = useState<DocHit[]>();
  const hits = query === "" ? undefined : (found ?? answered);
  if (hits !== answered) setAnswered(hits);
  if (query === "") return { hits: NO_HITS, loading: false };
  return { hits, loading: found === undefined };
}
