import { useCallback, useEffect, useRef } from "react";
import {
  defaultNewDocSection,
  docKey,
  type DocRow,
  type ExplorerSection,
} from "@rumik/domain/docs";
import type { LocalRow } from "@rumik/domain/repositories";
import type { StatusCategory } from "@rumik/domain/views";
import type { DocsExplorer } from "./docs";
import { isAgentProposal, type DocProposalView } from "./doc-proposals";
import { issueKeyOf } from "./issue-key";
import type { UnpublishedDocEntry, UnpublishedDocState } from "./unpublished-summary";

export type ReplicaDocView = DocRow & { key: string; access: "write" | "view" };

export function replicaDocView(row: DocRow, canEdit: boolean): ReplicaDocView {
  return { ...row, key: docKey(row.number), access: canEdit ? "write" : "view" };
}

export type LinkedIssueSource = {
  id: string;
  number: unknown;
  title: string;
  teamId: string;
  statusName: string;
  statusCategory: StatusCategory;
  isSpec: boolean;
};

export type LinkedIssueView = {
  id: string;
  key: string;
  title: string;
  teamId: string;
  teamKey: string;
  statusName: string;
  statusCategory: StatusCategory;
  isSpec: boolean;
};

export function buildLinkedIssues(
  issues: readonly LinkedIssueSource[] | undefined,
  workspace: LocalRow | undefined,
  teams: readonly LocalRow[] | undefined,
): LinkedIssueView[] {
  return (issues ?? []).map(
    ({ id, number, title, teamId, statusName, statusCategory, isSpec }) => ({
      id,
      key: issueKeyOf({ data: { number } }, workspace) ?? "DRAFT",
      title,
      teamId,
      teamKey: String((teams ?? []).find((team) => team.id === teamId)?.data.key ?? ""),
      statusName,
      statusCategory,
      isSpec,
    }),
  );
}

export function buildTeamsByMember(
  teams: readonly LocalRow[] | undefined,
  teamMembers: readonly LocalRow[] | undefined,
): Map<string, string[]> {
  const teamNameById = new Map<string, string>();
  for (const row of teams ?? []) {
    const name = row.data.name;
    if (typeof name === "string" && name !== "") teamNameById.set(row.id, name);
  }
  const map = new Map<string, string[]>();
  for (const row of teamMembers ?? []) {
    const memberId = row.data.memberId;
    const teamId = row.data.teamId;
    if (typeof memberId !== "string" || typeof teamId !== "string") continue;
    const teamName = teamNameById.get(teamId);
    if (teamName === undefined) continue;
    const list = map.get(memberId);
    if (list === undefined) map.set(memberId, [teamName]);
    else if (!list.includes(teamName)) list.push(teamName);
  }
  return map;
}

export type NewDocTarget = { scopeKey: string; folderId?: string };

export type UseNewDocFlowOptions = {
  explorer: DocsExplorer;
  teamId?: string;
  teamKey?: string;
  createDoc(target: NewDocTarget): Promise<string>;
  onCreated(docId: string): void | Promise<void>;
  onBeforeCreate?: () => void;
  onError(error: unknown): void;
  markFocus(docId: string): void;
};

export type NewDocFlow = {
  section: ExplorerSection | undefined;
  createAt(target: NewDocTarget): void;
  createHere(): void;
};

// On a team's docs the explorer lists every team until the open one resolves; a section is only
// picked once it is filtered to that team, so a doc never lands in another team by accident.
export function resolveNewDocSection(
  explorer: DocsExplorer,
  options: { teamId?: string; teamKey?: string } = {},
): ExplorerSection | undefined {
  const { teamId, teamKey } = options;
  if (explorer.state !== "ready") return undefined;
  if (teamKey !== undefined && teamId === undefined) return undefined;
  return defaultNewDocSection(explorer.sections, {
    inTeam: teamKey !== undefined || teamId !== undefined,
  });
}

export function useNewDocFlow({
  explorer,
  teamId,
  teamKey,
  createDoc,
  onCreated,
  onBeforeCreate,
  onError,
  markFocus,
}: UseNewDocFlowOptions): NewDocFlow {
  // A second press (or click) while the first create is in flight is ignored: one press, one doc.
  const creating = useRef(false);
  // `C` and "Create new doc" can arrive before the explorer has loaded: the request waits for it.
  const waiting = useRef(false);
  const latest = useRef({ createDoc, onCreated, onBeforeCreate, onError, markFocus });
  latest.current = { createDoc, onCreated, onBeforeCreate, onError, markFocus };

  const section = resolveNewDocSection(explorer, {
    ...(teamId === undefined ? {} : { teamId }),
    ...(teamKey === undefined ? {} : { teamKey }),
  });
  const scopeKey = section?.scopeKey;

  const createAt = useCallback((target: NewDocTarget) => {
    if (creating.current) return;
    creating.current = true;
    void (async () => {
      try {
        latest.current.onBeforeCreate?.();
        const docId = await latest.current.createDoc(target);
        latest.current.markFocus(docId);
        await latest.current.onCreated(docId);
      } catch (error) {
        latest.current.onError(error);
      } finally {
        creating.current = false;
      }
    })();
  }, []);

  const createHere = useCallback(() => {
    if (scopeKey === undefined) {
      waiting.current = true;
      return;
    }
    createAt({ scopeKey });
  }, [scopeKey, createAt]);

  useEffect(() => {
    if (!waiting.current || scopeKey === undefined) return;
    waiting.current = false;
    createAt({ scopeKey });
  }, [scopeKey, createAt]);

  return { section, createAt, createHere };
}

export type NoAccessChangesetDraft = {
  key: string;
  title: string;
  proposal: DocProposalView;
};

export function selectDocScreenDrafts(
  docId: string | null,
  docProposals: readonly DocProposalView[],
  allProposals: readonly DocProposalView[],
  unpublished: readonly UnpublishedDocEntry[],
): {
  agentProposal: DocProposalView | null;
  ownDraft: DocProposalView | null;
  ownDraftState: UnpublishedDocState;
  noAccessDrafts: NoAccessChangesetDraft[];
} {
  const agentProposal = docProposals.find(isAgentProposal) ?? null;
  const ownDraft = docProposals.find((entry) => !isAgentProposal(entry)) ?? null;
  const ownDraftState =
    ownDraft === null
      ? "ready"
      : (unpublished.find(
          (entry) => entry.docId === ownDraft.docId && entry.changesetId === ownDraft.changesetId,
        )?.state ?? "ready");

  const byKey = new Map(
    allProposals.map((proposal) => [`${proposal.changesetId}:${proposal.docId}`, proposal]),
  );
  const noAccessDrafts: NoAccessChangesetDraft[] = [];
  for (const entry of unpublished) {
    if (entry.state !== "noAccess" || entry.changesetId === null || entry.origin === "offline") {
      continue;
    }
    if (docId !== null && entry.docId === docId && ownDraft?.changesetId === entry.changesetId) {
      continue;
    }
    const key = `${entry.changesetId}:${entry.docId}`;
    const proposal = byKey.get(key);
    if (proposal === undefined) continue;
    noAccessDrafts.push({ key, title: entry.title, proposal });
  }
  return { agentProposal, ownDraft, ownDraftState, noAccessDrafts };
}
