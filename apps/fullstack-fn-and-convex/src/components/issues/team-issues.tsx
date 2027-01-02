import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { scopeKey } from "@rumik/domain/scope";
import {
  AGENT_LEASES_EMPTY,
  ISSUE_WRITE_REASON_COPY,
  viewCountsOf,
  isCopyBranchShortcut,
  useStableItems,
  useTeamViews,
  useQueuedMoves,
  useWarmScope,
  viewRows,
  boardMoveBlock,
  calendarMoveBlock,
  useIssueCalendar,
  type IssueWriteNotQueuedReason,
  type TeamViewsState,
  type ViewRows,
} from "@rumik/sync-react";
import { civilDateInZone, isTeamOnlyFilter, type ViewGroup } from "@rumik/domain/views";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { layers } from "@rumik/tokens/layers.stylex";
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
  IssueDueDatePicker,
  LayoutToggle,
  NewIssueDialog,
  ScopeChip,
  Skeleton,
  ViewActions,
  ViewTabs,
  currentOs,
  matchesShortcut,
  patchOf,
  shortcutKeysLabel,
  type BoardMove,
  type NewIssueParent,
  useCommandHandler,
  isOverlayOpen,
  isPlainEscape,
  type IssueActionsMenuProps,
  peekAssigneeOptions,
  peekLabelChange,
  peekLabelOptions,
  peekPriorityOptions,
  peekProjectOptions,
  peekSprintOptions,
  peekStatusOptions,
  useBulkIssues,
  useIssuePropertyShortcuts,
  useIssueSelection,
  useUiCopy,
  useUiLocale,
} from "@rumik/web-ui";

import { Board } from "@/components/issues/board";
import { IssueList } from "@/components/issues/list";
import { SearchResults, useIssueSearch, type SearchResult } from "@/components/issues/issue-search";
import { useBoardTips } from "@/components/home/getting-started";
import { Notice } from "@/components/page";
import { errorMessage } from "@/lib/convex-errors";
import type { IssueDocTarget } from "@/lib/docs/docs-nav";
import { issuePropertiesDisabledReason } from "@/lib/issue-actions";
import {
  buildBoard,
  mergeOps,
  openTokenOf,
  publishErrorMessage,
  type BoardColumn,
  type BoardItem,
  type IssueLike,
} from "@/lib/issue-board";
import {
  useIssueOverlayHost,
  useLiveIssueOverlayHost,
  type IssueTeamInfo,
} from "./use-issue-overlay-host";
import { IssuePeekPanel, type IssueOverlayHost } from "./issue-overlays";

export type Layout = "board" | "list" | "calendar";

export type SearchChange = {
  layout?: Layout;
  peek?: string | undefined;
  view?: string | undefined;
};

export type TeamIssuesProps = {
  workspaceId: string;
  team: IssueTeamInfo;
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
  /** The workspace slug, for opening documents from the peek. */
  slug?: string;
  /** Opens a document from the peek: this app's docs route, or a new tab. */
  onOpenDoc?: (target: IssueDocTarget, options: { newTab: boolean }) => void;
};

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

// ---- the replica source ---------------------------------------------------------------------

function ReplicaTeam(props: TeamIssuesProps) {
  const { workspaceId, team, peek } = props;
  const host = useIssueOverlayHost(team.teamId, {
    workspaceId,
    team,
    isAdmin: props.isAdmin,
    peek,
    onClosePeek: () => props.onSearchChange({ peek: undefined }),
    onReplacePeekToken: (token) => props.onSearchChange({ peek: token }),
    ...(props.onOpenTrash === undefined ? {} : { onOpenTrash: props.onOpenTrash }),
    ...(props.slug === undefined ? {} : { slug: props.slug }),
    ...(props.onOpenDoc === undefined ? {} : { onOpenDoc: props.onOpenDoc }),
    copyCurrentUrl: true,
  });
  const views = useTeamViews({
    team,
    statuses: host.data.statuses,
    labels: host.data.labels,
    members: host.data.members,
    projects: host.data.projects,
    view: props.view,
    layout: props.layout,
    onSelect: (view, layout) =>
      props.onSearchChange(layout === undefined ? { view } : { view, layout }),
  });
  const tips = useBoardTips();
  return <TeamIssuesView {...props} host={host} views={views} tips={tips} />;
}

// ---- the live source (an admin outside the team) --------------------------------------------

function LiveTeam(props: TeamIssuesProps) {
  const { workspaceId, team, peek } = props;
  const host = useLiveIssueOverlayHost(team.teamId, {
    workspaceId,
    team,
    isAdmin: props.isAdmin,
    peek,
    onClosePeek: () => props.onSearchChange({ peek: undefined }),
    onReplacePeekToken: (token) => props.onSearchChange({ peek: token }),
    ...(props.onOpenTrash === undefined ? {} : { onOpenTrash: props.onOpenTrash }),
    ...(props.slug === undefined ? {} : { slug: props.slug }),
    ...(props.onOpenDoc === undefined ? {} : { onOpenDoc: props.onOpenDoc }),
    copyCurrentUrl: true,
  });
  return <TeamIssuesView {...props} host={host} views={null} />;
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

function TeamIssuesView({
  team,
  layout,
  peek,
  onSearchChange,
  onOpenIssue,
  onOpenSprint,
  onOpenTrash,
  views,
  tips,
  host,
}: TeamIssuesProps & {
  host: IssueOverlayHost;
  /** `null` for the admin's read-only live view: no switcher, no filter bar. */
  views: TeamViewsState | null;
  /** The first-run board tips; only the member's own replica view shows them. */
  tips?: { active: boolean; dismiss: () => void };
}) {
  const { teamId } = team;
  const {
    data,
    draft,
    writes,
    readOnly,
    draftMode,
    setDraftMode,
    ops,
    updateOps,
    busy,
    run,
    saveEdit,
    copyBranch,
    copyIssueLink,
    copyId,
    actionsReasonOf,
    deleteReasonOf,
    removeIssue,
    moveIssueToTeam,
    closePeekOf,
    canReleaseLeaseOf,
    releaseIssueLease,
    summary,
    newIssueForm,
    peek: hostPeek,
  } = host;
  const peekIssue = hostPeek.issue;

  // The issue just created: it takes focus once the view shows it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    open: boolean;
    statusId: string | null;
    parent: NewIssueParent | null;
    assignToSelf: boolean;
  }>({ open: false, statusId: null, parent: null, assignToSelf: false });
  const [datePicker, setDatePicker] = useState<{ issueId: string } | null>(null);
  const uiLocale = useUiLocale();
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searching = query.trim() !== "";
  const [tipStep, setTipStep] = useState<1 | 2>(1);
  const results = useIssueSearch(query);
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

  const defaultStatusId = team.defaultStatusId ?? columns[0]?.status.id ?? null;

  const openNewIssue = (
    options: {
      statusId?: string | null;
      parent?: NewIssueParent | null;
      assignToSelf?: boolean;
    } = {},
  ) => {
    // Before the statuses load there is no column to put the issue in: the dialog would start
    // with a blank status that the server rejects.
    if (readOnly || data.loading) return;
    setDialog({
      open: true,
      statusId: options.statusId ?? defaultStatusId,
      parent: options.parent ?? null,
      assignToSelf: options.assignToSelf === true,
    });
  };

  // The command menu, the sidebar compose button and a request made before this screen mounted.
  useCommandHandler(
    "new-issue",
    () => openNewIssue({ assignToSelf: true }),
    !readOnly && !data.loading,
  );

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
      for (const id of issueIds) closePeekOf(id);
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
            setDatePicker({ issueId: issue.id });
          },
        },
      },
      propertiesBlock: propertiesReason,
      onCreateSubIssue: () => {
        if (issue === undefined || issue.key === null || createSubIssueReason !== null) return;
        setDialog({
          open: true,
          statusId: defaultStatusId,
          parent: { id: issue.id, key: issue.key, title: issue.title },
          assignToSelf: false,
        });
      },
      createSubIssueDisabled: createSubIssueReason !== null,
      createSubIssueDisabledReason: createSubIssueReason,
      selection: bulk.menuOf(issueId) ?? undefined,
    };
  };

  const propertyShortcutMenu = useIssuePropertyShortcuts({
    app: "web",
    os: currentOs(),
    enabled:
      canWrite &&
      !searching &&
      !data.loading &&
      rows.status !== "syncing" &&
      (effectiveLayout === "list" || effectiveLayout === "board"),
    blocked: peek !== undefined,
    selectedCount: selection.ids.size,
    selectedIds: selection.ids,
    selectionProperties: () => bulk.properties(),
    actionsOf: (issueId) => rowActionsOf(issueId),
    focusedKinds: ["row"],
  });

  if (data.error) {
    return (
      <Notice>
        <p>{errorMessage(data.error)}</p>
      </Notice>
    );
  }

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
                  onClick={() => openNewIssue({ assignToSelf: true })}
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
            hostPeek.sheet.mounted ? (
              <IssuePeekPanel
                host={host}
                onClose={() => setSearch({ peek: undefined })}
                position={peekPosition}
                onPrevious={hasPrevious ? () => stepPeek(-1) : undefined}
                onNext={hasNext ? () => stepPeek(1) : undefined}
                onOpenIssue={(token) => setSearch({ peek: token })}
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
                statuses={data.statuses}
                leases={data.leases}
                emptyText={emptyText}
                selectedKey={peek}
                onOpen={(key) => setSearch({ peek: key })}
                onAdd={readOnly ? undefined : (statusId) => openNewIssue({ statusId })}
                actionsOf={rowActionsOf}
                selection={canWrite ? selection : undefined}
              />
            ) : (
              <Board
                columns={boardColumns}
                leases={data.leases}
                selectedKey={peek}
                onOpen={(key) => setSearch({ peek: key })}
                onAdd={readOnly ? undefined : (statusId) => openNewIssue({ statusId })}
                ordering={boardOrdering}
                onMove={canWrite ? moveCard : undefined}
                moveBlock={(item) => boardMoveBlock({ canWrite, draftMode }, item)}
                shortcutsBlocked={peek !== undefined}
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
      {propertyShortcutMenu}

      <NewIssueDialog
        {...newIssueForm({
          statusId: dialog.statusId,
          parent: dialog.parent,
          initialAssigneeMemberId: dialog.assignToSelf ? data.memberId || null : null,
          onOpenChange: (open) =>
            setDialog((prev) => ({
              ...prev,
              open,
              ...(open ? {} : { parent: null, assignToSelf: false }),
            })),
          onCreated: (issueId, asDraft) => {
            if (asDraft) return;
            setSearch({ peek: issueId });
            setCreatedId(issueId);
          },
        })}
        open={dialog.open}
      />
      {(() => {
        if (datePicker === null) return null;
        const base = data.issues.find((row) => row.id === datePicker.issueId);
        const issue =
          base === undefined ? null : ({ ...base, ...mergeOps(updateOps, base.id) } as IssueLike);
        return (
          <IssueDueDatePicker
            issueId={datePicker.issueId}
            dueDate={issue?.dueDate ?? null}
            startDate={issue?.startDate ?? null}
            today={today}
            weekStartsOn={weekStartsOn}
            locale={uiLocale}
            onChange={(patch) => {
              if (issue === null) return;
              void saveEdit(issue, patch).catch(() => {});
            }}
            onClose={() => setDatePicker(null)}
          />
        );
      })()}
    </>
  );
}
