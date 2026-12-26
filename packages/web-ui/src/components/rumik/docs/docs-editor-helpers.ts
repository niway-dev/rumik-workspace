import type {
  DocumentLinkDocRow,
  DocumentLinkFolderRow,
  DocumentLinkGrantRow,
  DocumentLinkInput,
} from "./editor-document-links";
import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

export type DocScopeLabelExplorer =
  | { state: "syncing" }
  | {
      state: "ready";
      teams?: readonly { id: string; name: string }[];
      teamNames?: Readonly<Record<string, string>>;
    };

export function docScopeLabel(
  scopeKey: string,
  explorer: DocScopeLabelExplorer,
  copy: Localized<typeof DOCS_COPY> = DOCS_COPY,
): string {
  if (scopeKey === "ws") return copy.explorer.workspace;
  if (scopeKey.startsWith("user:")) return copy.explorer.privateLabel;
  if (explorer.state !== "ready") return copy.share.team;
  const teamId = scopeKey.slice("team:".length);
  return (
    explorer.teams?.find((team) => `team:${team.id}` === scopeKey)?.name ??
    explorer.teamNames?.[teamId] ??
    copy.share.team
  );
}

export type DocLinkExplorerInput =
  | { state: "syncing" }
  | {
      state: "ready";
      docs: readonly DocumentLinkDocRow[];
      folders: readonly DocumentLinkFolderRow[];
      grants: readonly DocumentLinkGrantRow[];
      teams?: readonly { id: string; name: string }[];
      teamNames: Readonly<Record<string, string>>;
    };

export function buildDocumentLinkInput(
  doc: { id: string; scopeKey: string; folderId?: string },
  explorer: DocLinkExplorerInput,
  copy: Localized<typeof DOCS_COPY> = DOCS_COPY,
): DocumentLinkInput {
  return {
    source: {
      docId: doc.id,
      scopeKey: doc.scopeKey,
      ...(doc.folderId === undefined ? {} : { folderId: doc.folderId }),
    },
    docs: explorer.state === "ready" ? explorer.docs : [],
    folders: explorer.state === "ready" ? explorer.folders : [],
    grants: explorer.state === "ready" ? explorer.grants : [],
    // The replica holds a grant only in the feed of a team the viewer belongs to.
    teamIds: explorer.state === "ready" ? explorer.grants.map((grant) => grant.granteeTeamId) : [],
    teamNames: explorer.state === "ready" ? explorer.teamNames : {},
    scopeLabel: (scopeKey) => docScopeLabel(scopeKey, explorer, copy),
  };
}
