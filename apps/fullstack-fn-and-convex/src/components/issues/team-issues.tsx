import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { toast } from "sonner";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { compareSortKeys } from "@rumik/domain/sync";
import {
  AGENT_LEASES_EMPTY,
  ISSUE_WRITE_REASON_COPY,
  firstTrashFailure,
  copyIssueBranch,
  createIssueWrites,
  viewCountsOf,
  isCopyBranchShortcut,
  leasesByIssue,
  useAutoStartOnBranchCopy,
  useReplicaRows,
  useReplicaScopes,
  useScopeReady,
  useStableItems,
  useSyncEngine,
  useTeamViews,
  useQueuedMoves,
  useWarmScope,
  viewRows,
  boardMoveBlock,
  calendarMoveBlock,
  useIssueCalendar,
  type IssueWriteNotQueuedReason,
  type IssueWriteResult,
  type IssueWrites,
  type TeamViewsState,
  type ViewRows,
  useTeamSprints,
  currentSprint,
} from "@rumik/sync-react";
import {
  calendarDropPatch,
  civilDateInZone,
  isTeamOnlyFilter,
  type CalendarSprint,
  type ViewGroup,
} from "@rumik/domain/views";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import type { IssueLeaseView, ProjectRow } from "@rumik/sync-react";
import {
  ActiveFilterChips,
  Button,
  CoachCode,
  CoachMark,
  DisplayMenu,
  DraftBar,
  DraftsToggle,
  FilterMenu,
  Input,
  IssueCalendar,
  IssuesScreenLayout,
  LayoutToggle,
  NewIssueDialog,
  ScopeChip,
  Skeleton,
  ViewActions,
  ViewTabs,
  DatePicker,
  currentOs,
  matchesShortcut,
  patchOf,
  shortcutKeysLabel,
  useSheetPresence,
  type SubIssue,
  type BoardMove,
  type IssueMoveTarget,
  type NewIssueValues,
  type NewIssueParent,
  type WeekDay,
  parseIsoDay,
  useCommandHandler,
  type PeekSprintRow,
  isOverlayOpen,
  isPlainEscape,
  UNSYNCED_LABEL,
  toastRemoved,
  toastUndoFailed,
  type IssueActionsMenuProps,
  peekAssigneeOptions,
  peekLabelChange,
  peekLabelOptions,
  peekPriorityOptions,
  peekProjectOptions,
  peekSprintOptions,
  peekStatusOptions,
  useBulkIssues,
  useIssueSelection,
  useUiCopy,
  useUiLocale,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import { Board } from "@/components/issues/board";
import { IssueList } from "@/components/issues/list";
import { SearchResults, useIssueSearch, type SearchResult } from "@/components/issues/issue-search";
import { PeekDrawer } from "@/components/issues/peek-drawer";
import { useBoardTips } from "@/components/home/getting-started";
import { useWebCreatableProjectAndLabel } from "@/components/issues/use-creatable-project-label";
import { Notice } from "@/components/page";
import { useOpenDraft, type OpenDraft } from "@/hooks/use-draft";
import { useImageUpload } from "@/hooks/use-issue-images";
import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";
import {
  issueActionsDisabledReason,
  issueDeleteDisabledReason,
  issuePropertiesDisabledReason,
  moveTargetsOf,
} from "@/lib/issue-actions";
import {
  buildBoard,
  draftSummary,
  openTokenOf,
  mergeOps,
  draftErrorMessage,
  publishErrorMessage,
  type BoardColumn,
  type BoardItem,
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

type PeekProps = ComponentProps<typeof PeekDrawer>;

export type Layout = "board" | "list" | "calendar";

export type SearchChange = {
  layout?: Layout;
  peek?: string | undefined;
  view?: string | undefined;
};

/** Stable empty draft ops: a screen without a draft must not re-run its board memo on every render. */
const EMPTY_OPS: DraftOp[] = [];

export type TeamIssuesProps = {
  workspaceId: string;
  team: {
    teamId: string;
    name: string;
    key: string;
    defaultStatusId: string | null;
    /** The caller's role in the team (`listTeams`); a lead may force-release a lease. */
    myRole?: "lead" | "member" | null;
  };
  /** `owner` or `admin`: may read a team they have not joined, through the live queries. */
  isAdmin: boolean;
  layout: Layout;
  /** `?peek=`: an issue key, or an issue id while the issue has no number. */
  peek: string | undefined;
  /** `?view=`: a preset id or a saved view's id; anything unknown opens All issues. */
  view?: string | undefined;
  onSearchChange(next: SearchChange): void;
  /** Opens an issue of another team: that team's issues page with `?peek=<token>`. */
  onOpenIssue?(teamKey: string, token: string): void;
  /** Opens this team's Sprints screen from a month-calendar sprint band. */
  onOpenSprint?(sprintId: string): void;
  /** Opens the Trash screen, from the toast a delete or archive leaves. */
  onOpenTrash?(): void;
  /** Leaves the team page for the workspace home. */
  onLeave(): void;
};

type TeamData = {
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

/** The sprint a new issue starts in, as the dialog's Sprint chip takes it. */
function currentSprintChip(
  sprints: Parameters<typeof currentSprint>[0],
): { id: string; label: string } | null {
  const current = currentSprint(sprints);
  return current === undefined ? null : { id: current.id, label: current.label };
}

const styles = stylex.create({
  scroll: { flex: "1 1 0", minHeight: 0, minWidth: 0, overflow: "auto" },
  // The board scrolls inside its columns, so its host only bounds it.
  boardHost: { display: "flex", flexDirection: "column", overflow: "hidden" },
  tipAnchor: { display: "inline-flex", position: "relative" },
  // Zero height, so the board does not move; sticky, so the tip stays put while the board scrolls.
  tipLayer: { height: 0, left: 0, position: "sticky", top: 0, zIndex: layers.sticky },
  // The `/` hint sits after the input on the same line, not under it.
  search: { alignItems: "center", display: "flex", flex: "0 1 180px", minWidth: 0, width: "180px" },
  searchInput: { minWidth: 0, width: "100%" },
  status: { color: v5.ink2, fontSize: typeScale.ui, margin: 0, padding: "24px 16px" },
  hint: { fontFamily: v5.fontMono, fontSize: typeScale.caption, color: v5.ink3, marginLeft: "6px" },
  accent: { color: v5Accent.acc },
  skeletons: { display: "flex", flexDirection: "column", gap: "8px", padding: "14px 16px" },
  skeletonRow: { height: "36px", width: "100%" },
});

/**
 * One team's issues. A team the member is in (a warm scope) reads and writes through the sync
 * engine's replica. An admin who is not in the team keeps the live queries, read-only. A member
 * who lost the team gets a notice and no query at all.
 */
export function TeamIssues(props: TeamIssuesProps) {
  const warm = useWarmScope(scopeKey.team(props.team.teamId));
  // `undefined`: the first sync has not said which scopes are warm. Showing "no access" now would
  // flash for every member on every page load.
  if (warm === undefined) return null;
  if (warm) return <ReplicaTeam {...props} />;
  if (props.isAdmin) return <LiveTeam {...props} />;
  return (
    <Notice>
      <p>You no longer have access to this team.</p>
      <Button variant="outline" size="sm" onClick={props.onLeave}>
        Back to the workspace home
      </Button>
    </Notice>
  );
}

function rowElementOf(issueId: string): Element | null {
  return document.querySelector(`[data-board-card="${issueId}"], [data-issue-row="${issueId}"]`);
}

function focusRow(issueId: string): void {
  const row = rowElementOf(issueId);
  if (row === null) return;
  if (row.matches("[data-board-card]")) {
    (row as HTMLElement).focus();
    return;
  }
  const title = row.querySelector<HTMLElement>("[data-issue-title]");
  (title ?? (row as HTMLElement)).focus();
}

function weekDayOf(iso: number): WeekDay {
  return (iso % 7) as WeekDay;
}

// ---- the replica source ---------------------------------------------------------------------

function ReplicaTeam(props: TeamIssuesProps) {
  const { workspaceId, team, peek } = props;
  const { engine, store } = useSyncEngine();
  const scope = scopeKey.team(team.teamId);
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
  const teamSprints = useTeamSprints(team.teamId);
  const me = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const moveIssue = useMutation(api.issues.moveIssue);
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
      statuses: (statusRows ?? []).filter(isLive).map(toStatusRow),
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
      peeked: peek === undefined || loading ? undefined : byToken(peek),
      moveTargets: moveTargetsOf(teamRows, scopes?.warm, team.teamId),
      leases: leasesByIssue(leaseRows, Date.now()),
      memberId: me.data?.me.memberId ?? "",
    };
  }, [
    loading,
    peek,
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
    server: { moveIssue: (args) => moveIssue(args) },
    workspaceId,
    teamId: team.teamId,
    scopeKey: scope,
    defaultStatusId: team.defaultStatusId,
    statusRows: statusRows ?? [],
    memberId,
    requireMemberId: true,
    newId: newLogicalId,
  });

  const views = useTeamViews({
    team,
    statuses: data.statuses,
    labels: data.labels,
    members: data.members,
    projects: data.projects,
    view: props.view,
    layout: props.layout,
    onSelect: (view, layout) =>
      props.onSearchChange(layout === undefined ? { view } : { view, layout }),
  });

  const tips = useBoardTips();

  return (
    <TeamIssuesView
      {...props}
      data={data}
      draft={draft}
      writes={writes}
      readOnly={false}
      warm
      views={views}
      tips={tips}
    />
  );
}

// ---- the live source (an admin outside the team) --------------------------------------------

const NO_LEASES = new Map<string, IssueLeaseView>();

function LiveTeam(props: TeamIssuesProps) {
  const { workspaceId, team, peek } = props;
  const { teamId } = team;
  const scope = scopeKey.team(teamId);
  const statuses = useQuery(convexQuery(api.statuses.listStatuses, { workspaceId, teamId }));
  const issues = useQuery(convexQuery(api.issues.listTeamIssues, { workspaceId, teamId }));
  const labelRows = useQuery(convexQuery(api.labels.listLabels, { workspaceId }));
  const members = useQuery(convexQuery(api.members.listMembers, { workspaceId }));
  const projectRows = useQuery(convexQuery(api.projects.listProjects, { workspaceId }));
  const workspaceInfo = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const peeked = useQuery(
    convexQuery(api.issues.getIssueByKey, peek === undefined ? "skip" : { workspaceId, key: peek }),
  );

  const data = useMemo<TeamData>(
    () => ({
      loading: statuses.data === undefined || issues.data === undefined,
      error: statuses.error ?? issues.error,
      statuses: statuses.data ?? [],
      issues: (issues.data ?? []) as IssueLike[],
      // Labels and projects of the team's own scope and of the workspace.
      labels: (labelRows.data ?? []).filter(
        (row) => row.scopeKey === "ws" || row.scopeKey === scope,
      ),
      members: members.data ?? [],
      projects: (projectRows.data ?? []).filter(
        (row) => row.scopeKey === "ws" || row.scopeKey === scope,
      ),
      // An admin outside the team reads no replica, so the Sprint property is not offered.
      sprints: null,
      currentSprint: null,
      calendarSprints: [],
      branchTemplate: workspaceInfo.data?.branchNameTemplate ?? null,
      peeked: peek === undefined ? undefined : (peeked.data as IssueLike | null | undefined),
      moveTargets: [],
      // The live path (an admin outside the team) reads no replica, so it shows no lease chip.
      leases: NO_LEASES,
      memberId: workspaceInfo.data?.me.memberId ?? "",
    }),
    [
      statuses,
      issues,
      labelRows.data,
      members.data,
      projectRows.data,
      workspaceInfo.data,
      peeked.data,
      peek,
      scope,
    ],
  );
  return (
    <TeamIssuesView
      {...props}
      data={data}
      draft={null}
      writes={null}
      readOnly
      warm={false}
      views={null}
    />
  );
}

// ---- the screen -----------------------------------------------------------------------------

/** True when the keystroke belongs to a text field: shortcuts stay out of the way. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.closest("[contenteditable]") !== null ||
    target.closest('[role="menu"]') !== null
  );
}

/** The ops of a private draft that edit an existing issue. */
function updateOpsOf<T extends { opType: string }>(ops: T[]): T[] {
  return ops.filter((op) => op.opType === "update");
}

function TeamIssuesView({
  workspaceId,
  team,
  isAdmin,
  layout,
  peek,
  onSearchChange,
  onOpenIssue,
  onOpenSprint,
  onOpenTrash,
  data,
  draft,
  writes,
  readOnly,
  warm,
  views,
  tips,
}: TeamIssuesProps & {
  data: TeamData;
  draft: OpenDraft | null;
  writes: IssueWrites | null;
  readOnly: boolean;
  warm: boolean;
  /** `null` for the admin's read-only live view: no switcher, no filter bar. */
  views: TeamViewsState | null;
  /** The first-run board tips; only the member's own replica view shows them. */
  tips?: { active: boolean; dismiss: () => void };
}) {
  const { teamId } = team;

  const [draftMode, setDraftMode] = useState(false);
  // The issue just created: it takes focus once the view shows it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    open: boolean;
    statusId: string | null;
    parent: NewIssueParent | null;
  }>({ open: false, statusId: null, parent: null });
  const [datePicker, setDatePicker] = useState<{ issueId: string; anchor: Element | null } | null>(
    null,
  );
  const uiLocale = useUiLocale();
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = query.trim() !== "";
  const [tipStep, setTipStep] = useState<1 | 2>(1);
  const results = useIssueSearch(query);

  const ops = draft?.changeset?.ops ?? EMPTY_OPS;
  const updateOps = useMemo(() => updateOpsOf(ops), [ops]);
  const statuses = useMemo(
    () => [...data.statuses].sort((a, b) => a.position - b.position),
    [data.statuses],
  );

  const builtColumns = useMemo(
    () =>
      buildBoard({
        teamId,
        defaultStatusId: team.defaultStatusId,
        statuses: data.statuses,
        issues: data.issues,
        labels: data.labels,
        members: data.members,
        projects: data.projects,
        ops,
      }),
    [
      teamId,
      team.defaultStatusId,
      data.statuses,
      data.issues,
      data.labels,
      data.members,
      data.projects,
      ops,
    ],
  );
  // An issue that did not change keeps its object, so its memoized row or card does not re-render.
  const columns = useStableItems(builtColumns);

  const setSearch = (next: SearchChange) => onSearchChange(next);

  // What the screen shows: the replica's saved views filter, group and order the rows; the live
  // admin view keeps the plain status columns.
  const statusGroups = useMemo<ViewGroup<BoardItem>[]>(
    () =>
      columns.map(({ status, items }) => ({
        key: `status:${status.id}`,
        label: status.name,
        category: status.category,
        items,
      })),
    [columns],
  );
  const cardItems = useMemo(() => columns.flatMap((column) => column.items), [columns]);
  const viewNames = useMemo(
    () => ({ statuses: data.statuses, members: data.members, projects: data.projects }),
    [data.statuses, data.members, data.projects],
  );
  const rows = useMemo<ViewRows>(
    () =>
      views === null
        ? { status: "ready", groups: statusGroups, count: 0 }
        : viewRows(cardItems, views, teamId, viewNames),
    [
      views === null,
      views?.filters,
      views?.display,
      views?.newer,
      views?.evalState,
      statusGroups,
      cardItems,
      teamId,
      viewNames,
    ],
  );
  const tabCounts = useMemo(
    () =>
      views === null ? undefined : viewCountsOf(cardItems, views.evalState, teamId, viewNames),
    [views === null, views?.evalState, cardItems, teamId, viewNames],
  );
  const boardOffered = views === null || views.display.groupBy === "status";
  // The calendar needs the viewer's zone and week start, which the live admin view does not read.
  const calendarOffered = views !== null;
  const effectiveLayout: Layout =
    layout === "calendar"
      ? calendarOffered
        ? "calendar"
        : "board"
      : boardOffered
        ? layout
        : "list";
  // The board keeps every status as a column, with the rows the view matched.
  const boardColumns = useMemo<BoardColumn[]>(
    () =>
      rows.status === "ready" && views !== null
        ? columns.map(({ status }) => ({
            status,
            items: rows.groups.find((group) => group.key === `status:${status.id}`)?.items ?? [],
          }))
        : columns,
    [rows, views === null, columns],
  );
  const emptyText =
    views === null
      ? undefined
      : views.selection.kind === "preset" &&
          views.selection.id === "agent-leases" &&
          views.filters.lease?.includes("active") === true
        ? AGENT_LEASES_EMPTY
        : views.newer
          ? "This view shows no issues."
          : isTeamOnlyFilter(views.filters)
            ? "No issues here yet."
            : "No issues match these filters.";

  const openNewIssue = (statusId?: string) => {
    // Before the statuses load there is no column to put the issue in: the dialog would start
    // with a blank status that the server rejects.
    if (readOnly || data.loading) return;
    setDialog({
      open: true,
      statusId: statusId ?? team.defaultStatusId ?? columns[0]?.status.id ?? null,
      parent: null,
    });
  };

  // The command menu, the sidebar compose button and a request made before this screen mounted.
  useCommandHandler("new-issue", () => openNewIssue(), !readOnly && !data.loading);

  const peekIssue = peek === undefined ? undefined : data.peeked;

  // The drawer slides its whole width in from the right edge and back out; on the way out it keeps
  // showing the issue it had, because `?peek=` is already gone.
  const sheet = useSheetPresence(peek !== undefined, "panel-right");
  const lastPeekRef = useRef<PeekProps | null>(null);

  // The issues the screen lists, in the order it shows them: what `J` and `K` step through.
  const visibleTokens: { id: string; token: string }[] = (
    effectiveLayout === "board"
      ? boardColumns.flatMap((column) => column.items)
      : rows.status === "ready"
        ? rows.groups.flatMap((group) => group.items)
        : []
  ).flatMap((item) => {
    const token = openTokenOf(item);
    return token === null ? [] : [{ id: item.id, token }];
  });
  const peekIndex =
    peekIssue == null ? -1 : visibleTokens.findIndex((entry) => entry.id === peekIssue.id);
  const peekPosition = peekIndex === -1 ? null : { index: peekIndex, total: visibleTokens.length };
  const stepPeek = (offset: -1 | 1) => {
    const target = visibleTokens[peekIndex + offset];
    if (peekIndex !== -1 && target !== undefined) setSearch({ peek: target.token });
  };
  const hasPrevious = peekIndex > 0;
  const hasNext = peekIndex !== -1 && peekIndex < visibleTokens.length - 1;

  // The children of the open issue, joined with their statuses. A child in another team is not
  // among the rows this screen reads, so it is not listed. Memoized so a search keystroke or a
  // sync tick does not rebuild the peek's list; the drafted overlay runs before the filter/sort,
  // so a drafted reparent or reorder is part of the result.
  const subIssues = useMemo<SubIssue[]>(
    () =>
      peekIssue == null
        ? []
        : data.issues
            // A private draft's `update` ops lay over the rows, as everywhere else on this screen.
            .map((issue) => ({ ...issue, ...mergeOps(updateOps, issue.id) }) as IssueLike)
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
    [peekIssue, data.issues, data.statuses, updateOps],
  );
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();

  // The chip hides itself at expiry; the Release action must not outlive it either.
  const peekLease = peekIssue == null ? null : (data.leases.get(peekIssue.id) ?? null);
  // The server decides (admin, the team's lead or the delegating member); this only hides a button
  // that would be refused.
  const canReleaseLeaseOf = (lease: IssueLeaseView | undefined | null) =>
    lease != null &&
    lease.expiresAt > Date.now() &&
    (isAdmin ||
      team.myRole === "lead" ||
      // An empty id is "not loaded yet" or "no delegator on the row": it never matches.
      (data.memberId !== "" && lease.onBehalfOfMemberId === data.memberId));
  const canRelease = canReleaseLeaseOf(peekLease);
  const releaseLeaseMutation = useMutation(api.issues.releaseLease);
  /** Throws on failure: the board's "Release lease and move" must not move after a refused release. */
  const releaseIssueLease = async (issueId: string) => {
    await releaseLeaseMutation({ workspaceId, issueId, operationId: newLogicalId() });
  };
  const releaseLease = async () => {
    if (peekIssue == null) return;
    try {
      await releaseIssueLease(peekIssue.id);
      toast.success("Lease released");
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // The same `formatBranchName` as desktop, CLI and MCP. A draft issue has no key, so no branch yet.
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
        // An unknown status never auto-starts: `started` is neither a source nor a target.
        statusCategory: status?.category ?? "started",
        statuses: data.statuses,
        autoStart,
        // A read-only admin copies without error; edits into a private draft are not live moves.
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
  const copyLink = () => void copyText(window.location.href, "Link copied");
  const copyId = (issue: IssueLike | null | undefined) => {
    if (issue?.key != null) void copyText(issue.key, `Copied ${issue.key}`);
  };
  const copyIssueLink = (token: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("peek", token);
    void copyText(url.toString(), "Link copied");
  };

  const openResult = (result: SearchResult) => {
    setQuery("");
    if (result.teamId === teamId) setSearch({ peek: result.token });
    else onOpenIssue?.(result.teamKey, result.token);
  };

  // `/` focuses the search box; `Esc` closes the peek unless the title field, a menu or the dialog took it.
  // `C` creates an issue through the shell's registry shortcut, not in this screen listener.
  const onKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  onKeyDownRef.current = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (isCopyBranchShortcut(event)) {
      if (peekIssue?.key != null) {
        event.preventDefault();
        void copyBranch(peekIssue);
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const os = currentOs();
    const blocked = dialog.open || isOverlayOpen(document);
    const searchKey = matchesShortcut("searchIssues", event, { app: "web", os });
    const nextKey = matchesShortcut("peekNext", event, { app: "web", os });
    const previousKey = matchesShortcut("peekPrevious", event, { app: "web", os });
    const closeKey = isPlainEscape(event) && matchesShortcut("close", event, { app: "web", os });
    if (searchKey && !isTyping(event.target) && !blocked) {
      event.preventDefault();
      searchRef.current?.focus();
    } else if (
      (nextKey || previousKey) &&
      peek !== undefined &&
      !isTyping(event.target) &&
      !blocked
    ) {
      event.preventDefault();
      stepPeek(nextKey ? 1 : -1);
    } else if (closeKey && peek !== undefined && !blocked) {
      // A menu, picker, popover or dialog that is open owns this Escape: it closes itself, not the peek.
      setSearch({ peek: undefined });
    }
  };
  // One listener for the page's life: re-adding it on every render would move it after a menu's own
  // Esc handler, which unmounts the menu before this check and closes the peek too.
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDownRef.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  // The server numbered an issue that was open by its id: the URL follows to its key.
  const peekKey = peekIssue?.key ?? null;
  useEffect(() => {
    if (peek !== undefined && peekKey !== null && peek !== peekKey) setSearch({ peek: peekKey });
    // `setSearch` only forwards to the page's navigation.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [peek, peekKey]);

  const online = useCanReachServer();
  const uploadImage = useImageUpload(workspaceId, team.teamId);
  const creatable = useWebCreatableProjectAndLabel({
    workspaceId,
    teamId: team.teamId,
    labelCount: data.labels.length,
  });
  const imageUploads = useMemo(
    () => ({ upload: uploadImage, offline: !online }),
    [uploadImage, online],
  );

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

  // A board move is one `updateIssue` patch: `{ statusId, sortKey }` in manual order, `{ statusId }`
  // in a sorted view. It takes the same path as any other edit: live through the outbox (queued
  // when offline) or a private `update` op in Draft mode.
  const { queuedIds, markQueued } = useQueuedMoves();
  const canWrite = !readOnly && writes !== null;
  const boardOrdering = views === null || views.display.orderBy === "manual" ? "manual" : "sorted";
  // Rejects whenever the move was not written, so the board puts the card back in its column.
  const moveCard = async (move: BoardMove) => {
    const issue = data.issues.find((row) => row.id === move.item.id);
    if (issue === undefined) {
      toast.error("This issue is no longer on this board.");
      throw new Error("The moved issue is not in the rows.");
    }
    await saveEdit(issue, patchOf(move));
    if (!draftMode) markQueued(issue.id);
  };
  const boardCanRelease = (item: BoardItem) => canReleaseLeaseOf(data.leases.get(item.id));

  // The calendar moves a due date (and the start date with it) as one `updateIssue` patch, on the
  // same path as a board move. It is refused in Draft mode and where the member cannot write.
  const calendarItems = useMemo(
    () =>
      rows.status === "ready"
        ? rows.groups.flatMap((group) =>
            group.items.map((item) => ({ ...item, queued: queuedIds.has(item.id) })),
          )
        : [],
    [rows, queuedIds],
  );
  const calendar = useIssueCalendar({
    items: calendarItems,
    today: views?.evalState.ctx.today ?? civilDateInZone(Date.now(), "UTC"),
    weekStartsOn: views?.evalState.ctx.weekStartsOn ?? 1,
    write: async (item, patch) => {
      const issue = data.issues.find((row) => row.id === item.id);
      if (issue === undefined) {
        toast.error("This issue is no longer on this calendar.");
        throw new Error("The moved issue is not in the rows.");
      }
      await saveEdit(issue, patch);
      markQueued(issue.id);
    },
  });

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
  const actionsDisabledReason = actionsReasonOf(peekIssue?.unsynced === true);
  const deleteDisabledReason = deleteReasonOf(peekIssue?.unsynced === true);

  const writeFailureCopy = (result: Exclude<IssueWriteResult, { ok: true }>) =>
    result.reason === "failed"
      ? errorMessage(result.error)
      : ISSUE_WRITE_REASON_COPY[result.reason];

  // Close only the peek the action came from: docs/features/issues.md (Delete and Undo).
  const currentPeekRef = useRef(peek);
  currentPeekRef.current = peek;
  const closePeekFrom = (startedOn: string | undefined) => {
    if (currentPeekRef.current === startedOn) setSearch({ peek: undefined });
  };
  const closePeekOfIssue = (issueId: string) => {
    const startedOn = peekIssue?.id === issueId ? peek : undefined;
    return () => {
      if (startedOn !== undefined) closePeekFrom(startedOn);
    };
  };

  // Archive and Delete are both reversible, so neither asks first: the toast offers Undo.
  const removeIssue = async (issue: IssueLike, action: "archive" | "delete") => {
    const unsynced = issue.unsynced === true;
    const reason = action === "archive" ? actionsReasonOf(unsynced) : deleteReasonOf(unsynced);
    if (writes === null || reason !== null) return;
    const closePeek = closePeekOfIssue(issue.id);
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
    closePeek();
    const undo = async () => {
      const restored = firstTrashFailure(await writes.restoreIssues([id]));
      if (restored.ok) return;
      toastUndoFailed({
        message: `Could not restore “${title}”: ${writeFailureCopy(restored)} Restore it from Trash.`,
        onOpenTrash,
      });
    };
    toastRemoved({
      message: action === "archive" ? `“${title}” archived` : `“${title}” moved to Trash`,
      onUndo: () => void undo(),
      onOpenTrash,
    });
  };

  // Move is a live change: the toast says what happened and the peek closes with it.
  const moveIssueToTeam = async (issue: IssueLike, toTeamId: string) => {
    if (writes === null || actionsReasonOf(issue.unsynced === true) !== null) return;
    const closePeek = closePeekOfIssue(issue.id);
    const target = data.moveTargets.find((row) => row.id === toTeamId);
    const result = await writes.move(issue, toTeamId);
    if (!result.ok) {
      toast.error(writeFailureCopy(result));
      return;
    }
    toast.success(`Moved to ${target?.name ?? "another team"}`);
    closePeek();
  };

  const uiCopy = useUiCopy();
  const today = views?.evalState.ctx.today ?? civilDateInZone(Date.now(), "UTC");
  const weekStartsOn = views?.evalState.ctx.weekStartsOn ?? 1;
  const selectableIds = useMemo(
    () =>
      new Set(
        cardItems
          .filter((item) => !item.draft && !item.unsynced && item.issueKey !== null)
          .map((item) => item.id),
      ),
    [cardItems],
  );
  const selection = useIssueSelection({
    app: "web",
    os: currentOs(),
    resetKey: teamId,
    enabled:
      canWrite &&
      !searching &&
      !data.loading &&
      rows.status !== "syncing" &&
      (effectiveLayout === "list" || effectiveLayout === "board"),
    blockedReason: draftMode ? uiCopy.issues.bulk.draftMode : null,
    canSelect: (id) => selectableIds.has(id),
    onRefuse: (reason) => toast.error(reason),
  });
  const bulkItems = useMemo(
    () =>
      data.issues.map((issue) => ({
        id: issue.id,
        issueKey: issue.key,
        statusId: issue.statusId,
        priority: issue.priority,
        assigneeMemberId: issue.assigneeMemberId ?? null,
        labelIds: issue.labelIds,
      })),
    [data.issues],
  );
  const bulk = useBulkIssues({
    selection,
    items: bulkItems,
    writes: canWrite ? writes : null,
    statuses,
    members: data.members.map((member) => ({
      id: member.memberId,
      name: member.displayName,
      status: member.status,
    })),
    labels: data.labels,
    failureText: (failure) =>
      failure.reason === "failed"
        ? errorMessage(failure.error)
        : ISSUE_WRITE_REASON_COPY[failure.reason as IssueWriteNotQueuedReason],
    onRemoved: (issueIds) => {
      if (peekIssue != null && issueIds.includes(peekIssue.id)) closePeekFrom(peek);
    },
    onOpenTrash,
  });

  const rowActionsOf = (issueId: string): IssueActionsMenuProps => {
    const base = data.issues.find((row) => row.id === issueId);
    // The menu reads the same draft overlay as the row: docs/features/issues.md
    const issue =
      base === undefined ? undefined : ({ ...base, ...mergeOps(updateOps, issueId) } as IssueLike);
    const card = cardItems.find((item) => item.id === issueId);
    const draftCreate = base === undefined && card?.draft === true;
    const unsynced = issue === undefined || issue.unsynced === true;
    const actionsReason = actionsReasonOf(unsynced);
    const deleteReason = deleteReasonOf(unsynced);
    const propertiesReason = issuePropertiesDisabledReason({
      readOnly: readOnly || writes === null,
      draftCreate,
      draftMode,
      missing: base === undefined && !draftCreate,
      unsynced: issue?.unsynced === true,
    });
    const key = issue?.key ?? null;
    const view = issue ?? card;
    const save = (patch: Record<string, unknown>) => {
      if (issue === undefined) return;
      void saveEdit(issue, patch).catch(() => {});
    };
    const createSubIssueReason =
      propertiesReason ??
      (issue === undefined || issue.key === null || issue.unsynced === true
        ? uiCopy.issues.writes.syncing
        : null);
    const projectId = issue?.projectId ?? card?.projectId ?? null;
    const sprintId = issue?.sprintId ?? null;
    const showSprint = data.sprints !== null && (data.sprints.length > 0 || sprintId !== null);
    const dueDate = issue?.dueDate ?? card?.dueDate ?? null;
    const startDate = issue?.startDate ?? card?.startDate ?? null;
    return {
      moveTargets: data.moveTargets,
      onArchive: () => {
        if (issue !== undefined) void removeIssue(issue, "archive");
      },
      onDelete: () => {
        if (issue !== undefined) void removeIssue(issue, "delete");
      },
      onMove: (toTeamId) => {
        if (issue !== undefined) void moveIssueToTeam(issue, toTeamId);
      },
      ...(key === null ? {} : { onCopyLink: () => copyIssueLink(key) }),
      onCopyId: () => copyId(issue),
      onCopyBranch: () => void copyBranch(issue),
      copyIdDisabled: key === null,
      copyBranchDisabled: key === null,
      disabled: actionsReason !== null,
      disabledReason: actionsReason,
      deleteDisabled: deleteReason !== null,
      deleteDisabledReason: deleteReason,
      properties: {
        status: {
          options: peekStatusOptions(statuses),
          value: view?.statusId ?? null,
          onChange: (statusId) => save({ statusId }),
        },
        priority: {
          options: peekPriorityOptions(uiCopy.issues.priorities),
          value: String(view?.priority ?? 0),
          onChange: (next) => save({ priority: Number(next) }),
        },
        assignee: {
          options: peekAssigneeOptions(
            data.members,
            view?.assigneeMemberId ?? null,
            uiCopy.issues.peek,
          ),
          value: view?.assigneeMemberId ?? "",
          onChange: (next) => save({ assigneeMemberId: next === "" ? null : next }),
        },
        labels: {
          options: peekLabelOptions(data.labels),
          value: view?.labelIds ?? [],
          onChange: (_value, _checked, next, labelBaseIds = view?.labelIds ?? []) =>
            save({ labelIds: peekLabelChange(labelBaseIds, data.labels, next) }),
        },
        project: {
          options: peekProjectOptions(data.projects, projectId, uiCopy.issues.peek),
          value: projectId ?? "",
          onChange: (next) => save({ projectId: next === "" ? null : next }),
        },
        ...(showSprint
          ? {
              sprint: {
                options: peekSprintOptions(data.sprints ?? [], sprintId, uiCopy.issues.peek),
                value: sprintId ?? "",
                onChange: (next) => save({ sprintId: next === "" ? null : next }),
              },
            }
          : {}),
        dueDate: {
          dueDate,
          startDate,
          today,
          locale: uiLocale,
          onChange: (patch) => save(patch),
          onPickDate: () => {
            if (issue === undefined) return;
            setDatePicker({ issueId: issue.id, anchor: rowElementOf(issue.id) });
          },
        },
      },
      propertiesBlock: propertiesReason,
      onCreateSubIssue: () => {
        if (issue === undefined || issue.key === null || createSubIssueReason !== null) return;
        setDialog({
          open: true,
          statusId: null,
          parent: { id: issue.id, key: issue.key, title: issue.title },
        });
      },
      createSubIssueDisabled: createSubIssueReason !== null,
      createSubIssueDisabledReason: createSubIssueReason,
      selection: bulk.menuOf(issueId) ?? undefined,
    };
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

  if (data.error) {
    return (
      <Notice>
        <p>{errorMessage(data.error)}</p>
      </Notice>
    );
  }

  const summary = ops.length > 0 ? draftSummary(ops) : null;
  const peekEdited = peekIssue != null && updateOps.some((op) => op.targetId === peekIssue.id);
  const drafted = peekIssue != null && peekEdited ? mergeOps(updateOps, peekIssue.id) : {};

  const peekProps: PeekProps | null =
    peek === undefined
      ? null
      : {
          workspaceId,
          peekKey: peekIssue?.unsynced === true ? UNSYNCED_LABEL : (peekKey ?? peek),
          issue: peekIssue,
          drafted,
          edited: peekEdited,
          draftMode,
          readOnly,
          warm,
          canCreate: online,
          lease: peekLease,
          canRelease,
          onRelease: releaseLease,
          statuses: data.statuses,
          labels: data.labels,
          members: data.members,
          projects: data.projects,
          sprints: data.sprints,
          onSave: saveEdit,
          position: peekPosition,
          onPrevious: hasPrevious ? () => stepPeek(-1) : undefined,
          onNext: hasNext ? () => stepPeek(1) : undefined,
          subIssues,
          onOpenIssue: (token) => setSearch({ peek: token }),
          onCopyLink: copyLink,
          onCopyId: () => copyId(peekIssue),
          onCopyBranch: () => void copyBranch(peekIssue),
          moveTargets: data.moveTargets,
          actionsDisabledReason,
          deleteDisabledReason,
          onArchive: () => {
            if (peekIssue != null) void removeIssue(peekIssue, "archive");
          },
          onDelete: () => {
            if (peekIssue != null) void removeIssue(peekIssue, "delete");
          },
          onMove: (toTeamId) => {
            if (peekIssue != null) void moveIssueToTeam(peekIssue, toTeamId);
          },
          autoStart,
          onAutoStartChange: setAutoStart,
          onClose: () => setSearch({ peek: undefined }),
        };
  // Only an issue that resolved is worth keeping for the exit slide: an archived or unknown one
  // would flash "Issue not found" while the drawer leaves.
  if (peekProps !== null && peekProps.issue != null) lastPeekRef.current = peekProps;
  const peekToShow = peekProps ?? lastPeekRef.current;

  // Tip 1 points at New issue while the board is empty; tip 2 sits on the first column once there
  // is an issue (or after Next). Either button that ends them writes `boardTipsDone`.
  const tipsShown =
    tips?.active === true &&
    !readOnly &&
    !data.loading &&
    rows.status !== "syncing" &&
    !searching &&
    effectiveLayout === "board";
  // The board bounds its own scroll; search results, the list and the loading states scroll here.
  const showsBoard =
    !searching && !data.loading && rows.status !== "syncing" && effectiveLayout === "board";
  const tip = !tipsShown ? null : data.issues.length === 0 && tipStep === 1 ? 1 : 2;
  const endTips = () => tips?.dismiss();
  const createIssueKey = shortcutKeysLabel("createIssue", "web", currentOs()) ?? "";
  const searchHint = shortcutKeysLabel("searchIssues", "web", currentOs()) ?? "";

  return (
    <>
      <IssuesScreenLayout>
        <IssuesScreenLayout.Header
          teamName={team.name}
          teamKey={team.key}
          tabs={
            views === null ? undefined : (
              <ViewTabs
                {...views.switcher}
                counts={tabCounts}
                addDisabled={!views.switcher.ready}
              />
            )
          }
          actions={
            <>
              {readOnly ? null : <DraftsToggle checked={draftMode} onChange={setDraftMode} />}
              <span {...stylex.props(styles.tipAnchor)}>
                <Button
                  size="sm"
                  disabled={readOnly || data.loading}
                  title={readOnly ? "Join the team to create issues." : undefined}
                  onClick={() => openNewIssue()}
                >
                  New issue
                </Button>
                {tip === 1 ? (
                  <CoachMark
                    step="Tip 1 of 2"
                    title={`Press ${createIssueKey} to create an issue.`}
                    body={
                      <>
                        Your first issue becomes <CoachCode>{team.key}-1</CoachCode>. It is created
                        on this device first, so it works offline.
                      </>
                    }
                    primary="Next"
                    onPrimary={() => setTipStep(2)}
                    secondary="Skip tips"
                    onSecondary={endTips}
                    placement="top-end"
                  />
                ) : null}
              </span>
            </>
          }
        />
        <IssuesScreenLayout.Toolbar
          start={
            views === null || views.newer ? null : (
              <>
                <FilterMenu {...views.filterMenu} />
                <ActiveFilterChips
                  groups={views.filterMenu.groups}
                  onChange={views.filterMenu.onChange}
                />
              </>
            )
          }
          end={
            <>
              {views === null ? null : (
                <>
                  <ViewActions {...views.switcher} dirty={views.dirty} onReset={views.reset} />
                  <ScopeChip scope={views.scope} teamLabel={team.name} />
                  <LayoutToggle
                    value={effectiveLayout}
                    boardOffered={boardOffered}
                    onChange={(value) => setSearch({ layout: value })}
                  />
                  {views.newer ? null : <DisplayMenu {...views.displayMenu} />}
                </>
              )}
              <div {...stylex.props(styles.search)}>
                <Input
                  ref={searchRef}
                  aria-label="Search issues"
                  placeholder="Search issues"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (!isPlainEscape(event)) return;
                    // The box owns this Escape: it must not also close the peek.
                    event.preventDefault();
                    setQuery("");
                    event.currentTarget.blur();
                  }}
                  {...stylex.props(styles.searchInput)}
                />
                <span {...stylex.props(styles.hint)}>{searchHint}</span>
              </div>
            </>
          }
        />
        <IssuesScreenLayout.Content
          onDismissPeek={() => setSearch({ peek: undefined })}
          // The token stands in while the next issue of a `J`/`K` step is still loading.
          peekIssueId={peek === undefined ? null : (peekIssue?.id ?? peek)}
          focusIssueId={createdId}
          onIssueFocused={() => setCreatedId(null)}
          peek={
            sheet.mounted && peekToShow !== null ? (
              <PeekDrawer
                {...peekToShow}
                motion={sheet.motion}
                leaving={peek === undefined}
                onTransitionEnd={sheet.onTransitionEnd}
              />
            ) : undefined
          }
        >
          <div {...stylex.props(styles.scroll, showsBoard && styles.boardHost)}>
            {tip === 2 ? (
              <div {...stylex.props(styles.tipLayer)}>
                <CoachMark
                  step="Tip 2 of 2"
                  title="Drag across to move it."
                  body={
                    <>
                      Or open it and change its status. A linked pull request moves it for you once
                      GitHub is connected.
                    </>
                  }
                  primary="Got it"
                  onPrimary={endTips}
                  placement="start"
                />
              </div>
            ) : null}
            {searching ? (
              <SearchResults results={results} onOpen={openResult} />
            ) : data.loading ? (
              <div
                role="status"
                aria-label="Loading issues"
                aria-busy
                {...stylex.props(styles.skeletons)}
              >
                {[0, 1, 2, 3, 4].map((index) => (
                  <Skeleton key={index} {...stylex.props(styles.skeletonRow)} />
                ))}
              </div>
            ) : rows.status === "syncing" ? (
              <p role="status" {...stylex.props(styles.status)}>
                Syncing your workspace
              </p>
            ) : effectiveLayout === "calendar" ? (
              <IssueCalendar
                {...calendar}
                sprints={data.calendarSprints}
                onOpenSprint={onOpenSprint}
                selectedId={peekIssue?.id}
                moveBlock={(item) => calendarMoveBlock({ canWrite, draftMode }, item)}
                onOpen={(item) => {
                  const token = openTokenOf(item);
                  if (token !== null) setSearch({ peek: token });
                }}
              />
            ) : effectiveLayout === "list" ? (
              <IssueList
                groups={rows.groups}
                leases={data.leases}
                emptyText={emptyText}
                selectedKey={peek}
                onOpen={(key) => setSearch({ peek: key })}
                onAdd={readOnly ? undefined : (statusId) => openNewIssue(statusId)}
                actionsOf={rowActionsOf}
                selection={canWrite ? selection : undefined}
              />
            ) : (
              <Board
                columns={boardColumns}
                leases={data.leases}
                selectedKey={peek}
                onOpen={(key) => setSearch({ peek: key })}
                onAdd={readOnly ? undefined : (statusId) => openNewIssue(statusId)}
                ordering={boardOrdering}
                onMove={canWrite ? moveCard : undefined}
                moveBlock={(item) => boardMoveBlock({ canWrite, draftMode }, item)}
                onRefuse={(reason) => toast.error(reason)}
                canReleaseLease={boardCanRelease}
                onReleaseLease={(item) => releaseIssueLease(item.id)}
                queuedIds={queuedIds}
                actionsOf={rowActionsOf}
                selection={canWrite ? selection : undefined}
              />
            )}
          </div>
          {bulk.bar}
          {readOnly || draft === null ? null : (
            <DraftBar
              name={draft.changeset?.name ?? null}
              summary={summary}
              busy={busy || draft.userScope === null}
              onDiscard={() => void run(() => draft.discard(), "Draft discarded")}
              onPublish={() =>
                void run(() => draft.publish(), "Draft published", publishErrorMessage)
              }
            />
          )}
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>

      <NewIssueDialog
        open={dialog.open}
        onOpenChange={(open) =>
          setDialog((prev) => ({ ...prev, open, ...(open ? {} : { parent: null }) }))
        }
        teamName={team.name}
        teamKey={team.key}
        statuses={data.statuses}
        initialStatusId={dialog.statusId ?? columns[0]?.status.id ?? ""}
        labels={data.labels}
        members={data.members}
        projects={data.projects}
        {...(dialog.parent === null ? {} : { parent: dialog.parent })}
        {...(data.currentSprint === null ? {} : { sprint: data.currentSprint })}
        onCreateProject={online ? creatable.onCreateProject : undefined}
        onCreateLabel={online ? creatable.onCreateLabel : undefined}
        draftMode={draftMode}
        newId={newLogicalId}
        imageUploads={imageUploads}
        onSubmit={submitNewIssue}
        onCreated={(issueId, asDraft) => {
          // A private draft has no peek to open.
          if (asDraft) return;
          setSearch({ peek: issueId });
          setCreatedId(issueId);
        }}
      />
      {(() => {
        if (datePicker === null) return null;
        const base = data.issues.find((row) => row.id === datePicker.issueId);
        if (base === undefined) return null;
        const issue = { ...base, ...mergeOps(updateOps, base.id) } as IssueLike;
        const todayDate = parseIsoDay(today);
        if (todayDate === null) return null;
        return (
          <DatePicker
            key={datePicker.issueId}
            open
            hideTrigger
            anchor={datePicker.anchor}
            label={uiCopy.issues.dates.dueDate}
            value={issue.dueDate ?? null}
            locale={uiLocale}
            weekStartsOn={weekDayOf(weekStartsOn)}
            today={todayDate}
            onChange={(next) => {
              const patch =
                next === null
                  ? { dueDate: null }
                  : calendarDropPatch(
                      { dueDate: issue.dueDate ?? null, startDate: issue.startDate ?? null },
                      next,
                    );
              void saveEdit(issue, patch).catch(() => {});
            }}
            onOpenChange={(open) => {
              if (open) return;
              setDatePicker(null);
              focusRow(datePicker.issueId);
            }}
          />
        );
      })()}
    </>
  );
}
