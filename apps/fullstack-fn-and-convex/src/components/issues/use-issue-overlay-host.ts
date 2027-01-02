import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { compareSortKeys } from "@rumik/domain/sync";
import type { CalendarSprint } from "@rumik/domain/views";
import {
  DraftActionError,
  ISSUE_WRITE_REASON_COPY,
  copyIssueBranch,
  createIssueWrites,
  currentSprint,
  firstTrashFailure,
  leasesByIssue,
  mergeOps,
  openTokenOf,
  useAutoStartOnBranchCopy,
  useReplicaRows,
  useReplicaScopes,
  useScopeReady,
  useSyncEngine,
  useTeamSprints,
  useWarmScope,
  type IssueLeaseView,
  type IssueWriteResult,
  type IssueWrites,
  type ProjectRow,
} from "@rumik/sync-react";
import {
  UNSYNCED_LABEL,
  toastRemoved,
  useSheetPresence,
  toastUndoFailed,
  type IssueMoveTarget,
  type NewIssueDialogProps,
  type NewIssueParent,
  type NewIssueValues,
  type PeekSprintRow,
  type SubIssue,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { useOpenDraft, type OpenDraft } from "@/hooks/use-draft";
import { useImageUpload } from "@/hooks/use-issue-images";
import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";
import type { IssueDocTarget } from "@/lib/docs/docs-nav";
import {
  issueActionsDisabledReason,
  issueDeleteDisabledReason,
  moveTargetsOf,
} from "@/lib/issue-actions";
import {
  draftSummary,
  type DraftOp,
  type IssueLike,
  type LabelRow,
  type MemberRow,
  type StatusRow,
} from "@/lib/issue-board";
import {
  isLive,
  toIssueLike,
  toLabelRow,
  toMemberRow,
  toProjectRow,
  toStatusRow,
} from "@/lib/replica-issues";
import { useWebCreatableProjectAndLabel } from "./use-creatable-project-label";

export type IssueTeamInfo = {
  teamId: string;
  name: string;
  key: string;
  defaultStatusId: string | null;
  /** The caller's role in the team (`listTeams`); a lead may force-release a lease. */
  myRole?: "lead" | "member" | null;
};

export type TeamData = {
  /** The scope has not finished its first bootstrap: show skeletons, never an empty board. */
  loading: boolean;
  error?: unknown;
  statuses: StatusRow[];
  issues: IssueLike[];
  labels: LabelRow[];
  members: MemberRow[];
  projects: ProjectRow[];
  /**
   * The team's sprints for the peek's Sprint property: open ones first, closed ones after. `null`
   * when they are not readable (an admin outside the team has no replica), which hides the row.
   */
  sprints: PeekSprintRow[] | null;
  /** The sprint running today, which a new issue starts in; `null` when there is none or it is unreadable. */
  currentSprint: { id: string; label: string } | null;
  /** The team's non-archived sprints for the month calendar's bands. */
  calendarSprints: readonly CalendarSprint[];
  /** The workspace's `branchNameTemplate`; `null` or absent means the default. */
  branchTemplate: string | null;
  /** `undefined` while loading, `null` when `peek` names no readable issue. */
  peeked: IssueLike | null | undefined;
  /** The other teams the member is in (warm), where an issue can move to. */
  moveTargets: IssueMoveTarget[];
  /** Live leases by issue id, from the replica's `issueLease` rows (empty on the live path). */
  leases: Map<string, IssueLeaseView>;
  /** The caller's member id; `""` until `getWorkspace` answers. */
  memberId: string;
};

export type WebIssueOverlayHostOptions = {
  workspaceId?: string;
  team?: IssueTeamInfo;
  isAdmin?: boolean;
  peek?: string;
  onClosePeek?: () => void;
  onReplacePeekToken?: (token: string) => void;
  onOpenTrash?: () => void;
  initialDraftMode?: boolean;
  copyCurrentUrl?: boolean;
  issuePageUrl?: (teamKey: string, token: string) => string;
  /** The workspace slug, for the docs links inside the peek. */
  slug?: string;
  /** Opens a document from the peek: the app's docs route, or a new tab. */
  onOpenDoc?: (target: IssueDocTarget, options: { newTab: boolean }) => void;
};

const EMPTY_OPS: DraftOp[] = [];
const NO_LEASES = new Map<string, IssueLeaseView>();

/** The sprint a new issue starts in, as the dialog's Sprint chip takes it. */
function currentSprintChip(
  sprints: Parameters<typeof currentSprint>[0],
): { id: string; label: string } | null {
  const current = currentSprint(sprints);
  return current === undefined ? null : { id: current.id, label: current.label };
}

/** The ops of a private draft that edit an existing issue. */
function updateOpsOf<T extends { opType: string }>(ops: T[]): T[] {
  return ops.filter((op) => op.opType === "update");
}

function teamFromRow(
  teamId: string,
  row: { data: Record<string, unknown> } | undefined,
): IssueTeamInfo {
  return {
    teamId,
    name: typeof row?.data.name === "string" ? row.data.name : teamId,
    key: typeof row?.data.key === "string" ? row.data.key : "",
    defaultStatusId:
      typeof row?.data.defaultStatusId === "string" ? row.data.defaultStatusId : null,
  };
}

export function useIssueOverlayHost(teamId: string, options: WebIssueOverlayHostOptions = {}) {
  const { engine, store } = useSyncEngine();
  const scope = scopeKey.team(teamId);
  const warm = useWarmScope(scope);
  const ready = useScopeReady(scope);
  const wsReady = useScopeReady("ws");
  const workspaceRows = useReplicaRows("workspaces", { scopeKey: "ws" });
  const statusRows = useReplicaRows("statuses", { scopeKey: scope });
  const issueRows = useReplicaRows("issues", { scopeKey: scope });
  const wsLabels = useReplicaRows("labels", { scopeKey: "ws" });
  const teamLabels = useReplicaRows("labels", { scopeKey: scope });
  const wsProjects = useReplicaRows("projects", { scopeKey: "ws" });
  const teamProjects = useReplicaRows("projects", { scopeKey: scope });
  const memberRows = useReplicaRows("members", { scopeKey: "ws" });
  const teamRows = useReplicaRows("teams");
  const scopes = useReplicaScopes();
  const leaseRows = useReplicaRows("issueLeases", { scopeKey: scope });
  const teamSprints = useTeamSprints(teamId);
  const workspaceId = options.workspaceId ?? workspaceRows?.[0]?.id ?? "";
  const team = useMemo(
    () =>
      options.team ??
      teamFromRow(
        teamId,
        (teamRows ?? []).find((row) => row.id === teamId),
      ),
    [options.team, teamId, teamRows],
  );
  const me = useQuery(
    convexQuery(api.workspaces.getWorkspace, workspaceId === "" ? "skip" : { workspaceId }),
  );
  const moveIssue = useMutation(api.issues.moveIssue);
  const takeIssue = useMutation(api.issues.takeIssue);
  const online = useCanReachServer();
  const isOnline = useCallback(() => online, [online]);
  const draft = useOpenDraft(workspaceId);

  const loading =
    ready !== true ||
    wsReady !== true ||
    [
      workspaceRows,
      statusRows,
      issueRows,
      wsLabels,
      teamLabels,
      wsProjects,
      teamProjects,
      memberRows,
      leaseRows,
    ].some((rows) => rows === undefined);

  const data = useMemo<TeamData>(() => {
    const workspace = workspaceRows?.[0];
    const liveRows = (issueRows ?? []).filter(isLive);
    const issues = liveRows.map((row) => toIssueLike(row, workspace));
    const byToken = (token: string) =>
      issues.find((issue) => issue.key === token || issue.id === token) ?? null;
    const mergeById = <T extends { id: string }>(...lists: (T[] | undefined)[]): T[] => {
      const seen = new Map<string, T>();
      for (const list of lists) for (const item of list ?? []) seen.set(item.id, item);
      return [...seen.values()];
    };
    return {
      loading,
      statuses: (statusRows ?? [])
        .filter(isLive)
        .map(toStatusRow)
        .sort((a, b) => a.position - b.position),
      issues,
      labels: mergeById(
        (wsLabels ?? []).filter(isLive).map(toLabelRow),
        (teamLabels ?? []).filter(isLive).map(toLabelRow),
      ),
      members: (memberRows ?? []).map(toMemberRow),
      projects: mergeById(
        (wsProjects ?? []).filter(isLive).map(toProjectRow),
        (teamProjects ?? []).filter(isLive).map(toProjectRow),
      ),
      sprints: teamSprints.sprints.map(({ id, label, open }) => ({ id, label, open })),
      currentSprint: currentSprintChip(teamSprints.sprints),
      calendarSprints: teamSprints.calendarSprints,
      branchTemplate:
        typeof workspace?.data.branchNameTemplate === "string"
          ? workspace.data.branchNameTemplate
          : null,
      peeked: options.peek === undefined || loading ? undefined : byToken(options.peek),
      moveTargets: moveTargetsOf(teamRows, scopes?.warm, team.teamId),
      leases: leasesByIssue(leaseRows, Date.now()),
      memberId: me.data?.me.memberId ?? "",
    };
  }, [
    loading,
    options.peek,
    workspaceRows,
    statusRows,
    issueRows,
    wsLabels,
    teamLabels,
    wsProjects,
    teamProjects,
    memberRows,
    teamRows,
    scopes,
    team.teamId,
    leaseRows,
    teamSprints.sprints,
    teamSprints.calendarSprints,
    me.data,
  ]);

  const memberId = me.data?.me.memberId ?? "";
  const writes = createIssueWrites({
    engine,
    store,
    draft,
    server: { moveIssue: (args) => moveIssue(args), takeIssue: (args) => takeIssue(args) },
    workspaceId,
    teamId,
    scopeKey: scope,
    defaultStatusId: team.defaultStatusId,
    statusRows: statusRows ?? [],
    memberId,
    requireMemberId: true,
    isOnline,
    newId: newLogicalId,
  });

  const [draftMode, setDraftMode] = useState(options.initialDraftMode ?? false);
  const ops = draft?.changeset?.ops ?? EMPTY_OPS;
  const updateOps = useMemo(() => updateOpsOf(ops), [ops]);
  const actions = useHostActions({
    team,
    workspaceId,
    data,
    writes,
    draftMode,
    ops,
    updateOps,
    readOnly: false,
    isAdmin: options.isAdmin === true,
    options,
  });
  return {
    teamId,
    workspaceId,
    team,
    data,
    warm: warm === true,
    warmScope: warm,
    readOnly: false,
    isAdmin: options.isAdmin === true,
    writes,
    draft,
    draftMode,
    setDraftMode,
    ops,
    updateOps,
    ...actions,
  };
}

export type IssueOverlayHost = Omit<ReturnType<typeof useIssueOverlayHost>, "writes" | "draft"> & {
  writes: IssueWrites | null;
  draft: OpenDraft | null;
};

/** See docs/features/issues.md (the live, read-only host for an admin outside the team). */
export function useLiveIssueOverlayHost(
  teamId: string,
  options: WebIssueOverlayHostOptions,
): IssueOverlayHost {
  const { workspaceId: givenWorkspaceId, team: givenTeam } = options;
  const scope = scopeKey.team(teamId);
  const workspaceId = givenWorkspaceId ?? "";
  const team = givenTeam ?? teamFromRow(teamId, undefined);
  const statuses = useQuery(convexQuery(api.statuses.listStatuses, { workspaceId, teamId }));
  const issues = useQuery(convexQuery(api.issues.listTeamIssues, { workspaceId, teamId }));
  const labelRows = useQuery(convexQuery(api.labels.listLabels, { workspaceId }));
  const members = useQuery(convexQuery(api.members.listMembers, { workspaceId }));
  const projectRows = useQuery(convexQuery(api.projects.listProjects, { workspaceId }));
  const workspaceInfo = useQuery(
    convexQuery(api.workspaces.getWorkspace, workspaceId === "" ? "skip" : { workspaceId }),
  );
  const peeked = useQuery(
    convexQuery(
      api.issues.getIssueByKey,
      options.peek === undefined ? "skip" : { workspaceId, key: options.peek },
    ),
  );
  const loading = statuses.data === undefined || issues.data === undefined;
  const data = useMemo<TeamData>(
    () => ({
      loading,
      error: statuses.error ?? issues.error,
      statuses: [...(statuses.data ?? [])].sort((a, b) => a.position - b.position),
      issues: (issues.data ?? []) as IssueLike[],
      labels: (labelRows.data ?? []).filter(
        (row) => row.scopeKey === "ws" || row.scopeKey === scope,
      ),
      members: members.data ?? [],
      projects: (projectRows.data ?? []).filter(
        (row) => row.scopeKey === "ws" || row.scopeKey === scope,
      ),
      sprints: null,
      currentSprint: null,
      calendarSprints: [],
      branchTemplate: workspaceInfo.data?.branchNameTemplate ?? null,
      peeked:
        options.peek === undefined ? undefined : (peeked.data as IssueLike | null | undefined),
      moveTargets: [],
      leases: NO_LEASES,
      memberId: workspaceInfo.data?.me.memberId ?? "",
    }),
    [
      loading,
      statuses,
      issues,
      labelRows.data,
      members.data,
      projectRows.data,
      workspaceInfo.data,
      peeked.data,
      options.peek,
      scope,
    ],
  );
  const noopSetDraftMode = useState(false)[1];
  const actions = useHostActions({
    team,
    workspaceId,
    data,
    writes: null,
    draftMode: false,
    ops: EMPTY_OPS,
    updateOps: EMPTY_OPS,
    readOnly: true,
    isAdmin: options.isAdmin === true,
    options,
  });
  return {
    teamId,
    workspaceId,
    team,
    data,
    warm: false,
    warmScope: false,
    readOnly: true,
    isAdmin: options.isAdmin === true,
    writes: null,
    draft: null,
    draftMode: false,
    setDraftMode: noopSetDraftMode,
    ops: EMPTY_OPS,
    updateOps: EMPTY_OPS,
    ...actions,
  };
}

function useHostActions(input: {
  team: IssueTeamInfo;
  workspaceId: string;
  data: TeamData;
  writes: IssueWrites | null;
  draftMode: boolean;
  ops: DraftOp[];
  updateOps: DraftOp[];
  readOnly: boolean;
  isAdmin: boolean;
  options: WebIssueOverlayHostOptions;
}) {
  const { team, workspaceId, data, writes, draftMode, readOnly, isAdmin, options } = input;
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const online = useCanReachServer();
  const uploadImage = useImageUpload(workspaceId, team.teamId);
  const imageUploads = useMemo(
    () => ({ upload: uploadImage, offline: !online }),
    [uploadImage, online],
  );
  const creatable = useWebCreatableProjectAndLabel({
    workspaceId,
    teamId: team.teamId,
    labelCount: data.labels.length,
  });
  const [busy, setBusy] = useState(false);
  const releaseLeaseMutation = useMutation(api.issues.releaseLease);
  const peekIssueRef = useRef<IssueLike | null | undefined>(null);
  const peekTokenRef = useRef(options.peek);
  peekTokenRef.current = options.peek;
  const seenPeekRef = useRef<{ token: string; issueId: string } | null>(null);
  const onClosePeekRef = useRef(options.onClosePeek);
  onClosePeekRef.current = options.onClosePeek;
  const onReplacePeekTokenRef = useRef(options.onReplacePeekToken);
  onReplacePeekTokenRef.current = options.onReplacePeekToken;

  const runWriteOrThrow = async (
    runWrite: () => Promise<IssueWriteResult>,
    formatError: (error: unknown) => string = draftErrorMessage,
  ) => {
    const result = await runWrite();
    if (!result.ok) {
      const message =
        result.reason === "failed"
          ? formatError(result.error)
          : ISSUE_WRITE_REASON_COPY[result.reason];
      toast.error(message);
      throw result.reason === "failed" ? result.error : new Error(message);
    }
  };

  const submitNewIssue = async (values: NewIssueValues, asDraft: boolean) => {
    if (writes === null) {
      const message = "This team is read-only for you.";
      toast.error(message);
      throw new Error(message);
    }
    await runWriteOrThrow(() => (asDraft ? writes.createDraft(values) : writes.create(values)));
    toast.success(asDraft ? "Added to your private draft" : "Issue created");
  };

  const saveEdit = async (issue: IssueLike, patch: Record<string, unknown>) => {
    if (writes === null) {
      const message = "This team is read-only for you.";
      toast.error(message);
      throw new Error(message);
    }
    await runWriteOrThrow(() =>
      draftMode ? writes.updateDraft(issue, patch) : writes.update(issue, patch),
    );
  };

  const copyBranch = async (issue: IssueLike | null | undefined) => {
    if (issue == null || issue.key === null) return;
    const status = data.statuses.find((row) => row.id === issue.statusId);
    try {
      const result = await copyIssueBranch({
        key: issue.key,
        title: issue.title,
        labelNames: issue.labelIds.flatMap((id) => {
          const label = data.labels.find((row) => row.id === id);
          return label === undefined ? [] : [label.name];
        }),
        teamKey: team.key,
        template: data.branchTemplate,
        statusCategory: status?.category ?? "started",
        statuses: data.statuses,
        autoStart,
        canWrite: writes !== null && !readOnly && !draftMode,
        start: async (statusId) => {
          if (writes === null) return;
          const result = await writes.update(issue, { statusId });
          if (!result.ok) {
            throw result.reason === "failed"
              ? result.error
              : new Error(ISSUE_WRITE_REASON_COPY[result.reason]);
          }
        },
      });
      if (result.startError !== undefined) {
        toast.error(`Copied ${result.name}, but could not start the issue`);
      } else {
        toast.success(
          result.started ? `Copied ${result.name} and started` : `Copied ${result.name}`,
        );
      }
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const copyText = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  const copyIssueLink = (token: string) => {
    const url = new URL(options.issuePageUrl?.(team.key, token) ?? window.location.href);
    url.searchParams.set("peek", token);
    void copyText(url.toString(), "Link copied");
  };
  const copyPeekLink = (token: string) => {
    if (options.copyCurrentUrl === true) void copyText(window.location.href, "Link copied");
    else copyIssueLink(token);
  };
  const copyId = (issue: IssueLike | null | undefined) => {
    if (issue?.key != null) void copyText(issue.key, `Copied ${issue.key}`);
  };

  const actionsReasonOf = (unsynced: boolean) =>
    issueActionsDisabledReason({
      readOnly: readOnly || writes === null,
      draftMode,
      unsynced,
      online,
    });
  const deleteReasonOf = (unsynced: boolean) =>
    issueDeleteDisabledReason({
      readOnly: readOnly || writes === null,
      draftMode,
      unsynced,
    });
  const writeFailureCopy = (result: Exclude<IssueWriteResult, { ok: true }>) =>
    result.reason === "failed"
      ? errorMessage(result.error)
      : ISSUE_WRITE_REASON_COPY[result.reason];

  const closePeekOf = (issueId: string) => {
    const seen = seenPeekRef.current;
    if (seen !== null && seen.issueId === issueId && peekTokenRef.current === seen.token) {
      onClosePeekRef.current?.();
    }
  };

  const removeIssue = async (issue: IssueLike, action: "archive" | "delete") => {
    const unsynced = issue.unsynced === true;
    const reason = action === "archive" ? actionsReasonOf(unsynced) : deleteReasonOf(unsynced);
    if (writes === null || reason !== null) return;
    const { id } = issue;
    const title = issue.title || "Untitled";
    const result =
      action === "archive"
        ? await writes.archive(issue)
        : firstTrashFailure(await writes.deleteIssues([id]));
    if (!result.ok) {
      toast.error(writeFailureCopy(result));
      return;
    }
    closePeekOf(id);
    const undo = async () => {
      const restored = firstTrashFailure(await writes.restoreIssues([id]));
      if (restored.ok) return;
      toastUndoFailed({
        message: `Could not restore “${title}”: ${writeFailureCopy(restored)} Restore it from Trash.`,
        onOpenTrash: options.onOpenTrash,
      });
    };
    toastRemoved({
      message: action === "archive" ? `“${title}” archived` : `“${title}” moved to Trash`,
      onUndo: () => void undo(),
      onOpenTrash: options.onOpenTrash,
    });
  };

  const moveIssueToTeam = async (issue: IssueLike, toTeamId: string) => {
    if (writes === null || actionsReasonOf(issue.unsynced === true) !== null) return;
    const target = data.moveTargets.find((row) => row.id === toTeamId);
    const result = await writes.move(issue, toTeamId);
    if (!result.ok) {
      toast.error(writeFailureCopy(result));
      return;
    }
    toast.success(`Moved to ${target?.name ?? "another team"}`);
    closePeekOf(issue.id);
  };

  const canReleaseLeaseOf = (lease: IssueLeaseView | undefined | null) =>
    lease != null &&
    lease.expiresAt > Date.now() &&
    (isAdmin ||
      team.myRole === "lead" ||
      (data.memberId !== "" && lease.onBehalfOfMemberId === data.memberId));
  const releaseIssueLease = async (issueId: string) => {
    await releaseLeaseMutation({ workspaceId, issueId, operationId: newLogicalId() });
  };
  const releaseLease = async () => {
    const issue = peekIssueRef.current;
    if (issue == null) return;
    try {
      await releaseIssueLease(issue.id);
      toast.success("Lease released");
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const run = async (
    action: () => Promise<unknown>,
    success: string,
    onError = draftErrorMessage,
  ) => {
    setBusy(true);
    try {
      await action();
      toast.success(success);
    } catch (error) {
      toast.error(onError(error));
    } finally {
      setBusy(false);
    }
  };

  const peekIssue = options.peek === undefined ? undefined : data.peeked;
  peekIssueRef.current = peekIssue;
  if (options.peek === undefined) seenPeekRef.current = null;
  else if (peekIssue != null) seenPeekRef.current = { token: options.peek, issueId: peekIssue.id };
  const peekEdited =
    peekIssue != null && input.updateOps.some((op) => op.targetId === peekIssue.id);
  const drafted = peekIssue != null && peekEdited ? mergeOps(input.updateOps, peekIssue.id) : {};
  const subIssues = useMemo<SubIssue[]>(
    () =>
      peekIssue == null
        ? []
        : data.issues
            .map((issue) => ({ ...issue, ...mergeOps(input.updateOps, issue.id) }) as IssueLike)
            .filter((issue) => issue.parentIssueId === peekIssue.id)
            .sort((a, b) => compareSortKeys(a.sortKey, b.sortKey))
            .map((issue) => {
              const status = data.statuses.find((row) => row.id === issue.statusId);
              return {
                id: issue.id,
                token: openTokenOf({
                  id: issue.id,
                  issueKey: issue.key,
                  unsynced: issue.unsynced === true,
                }),
                key: issue.unsynced === true || issue.key === null ? UNSYNCED_LABEL : issue.key,
                title: issue.title,
                statusName: status?.name ?? "",
                statusCategory: status?.category ?? "unstarted",
                specReview: status?.name === "Spec Review",
              };
            }),
    [peekIssue, data.issues, data.statuses, input.updateOps],
  );
  const peekKey = peekIssue?.key ?? null;
  useEffect(() => {
    if (options.peek !== undefined && peekKey !== null && options.peek !== peekKey) {
      onReplacePeekTokenRef.current?.(peekKey);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- The callback only forwards to the page navigation.
  }, [options.peek, peekKey]);

  const sheet = useSheetPresence(options.peek !== undefined, "panel-right");
  const defaultStatusId = team.defaultStatusId ?? data.statuses[0]?.id ?? null;
  const newIssueForm = (
    request: {
      statusId?: string | null;
      parent?: NewIssueParent | null;
      initialAssigneeMemberId?: string | null;
      initialValues?: NewIssueDialogProps["initialValues"];
      onOpenChange?: (open: boolean) => void;
      onCreated?: (issueId: string, asDraft: boolean) => void;
    } = {},
  ): NewIssueDialogProps => ({
    open: false,
    onOpenChange: request.onOpenChange ?? noop,
    teamName: team.name,
    teamKey: team.key,
    statuses: data.statuses,
    initialStatusId: request.statusId ?? defaultStatusId ?? "",
    ...(request.initialAssigneeMemberId === null || request.initialAssigneeMemberId === undefined
      ? {}
      : { initialAssigneeMemberId: request.initialAssigneeMemberId }),
    labels: data.labels,
    members: data.members,
    projects: data.projects,
    ...(request.parent === null || request.parent === undefined ? {} : { parent: request.parent }),
    ...(data.currentSprint === null ? {} : { sprint: data.currentSprint }),
    onCreateProject: online ? creatable.onCreateProject : undefined,
    onCreateLabel: online ? creatable.onCreateLabel : undefined,
    draftMode,
    newId: newLogicalId,
    imageUploads,
    ...(request.initialValues === undefined ? {} : { initialValues: request.initialValues }),
    onSubmit: submitNewIssue,
    ...(request.onCreated === undefined ? {} : { onCreated: request.onCreated }),
  });

  return {
    online,
    slug: options.slug,
    onOpenDoc: options.onOpenDoc,
    autoStart,
    setAutoStart,
    uploadImage,
    imageUploads,
    creatable,
    busy,
    run,
    runWriteOrThrow,
    submitNewIssue,
    saveEdit,
    copyBranch,
    copyText,
    copyIssueLink,
    copyPeekLink,
    copyId,
    actionsReasonOf,
    deleteReasonOf,
    writeFailureCopy,
    removeIssue,
    moveIssueToTeam,
    closePeekOf,
    canReleaseLeaseOf,
    releaseIssueLease,
    releaseLease,
    peek: {
      token: options.peek,
      open: options.peek !== undefined,
      sheet,
      issue: peekIssue,
      key: peekKey,
      edited: peekEdited,
      drafted,
      subIssues,
      lease: peekIssue == null ? null : (data.leases.get(peekIssue.id) ?? null),
      canRelease: canReleaseLeaseOf(
        peekIssue == null ? null : (data.leases.get(peekIssue.id) ?? null),
      ),
    },
    summary: input.ops.length > 0 ? draftSummary(input.ops) : null,
    newIssueForm,
  };
}

const noop = () => {};

function draftErrorMessage(error: unknown): string {
  return error instanceof DraftActionError ? error.message : errorMessage(error);
}
