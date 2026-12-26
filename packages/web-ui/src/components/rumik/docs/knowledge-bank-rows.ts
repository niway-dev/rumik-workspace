import { docKey, type DocGrantRow, type DocRow, type ExplorerSection } from "@rumik/domain/docs";
import { mergeDocTags } from "./doc-tags";
import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";
import { docScopeLabel } from "./docs-editor-helpers";
import type { KnowledgeBankRow } from "./knowledge-bank-table";
import {
  docsInScopes,
  tagFilterDocIds,
  tagFilterLabel,
  type ReplicaMemberRow,
  type TagFilter,
} from "./use-docs-editor-menus";

export type KnowledgeBankExplorerReady = {
  state: "ready";
  sections: readonly Pick<ExplorerSection, "scopeKey">[];
  teams: readonly { id: string; name: string }[];
  teamNames: Readonly<Record<string, string>>;
  docs: readonly DocRow[];
  grants: readonly DocGrantRow[];
};

export type KnowledgeBankExplorerInput = { state: "syncing" } | KnowledgeBankExplorerReady;

export type BuildKnowledgeBankRowsInput = {
  explorer: KnowledgeBankExplorerInput;
  members: readonly ReplicaMemberRow[] | undefined;
  hits: readonly { id: string }[] | undefined;
  query: string;
  status: string;
  tagFilter: TagFilter | null;
  copy?: Localized<typeof DOCS_COPY>;
};

export function buildKnowledgeBankRows({
  explorer,
  members,
  hits,
  query,
  status,
  tagFilter,
  copy = DOCS_COPY,
}: BuildKnowledgeBankRowsInput): KnowledgeBankRow[] {
  if (explorer.state !== "ready") return [];
  const scopes = new Set(explorer.sections.map((section) => section.scopeKey));
  const names = new Map((members ?? []).map((row) => [row.id, String(row.data.displayName ?? "")]));
  const matching =
    query.trim() === "" || hits === undefined ? null : new Set(hits.map((hit) => hit.id));
  const tagged =
    tagFilter === null
      ? null
      : tagFilterDocIds(docsInScopes(explorer.docs, explorer.sections), tagFilter);
  const own = explorer.docs
    .filter((entry) => scopes.has(entry.scopeKey))
    .filter((entry) => tagged === null || tagged.has(entry.id))
    .filter((entry) => matching === null || matching.has(entry.id))
    .map(
      (entry): KnowledgeBankRow => ({
        id: entry.id,
        key: docKey(entry.number),
        title: entry.title,
        status: entry.status,
        scopeLabel: docScopeLabel(entry.scopeKey, explorer, copy),
        ownerName: names.get(entry.ownerMemberId) ?? "",
        tags: mergeDocTags(entry.tags, entry.inlineTags ?? []).map((item) =>
          !item.manual && item.inline ? `#${item.tag}` : item.tag,
        ),
        ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
      }),
    );
  const needle = query.trim().toLowerCase();
  // The grants to the teams shown here, once per doc: a doc granted to two of the member's teams
  // (or also owned by one of them) is one row, and `key={row.id}` must stay unique.
  const seen = new Set(own.map((row) => row.id));
  const shownTeams = new Set(explorer.teams.map((team) => team.id));
  // A shared row carries no synced tags, except when the writer clicked `#tag` inside that doc.
  const shared = (
    tagFilter === null
      ? explorer.grants
      : explorer.grants.filter((grant) => grant.docId === tagFilter.docId)
  )
    .filter((grant) => grant.archivedAt === undefined && shownTeams.has(grant.granteeTeamId))
    // The title, or what the search found: that is how a shared doc is found by its key.
    .filter(
      (grant) =>
        needle === "" ||
        grant.docTitle.toLowerCase().includes(needle) ||
        (matching?.has(grant.docId) ?? false),
    )
    .filter((grant) => !seen.has(grant.docId) && seen.add(grant.docId))
    .map(
      (grant): KnowledgeBankRow => ({
        id: grant.docId,
        key: docKey(grant.docNumber),
        title: grant.docTitle,
        status: grant.docStatus,
        scopeLabel: docScopeLabel(`team:${grant.granteeTeamId}`, explorer, copy),
        ownerName: "",
        tags:
          tagFilter !== null && grant.docId === tagFilter.docId ? [tagFilterLabel(tagFilter)] : [],
        sharedFrom: explorer.teamNames[grant.sourceTeamId] ?? copy.share.team,
      }),
    );
  return [...own, ...shared]
    .filter((row) => status === "" || row.status === status)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
