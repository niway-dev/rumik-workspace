import { useCallback, useEffect, useRef } from "react";
import {
  defaultNewDocSection,
  docKey,
  type DocRow,
  type ExplorerSection,
} from "@rumik/domain/docs";
import type { LocalRow } from "@rumik/domain/repositories";
import type { DocsExplorer } from "./docs";
import { issueKeyOf } from "./issue-key";

export type ReplicaDocView = DocRow & { key: string; access: "write" | "view" };

export function replicaDocView(row: DocRow, canEdit: boolean): ReplicaDocView {
  return { ...row, key: docKey(row.number), access: canEdit ? "write" : "view" };
}

export type LinkedIssueSource = {
  id: string;
  number: unknown;
  title: string;
  teamId: string;
};

export type LinkedIssueView = {
  id: string;
  key: string;
  title: string;
  teamId: string;
  teamKey: string;
};

export function buildLinkedIssues(
  issues: readonly LinkedIssueSource[] | undefined,
  workspace: LocalRow | undefined,
  teams: readonly LocalRow[] | undefined,
): LinkedIssueView[] {
  return (issues ?? []).map(({ id, number, title, teamId }) => ({
    id,
    key: issueKeyOf({ data: { number } }, workspace) ?? "DRAFT",
    title,
    teamId,
    teamKey: String((teams ?? []).find((team) => team.id === teamId)?.data.key ?? ""),
  }));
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
  const creating = useRef(false);
  const waiting = useRef(false);
  const latest = useRef({ createDoc, onCreated, onBeforeCreate, onError, markFocus });
  latest.current = { createDoc, onCreated, onBeforeCreate, onError, markFocus };

  const inTeam = teamKey !== undefined || teamId !== undefined;
  const teamReady = teamKey === undefined || teamId !== undefined;
  const section =
    explorer.state === "ready" && teamReady
      ? defaultNewDocSection(explorer.sections, { inTeam })
      : undefined;
  const scopeKey = section?.scopeKey;

  const createAt = useCallback((target: NewDocTarget) => {
    if (creating.current) return;
    creating.current = true;
    latest.current.onBeforeCreate?.();
    void (async () => {
      try {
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
