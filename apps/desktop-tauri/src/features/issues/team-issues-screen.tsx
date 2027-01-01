import * as stylex from "@stylexjs/stylex";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslations } from "@rumik/i18n";
import { matchSingleKeyShortcut } from "@rumik/domain/shortcuts";
import type { LocalRow } from "@rumik/domain/repositories";
import { isTeamOnlyFilter } from "@rumik/domain/views";
import {
  buildBoard,
  listGroupsOf,
  type BoardItem,
  viewCountsOf,
  DraftActionError,
  mergeOps,
  openTokenOf,
  useQueuedMoves,
  useStableItems,
  useTeamViews,
  viewRows,
  boardMoveBlock,
  calendarMoveBlock,
  useIssueCalendar,
} from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import {
  ActiveFilterChips,
  Button,
  DisplayMenu,
  DraftBar,
  DraftsToggle,
  FilterMenu,
  IssueBoard,
  IssueCalendar,
  IssueContextMenu,
  IssueDueDatePicker,
  IssueList as SharedIssueList,
  IssueRow,
  IssuesScreenLayout,
  LayoutToggle,
  NewIssueDialog,
  ScopeChip,
  useCommandHandler,
  isDialogOpen,
  Skeleton,
  ViewActions,
  ViewTabs,
  patchOf,
  toastFailed,
  type BoardCardItem,
  type BoardColumnData,
  type IssueActionsMenuProps,
  peekAssigneeOptions,
  peekLabelChange,
  peekLabelOptions,
  peekPriorityOptions,
  peekProjectOptions,
  peekSprintOptions,
  peekStatusOptions,
  type BoardMove,
  type NewIssueParent,
  useUiCopy,
  useUiLocale,
  useBulkIssues,
  useIssuePropertyShortcuts,
  useIssueSelection,
  type IssueSelection,
} from "@rumik/web-ui";
import { isMac } from "@/features/tabs/native-window";
import type { TabScroll } from "@/features/tabs/desktop-tabs-provider";
import type { IssuePatch } from "./issue-peek";
import { issueActionLabels, issueActionReasons } from "./issue-action-rules";
import { SearchField, useIssueSearch } from "./issue-search";
import {
  hasTicketPrefill,
  onTicketPrefill,
  takeTicketPrefill,
  type TicketPrefill,
} from "@/features/notes/ai/ticket-prefill";
import {
  boardColumns,
  isLive,
  leaseChipOf,
  lookups,
  toIssueLike,
  toItemView,
  toLabelRows,
  toMemberRows,
  withDraftedPatch,
  type ItemView,
} from "./replica-view";
import { useErrorMessage } from "@rumik/i18n/ui";
import { useIssueOverlayHost, type DraftState } from "./use-issue-overlay-host";
import { IssuePeekPanel } from "./issue-overlays";

export type { DraftState } from "./use-issue-overlay-host";

/** What a card or a row shows: an issue of the replica, or a card of the draft overlay. */
type CardItem = Pick<
  ItemView,
  | "id"
  | "issueKey"
  | "title"
  | "statusCategory"
  | "statusName"
  | "priority"
  | "labels"
  | "assigneeName"
  | "specReview"
  | "unsynced"
  | "createdAt"
> &
  // A search result has no board relations: its row shows no project, parent or sub-issue chip.
  Partial<Pick<BoardItem, "project" | "parentName" | "subIssues">> & {
    draft?: boolean;
    edited?: boolean;
  };

/**
 * One issue row with stable callbacks, so `IssueRow`'s memo holds when the screen re-renders for
 * search typing or a sync-status change.
 */
const IssueRowView = memo(function IssueRowView({
  item,
  selected,
  lease,
  openId,
  openInNewTab,
  actionsOf,
  checked,
  onCheck,
  blockedReason,
}: {
  item: CardItem;
  selected: boolean;
  lease: ReturnType<typeof leaseChipOf>;
  openId(id: string): void;
  openInNewTab(id: string): void;
  actionsOf?: (id: string) => IssueActionsMenuProps;
  checked?: boolean;
  onCheck?: IssueSelection["check"] | undefined;
  blockedReason?: string | undefined;
}) {
  const check = useCallback((range: boolean) => onCheck?.(itemRef.current.id, range), [onCheck]);
  const itemRef = useRef(item);
  itemRef.current = item;
  const openRef = useRef(openId);
  openRef.current = openId;
  const newTabRef = useRef(openInNewTab);
  newTabRef.current = openInNewTab;
  const handleOpen = useCallback((event?: MouseEvent<HTMLElement>) => {
    const current = itemRef.current;
    if (current.draft) return;
    if (event !== undefined && (event.metaKey || event.ctrlKey)) newTabRef.current(current.id);
    else openRef.current(current.id);
  }, []);
  const handleAuxClick = useCallback((event: MouseEvent<HTMLElement>) => {
    const current = itemRef.current;
    if (current.draft || event.button !== 1) return;
    event.preventDefault();
    newTabRef.current(current.id);
  }, []);
  const actions = useCallback(
    () => actionsOf!(itemRef.current.id),
    // Keep `actionsOf` stable, or every change re-renders every row: docs/features/issues.md
    [actionsOf],
  );
  const issueRow = (
    <IssueRow
      issueKey={item.issueKey}
      title={item.title}
      statusCategory={item.statusCategory}
      statusName={item.statusName}
      priority={item.priority}
      labels={item.labels}
      assigneeName={item.assigneeName}
      specReview={item.specReview}
      unsynced={item.unsynced}
      createdAt={item.createdAt}
      project={item.project}
      parentName={item.parentName}
      subIssues={item.subIssues}
      draft={item.draft ?? false}
      edited={item.edited ?? false}
      selected={selected}
      lease={lease}
      onOpen={handleOpen}
      onAuxClick={handleAuxClick}
      checked={checked ?? false}
      onCheck={onCheck === undefined ? undefined : check}
      checkDisabledReason={blockedReason}
    />
  );
  return actionsOf === undefined ? (
    issueRow
  ) : (
    <IssueContextMenu actions={actions}>{issueRow}</IssueContextMenu>
  );
});

type Layout = "list" | "board" | "calendar";

const styles = stylex.create({
  frame: { display: "flex", flex: "1 1 0", minHeight: 0, minWidth: 0 },
  search: { flex: "0 1 180px", minWidth: 0, width: "180px" },
  scroll: { flex: "1 1 0", minHeight: 0, minWidth: 0, overflowY: "auto" },
  calendarHost: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    overflow: "auto",
  },
  boardHost: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  moveError: { color: v5.danger, fontSize: typeScale.label, margin: "10px 16px 0" },
  message: { color: v5.ink2, fontSize: typeScale.ui, margin: 0, padding: "24px" },
  skeletons: { display: "flex", flexDirection: "column", gap: "6px", padding: "12px" },
  skeleton: { height: "30px", width: "100%" },
  plain: { listStyle: "none", margin: 0, padding: 0 },
  result: { alignItems: "center", display: "flex" },
  resultKey: {
    color: v5.ink3,
    flex: "0 0 auto",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    minWidth: "36px",
    overflow: "hidden",
    paddingInlineStart: "12px",
    textOverflow: "ellipsis",
    maxWidth: "64px",
  },
  resultRow: { flex: "1 1 auto", minWidth: 0 },
});

/** `true` when a key press belongs to a text field, not to the screen's shortcuts. */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

/** A key typed in a menu or dialog (type-ahead, for one) belongs to it, not to the screen. */
function inOverlay(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest('[role="menu"], [role="dialog"]') !== null;
}

/**
 * One team's issues from the replica: a list grouped by status or a board, a header search over
 * every warm team, and a peek that edits status and priority through the engine. It reads the
 * replica only, so it renders offline; the scope's cursor decides "loading" versus "empty".
 *
 * It is the screen of one tab, and only the active tab mounts it. The tab owns where it is (team,
 * layout, peeked issue) and its scroll; the workspace owns `draftMode`. What stays here (the
 * search text, a write error) is reset by remounting it for another tab.
 */
export function TeamIssuesScreen({
  tabId,
  teamId,
  layout,
  peekId,
  view,
  onLayoutChange,
  onViewChange,
  onPeekChange,
  onFocusIssue,
  onOpenIssueInNewTab,
  onOpenSprint,
  onOpenTrash,
  scroll,
  webUrl,
  draftState,
  focusSearch = false,
  onSearchFocused,
}: {
  tabId: string;
  teamId: string;
  layout: Layout;
  peekId: string | null;
  /** The tab's view: a preset id or a saved view's id; `undefined` is All issues. */
  view: string | undefined;
  onLayoutChange(layout: Layout): void;
  /** Picking a pill changes the tab's view in place: no history entry and no engine write. */
  onViewChange(view: string | undefined, layout?: "calendar"): void;
  /** A plain click on a card or row: the peek of this tab changes, with no history entry. */
  onPeekChange(issueId: string | null): void;
  /** A search result: the tab already showing that issue is focused, else this tab opens it. */
  onFocusIssue(issueId: string): void;
  /** A mod-click or middle click on a card, row or result: one more tab, on that issue. */
  onOpenIssueInNewTab(issueId: string): void;
  /** Opens this team's Sprints tab from a month-calendar sprint band. */
  onOpenSprint(sprintId: string): void;
  /** Opens the Trash screen, from the toast a delete or archive leaves. */
  onOpenTrash(): void;
  scroll: TabScroll;
  /** The web app's origin, for the peek's copy-link action. */
  webUrl: string;
  /**
   * Workspace-wide, owned by the shell: switching tabs must never turn a member's private edits
   * into live writes, nor re-enable Publish while an earlier one is still running.
   */
  draftState: DraftState;
  /** The new-tab shortcut opened this tab: the header search takes focus (once). */
  focusSearch?: boolean;
  onSearchFocused?: () => void;
}) {
  const host = useIssueOverlayHost(teamId, {
    draftState,
    peekId,
    onClosePeek: () => onPeekChange(null),
    onOpenTrash,
    webUrl,
  });
  const {
    workspace,
    warm,
    ready,
    scopes,
    labels,
    members,
    teamIssues,
    allIssues,
    teamName,
    teamKey,
    teamDefaultStatusId,
    teamStatuses,
    orderedStatuses,
    teamLabels,
    labelRows,
    memberRows,
    projects,
    ctx,
    formerMember,
    teamKeyOf,
    chips,
    leasesById,
    teamSprints,
    peekSprints,
    draft,
    draftAvailable,
    draftMode,
    draftBusy,
    draftMessage,
    ops,
    updateOps,
    draftErrorText,
    draftBlockedReason,
    draftSummaryOf,
    runDraftAction,
    onDraftModeChange,
    online,
    writes,
    change,
    copyBranch,
    copyText,
    copyLink,
    inToast,
    removeIssue,
    moveIssue,
    moveTargetsFrom,
    closePeekOf,
    linkOf,
    datePicker,
    setDatePicker,
    writeRefusals,
    selfMemberId,
    canCreate,
    newIssueForm,
    setNewIssueError,
    peek,
  } = host;
  const errorMessage = useErrorMessage();
  const t = useTranslations("issuesScreen");
  const tPeek = useTranslations("issuePeek");
  const uiIssues = useUiCopy().issues;
  const { writes: words, bulk: bulkCopy } = uiIssues;
  const uiLocale = useUiLocale();
  const [text, setText] = useState("");
  const [newIssue, setNewIssue] = useState<{
    open: boolean;
    parent: NewIssueParent | null;
    assignToSelf: boolean;
  }>({ open: false, parent: null, assignToSelf: false });
  // The status a board column or list section asked for with its `+`; `null` takes the team's default.
  const [newIssueStatusId, setNewIssueStatusId] = useState<string | null>(null);
  // The issue just created: it takes focus once the view shows it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const found = useIssueSearch(text);

  // The listeners live for the screen's life; they read the latest callbacks through these refs.
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  // Steps the peek through the listed issues; false when there is no issue to step to.
  const stepPeekRef = useRef<(offset: -1 | 1) => boolean>(() => false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isTyping(event.target) ||
        inOverlay(event.target) ||
        isDialogOpen(document)
      ) {
        return;
      }
      const id = matchSingleKeyShortcut(event, {
        app: "desktop",
        os: isMac() ? "mac" : "other",
        only: ["layout-board", "layout-list", "peek-next", "peek-previous"],
      });
      if (id === "layout-board") onLayoutChangeRef.current("board");
      else if (id === "layout-list") onLayoutChangeRef.current("list");
      else if (
        (id === "peek-next" || id === "peek-previous") &&
        stepPeekRef.current(id === "peek-next" ? 1 : -1)
      ) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The cards: live issues with the member's drafted edits laid over them, and their draft creates
  // above. Only the author's replica holds the `user:` scope, so nobody else sees either.
  const builtColumns = useMemo(
    () =>
      buildBoard({
        teamId,
        defaultStatusId: teamDefaultStatusId,
        statuses: teamStatuses,
        issues: (teamIssues ?? [])
          .filter(isLive)
          .map((row) => toIssueLike(toItemView(row, workspace, ctx), row.rev)),
        labels: toLabelRows(labels ?? []),
        members: toMemberRows(members ?? []),
        projects,
        ops,
        formerMember,
      }),
    [
      teamId,
      teamDefaultStatusId,
      teamStatuses,
      teamIssues,
      workspace,
      ctx,
      labels,
      members,
      projects,
      ops,
      formerMember,
    ],
  );
  // An issue that did not change keeps its object, so its memoized row or card does not re-render.
  const columns = useStableItems(builtColumns);
  const cards = useMemo(() => columns.flatMap((column) => column.items), [columns]);
  const views = useTeamViews({
    team: { teamId },
    statuses: teamStatuses,
    labels: labelRows,
    members: memberRows,
    projects,
    view,
    // All issues is the absence of a view, so one place has one key.
    layout,
    words: {
      untitled: t("viewWords.untitled"),
      shareForbidden: t("viewWords.shareForbidden"),
      cannotSave: t("viewWords.cannotSave"),
      accountLoading: t("viewWords.accountLoading"),
    },
    onSelect: (id, nextLayout) => onViewChange(id === "all-issues" ? undefined : id, nextLayout),
  });
  const viewNames = useMemo(
    () => ({ statuses: teamStatuses, members: memberRows, projects }),
    [teamStatuses, memberRows, projects],
  );
  const rows = useMemo(
    () => viewRows(cards, views, teamId, viewNames),
    [cards, views.filters, views.display, views.newer, views.evalState, teamId, viewNames],
  );
  const tabCounts = useMemo(
    () => viewCountsOf(cards, views.evalState, teamId, viewNames),
    [cards, views.evalState, teamId, viewNames],
  );
  // A board is a column per status, so only a view that groups by status can draw one.
  const boardOffered = views.display.groupBy === "status";
  const effectiveLayout: Layout =
    layout === "calendar" ? "calendar" : boardOffered ? layout : "list";
  const shownGroups = rows.status === "ready" ? rows.groups.filter((g) => g.items.length > 0) : [];
  const emptyText =
    views.selection.kind === "preset" &&
    views.selection.id === "agent-leases" &&
    views.filters.lease?.includes("active") === true
      ? words.leasesEmpty
      : views.newer
        ? t("emptyNewer")
        : isTeamOnlyFilter(views.filters)
          ? t("emptyTeam")
          : t("emptyFilters");

  const openRef = useRef(onPeekChange);
  openRef.current = onPeekChange;
  const openId = useCallback((id: string) => openRef.current(id), []);
  const newTabRef = useRef(onOpenIssueInNewTab);
  newTabRef.current = onOpenIssueInNewTab;
  const openInNewTabId = useCallback((id: string) => newTabRef.current(id), []);
  const focusRef = useRef(onFocusIssue);
  focusRef.current = onFocusIssue;
  const focusIssueId = useCallback((id: string) => focusRef.current(id), []);

  const searching = found !== null || text.trim() !== "";
  const canSelectHere = workspace !== null && warm !== false;
  const selectableIds = useMemo(
    () =>
      new Set(
        cards
          .filter((item) => !item.draft && !item.unsynced && item.issueKey !== null)
          .map((item) => item.id),
      ),
    [cards],
  );
  const selection = useIssueSelection({
    app: "desktop",
    os: isMac() ? "mac" : "other",
    resetKey: teamId,
    enabled:
      canSelectHere &&
      !searching &&
      ready === true &&
      rows.status !== "syncing" &&
      (effectiveLayout === "list" || effectiveLayout === "board"),
    blockedReason: draftMode ? bulkCopy.draftMode : null,
    canSelect: (id) => selectableIds.has(id),
    onRefuse: toastFailed,
  });
  const listIsEmpty = effectiveLayout === "list" && shownGroups.length === 0;
  const { setOrder } = selection;
  useEffect(() => {
    if (listIsEmpty) setOrder([]);
  }, [listIsEmpty, setOrder]);
  const bulkItems = useMemo(
    () =>
      (teamIssues ?? []).filter(isLive).map((row) => {
        const item = toItemView(row, workspace, ctx);
        return {
          id: item.id,
          issueKey: item.issueKey,
          statusId: item.statusId,
          priority: item.priority,
          assigneeMemberId: item.assigneeMemberId,
          labelIds: item.labelIds,
        };
      }),
    [teamIssues, workspace, ctx],
  );
  const bulk = useBulkIssues({
    selection,
    items: bulkItems,
    writes: canSelectHere ? writes : null,
    statuses: orderedStatuses,
    members: memberRows.map(({ memberId, displayName, status }) => ({
      id: memberId,
      name: displayName,
      ...(status === undefined ? {} : { status }),
    })),
    labels: teamLabels,
    failureText: (failure) =>
      failure.reason === "failed"
        ? errorMessage(failure.error)
        : writeRefusals[failure.reason as keyof typeof writeRefusals],
    onRemoved: (issueIds) => {
      for (const id of issueIds) closePeekOf(id);
    },
    onOpenTrash,
  });

  const today = views.evalState.ctx.today;
  const weekStartsOn = views.evalState.ctx.weekStartsOn;

  const rowActionsOf = (issueId: string): IssueActionsMenuProps => {
    const row = (allIssues ?? []).find((entry) => entry.id === issueId);
    const item =
      row === undefined || !isLive(row)
        ? null
        : withDraftedPatch(toItemView(row, workspace, ctx), mergeOps(updateOps, row.id), ctx);
    const card = cards.find((entry) => entry.id === issueId);
    const draftCreate = row === undefined && card?.draft === true;
    const reasons = issueActionReasons(tPeek, {
      draftMode,
      unsynced: item === null || item.unsynced,
      workspaceId: workspace?.id ?? null,
      online,
      draftCreate,
      missing: item === null && !draftCreate,
      canWrite: canSelectHere,
      readOnlyReason: words.calendarReadOnly,
    });
    const link = item === null ? null : linkOf(item);
    const issueKey = item?.issueKey ?? null;
    const view = item ?? card;
    const baseLabelIds = view?.labelIds ?? [];
    const save = (patch: IssuePatch) => {
      if (item !== null) void change(item, patch, toastFailed);
    };
    const createSubIssueReason =
      reasons.properties ??
      (item === null || item.issueKey === null || item.unsynced ? uiIssues.writes.syncing : null);
    const projectId = item?.projectId ?? card?.projectId ?? null;
    const sprintId = item?.sprintId ?? null;
    const showSprint = peekSprints.length > 0 || sprintId !== null;
    const dueDate = item?.dueDate ?? card?.dueDate ?? null;
    const startDate = item?.startDate ?? card?.startDate ?? null;
    return {
      moveTargets: moveTargetsFrom(item?.teamId ?? teamId),
      onArchive: () => void removeIssue(item, "archive", toastFailed),
      onDelete: () => void removeIssue(item, "delete", toastFailed),
      onMove: (toTeamId) => void moveIssue(item, toTeamId, toastFailed),
      ...(link === null || item?.unsynced === true
        ? {}
        : { onCopyLink: () => void copyLink(link, inToast) }),
      onCopyId: () => {
        if (issueKey !== null) {
          void copyText(issueKey, t("idCopied", { key: issueKey }), t("idCopyFailed"), inToast);
        }
      },
      onCopyBranch: () => void copyBranch(item, inToast),
      copyIdDisabled: issueKey === null,
      copyBranchDisabled: issueKey === null,
      disabled: reasons.actions !== null,
      disabledReason: reasons.actions,
      deleteDisabled: reasons.delete !== null,
      deleteDisabledReason: reasons.delete,
      properties: {
        status: {
          options: peekStatusOptions(orderedStatuses),
          value: view?.statusId ?? null,
          onChange: (statusId) => save({ statusId }),
        },
        priority: {
          options: peekPriorityOptions(uiIssues.priorities),
          value: String(view?.priority ?? 0),
          onChange: (next) => save({ priority: Number(next) }),
        },
        assignee: {
          options: peekAssigneeOptions(memberRows, view?.assigneeMemberId ?? null, uiIssues.peek),
          value: view?.assigneeMemberId ?? "",
          onChange: (next) => save({ assigneeMemberId: next === "" ? null : next }),
        },
        labels: {
          options: peekLabelOptions(teamLabels),
          value: baseLabelIds,
          onChange: (_value, _checked, next, labelBaseIds = baseLabelIds) =>
            save({ labelIds: peekLabelChange(labelBaseIds, teamLabels, next) }),
        },
        project: {
          options: peekProjectOptions(projects, projectId, uiIssues.peek),
          value: projectId ?? "",
          onChange: (next) => save({ projectId: next === "" ? null : next }),
        },
        ...(showSprint
          ? {
              sprint: {
                options: peekSprintOptions(peekSprints, sprintId, uiIssues.peek),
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
            if (item === null) return;
            setDatePicker({ issueId: item.id });
          },
        },
      },
      propertiesBlock: reasons.properties,
      onCreateSubIssue: () => {
        if (item === null || item.issueKey === null || createSubIssueReason !== null) return;
        setNewIssueStatusId(null);
        setNewIssue({
          open: true,
          parent: { id: item.id, key: item.issueKey, title: item.title },
          assignToSelf: false,
        });
        setNewIssueError(null);
      },
      createSubIssueDisabled: createSubIssueReason !== null,
      createSubIssueDisabledReason: createSubIssueReason,
      labels: issueActionLabels(tPeek),
      selection: bulk.menuOf(issueId) ?? undefined,
    };
  };

  const propertyShortcutMenu = useIssuePropertyShortcuts({
    app: "desktop",
    os: isMac() ? "mac" : "other",
    enabled:
      canSelectHere &&
      !searching &&
      ready === true &&
      rows.status !== "syncing" &&
      (effectiveLayout === "list" || effectiveLayout === "board"),
    blocked: peekId !== null,
    selectedCount: selection.ids.size,
    selectedIds: selection.ids,
    selectionProperties: () => bulk.properties(),
    actionsOf: (issueId) => rowActionsOf(issueId),
    focusedKinds: ["row"],
  });

  const openNewIssue = (
    options: {
      statusId?: string | null;
      parent?: NewIssueParent | null;
      assignToSelf?: boolean;
    } = {},
  ) => {
    if (!canCreate) return;
    setNewIssueStatusId(options.statusId ?? null);
    setNewIssue({
      open: true,
      parent: options.parent ?? null,
      assignToSelf: options.assignToSelf === true,
    });
    setNewIssueError(null);
  };
  // A ticket a note proposed waits in memory for this team's screen; taking it opens the dialog
  // with the text filled in. Nothing is created until the member presses Create.
  const [notePrefill, setNotePrefill] = useState<TicketPrefill | null>(null);
  useEffect(() => {
    const take = () => {
      if (!canCreate || !hasTicketPrefill(teamId)) return;
      const value = takeTicketPrefill(teamId);
      if (value === null) return;
      setNotePrefill(value);
      setNewIssueStatusId(null);
      setNewIssue({ open: true, parent: null, assignToSelf: false });
      setNewIssueError(null);
    };
    take();
    return onTicketPrefill(take);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [canCreate, teamId]);
  useCommandHandler("new-issue", () => openNewIssue({ assignToSelf: true }), canCreate);
  const open = (id: string) => onPeekChange(id);

  // The list scrolls vertically and the board horizontally; each keeps its own axis of the tab's
  // remembered position, restored when the region mounts (the tab was shown again).
  const listRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) element.scrollTop = scroll.get(tabId, teamId).top;
    },
    [scroll, tabId, teamId],
  );

  // A board move is one `updateIssue` patch: `{ statusId, sortKey }` in manual order, `{ statusId }`
  // in a sorted view. It takes the same path as any other edit: live through the outbox (queued
  // when offline) or a private `update` op in Draft mode.
  const { queuedIds, markQueued } = useQueuedMoves();
  const [moveError, setMoveError] = useState<string | null>(null);
  const boardCanWrite = workspace !== null && warm !== false;
  const boardOrdering = views.display.orderBy === "manual" ? "manual" : "sorted";
  const cardColumns = useMemo<BoardColumnData[]>(
    () =>
      boardColumns(cards, teamStatuses).map(({ status }) => ({
        status: { id: status.id, name: status.name, category: status.category },
        // The view's rows, in the view's order, one column per status (empty ones included).
        items: (
          (rows.status === "ready" ? rows.groups : []).find(
            (group) => group.key === `status:${status.id}`,
          )?.items ?? []
        ).map<BoardCardItem>((item) => ({
          ...item,
          lease: chips.get(item.id) ?? null,
          queued: queuedIds.has(item.id),
        })),
      })),
    [cards, teamStatuses, rows, chips, queuedIds],
  );
  // A second pass: the lease chip and the queued flag above make a new object for every card.
  const boardData = useStableItems(cardColumns);
  // The month calendar writes a due date (and the start date with it) as one `updateIssue` patch,
  // on the board's path. It is refused in Draft mode and where the member cannot write.
  const calendarItems = useMemo(
    () =>
      rows.status === "ready"
        ? rows.groups.flatMap((group) =>
            group.items.map((item) => ({ ...item, queued: queuedIds.has(item.id) })),
          )
        : [],
    [rows, queuedIds],
  );
  const writeMove = async (
    item: { id: string; unsynced?: boolean; teamId: string },
    patch: IssuePatch,
  ) => {
    setMoveError(null);
    const result = draftMode
      ? await writes.updateDraft(item, patch)
      : await writes.update(item, patch);
    if (!result.ok) {
      const text =
        result.reason === "unsynced"
          ? writeRefusals[result.reason]
          : result.reason === "failed" && result.error instanceof DraftActionError
            ? draftErrorText(result.error)
            : t("moveFailed");
      setMoveError(text);
      throw result.reason === "failed" ? result.error : new Error(text);
    }
  };

  const calendar = useIssueCalendar({
    items: calendarItems,
    today: views.evalState.ctx.today,
    weekStartsOn: views.evalState.ctx.weekStartsOn,
    locale: uiLocale,
    write: async (item, patch) => {
      await writeMove({ id: item.id, unsynced: item.unsynced === true, teamId }, patch);
      markQueued(item.id);
    },
  });
  // The issues the screen lists, in the order it shows them: what `J` and `K` step through.
  // While a search is shown, the body is its results, not this list: J and K have nothing to step.
  const visibleTokens = useMemo(() => {
    const listed = searching
      ? []
      : effectiveLayout === "board"
        ? boardData.flatMap((column) => column.items)
        : rows.status === "ready"
          ? rows.groups.flatMap((group) => group.items)
          : [];
    return listed.flatMap((item) => {
      const token = openTokenOf({ ...item, unsynced: item.unsynced === true });
      return token === null ? [] : [{ id: item.id, token }];
    });
  }, [boardData, effectiveLayout, rows, searching]);
  const peekIndex = peekId === null ? -1 : visibleTokens.findIndex((entry) => entry.id === peekId);
  const peekPosition = peekIndex === -1 ? null : { index: peekIndex, total: visibleTokens.length };
  const hasPrevious = peekIndex > 0;
  const hasNext = peekIndex !== -1 && peekIndex < visibleTokens.length - 1;
  const stepPeek = (offset: -1 | 1): boolean => {
    const target = peekIndex === -1 ? undefined : visibleTokens[peekIndex + offset];
    if (target === undefined) return false;
    onPeekChange(target.id);
    return true;
  };
  stepPeekRef.current = stepPeek;

  const moveCard = async (move: BoardMove) => {
    await writeMove(
      { id: move.item.id, unsynced: move.item.unsynced === true, teamId },
      patchOf(move),
    );
    if (!draftMode) markQueued(move.item.id);
  };

  // The list rows: a status group's rows are memoized as a stable group array so search typing
  // does not recreate every `IssueRow` element.
  const listGroups = useMemo(
    () => listGroupsOf(rows.status === "ready" ? rows.groups : [], teamStatuses),
    [rows, teamStatuses],
  );
  const rowActionsRef = useRef(rowActionsOf);
  rowActionsRef.current = rowActionsOf;
  const actionsOfRow = useCallback((id: string) => rowActionsRef.current(id), []);
  const actionsOfCard = useCallback((item: { id: string }) => rowActionsRef.current(item.id), []);
  const checkedIds = selection.ids;
  const checkRow = canSelectHere ? selection.check : undefined;
  const checkBlocked = selection.blockedReason ?? undefined;
  const renderListRow = useCallback(
    (item: BoardItem) => (
      <IssueRowView
        item={item}
        selected={item.id === peekId}
        lease={leasesById.get(item.id) ?? null}
        openId={openId}
        openInNewTab={openInNewTabId}
        actionsOf={actionsOfRow}
        checked={checkedIds.has(item.id)}
        onCheck={checkRow}
        blockedReason={checkBlocked}
      />
    ),
    [leasesById, peekId, openId, openInNewTabId, actionsOfRow, checkedIds, checkRow, checkBlocked],
  );

  let body;
  if (warm === false) {
    body = <p {...stylex.props(styles.message)}>{t("noAccess")}</p>;
  } else if (found !== null || text.trim() !== "") {
    body = (
      <SearchResults
        found={found}
        ready={scopes?.ready ?? []}
        workspace={workspace}
        ctx={ctx}
        teamKeyOf={teamKeyOf}
        leasesById={leasesById}
        peekId={peekId}
        openId={focusIssueId}
        openInNewTab={openInNewTabId}
      />
    );
  } else if (ready !== true || teamIssues === undefined) {
    body = (
      <div aria-label={t("loading")} role="status" {...stylex.props(styles.skeletons)}>
        {[0, 1, 2, 3, 4].map((index) => (
          <Skeleton key={index} {...stylex.props(styles.skeleton)} />
        ))}
      </div>
    );
  } else if (rows.status === "syncing") {
    body = (
      <p role="status" {...stylex.props(styles.message)}>
        {t("syncing")}
      </p>
    );
  } else if (effectiveLayout === "calendar") {
    body = (
      <div {...stylex.props(styles.calendarHost)}>
        {moveError === null ? null : (
          <p role="alert" {...stylex.props(styles.moveError)}>
            {moveError}
          </p>
        )}
        <IssueCalendar
          {...calendar}
          sprints={teamSprints.calendarSprints}
          onOpenSprint={onOpenSprint}
          selectedId={peekId ?? undefined}
          moveBlock={(item) =>
            calendarMoveBlock({ canWrite: boardCanWrite, draftMode }, item, {
              readOnly: words.calendarReadOnly,
              draftMode: words.calendarDraftMode,
              draftCreate: words.draftCreate,
            })
          }
          onOpen={(item, event) => {
            if (item.draft) return;
            if (event !== undefined && (event.metaKey || event.ctrlKey))
              onOpenIssueInNewTab(item.id);
            else open(item.id);
          }}
          onAuxClick={(item, event) => {
            if (item.draft || event.button !== 1) return;
            event.preventDefault();
            onOpenIssueInNewTab(item.id);
          }}
        />
      </div>
    );
  } else if (effectiveLayout === "board") {
    body = (
      <div {...stylex.props(styles.boardHost)}>
        {moveError === null ? null : (
          <p role="alert" {...stylex.props(styles.moveError)}>
            {moveError}
          </p>
        )}
        <IssueBoard
          columns={boardData}
          ordering={boardOrdering}
          shortcutApp="desktop"
          shortcutOs={isMac() ? "mac" : "other"}
          shortcutsBlocked={peekId !== null}
          selectedId={peekId ?? undefined}
          moveBlock={(item) => boardMoveBlock({ canWrite: boardCanWrite, draftMode }, item, words)}
          onMove={moveCard}
          onRefuse={setMoveError}
          onAdd={canCreate ? (statusId) => openNewIssue({ statusId }) : undefined}
          cardActions={actionsOfCard}
          selection={
            canSelectHere
              ? { ids: selection.ids, toggle: (id) => selection.check(id, false) }
              : undefined
          }
          onVisibleChange={selection.setOrder}
          initialScrollLeft={scroll.get(tabId, teamId).left}
          onScrollLeft={(left) => scroll.set(tabId, teamId, { left })}
          onOpen={(item, event) => {
            if (item.draft) return;
            if (event !== undefined && (event.metaKey || event.ctrlKey))
              onOpenIssueInNewTab(item.id);
            else open(item.id);
          }}
          onAuxClick={(item, event) => {
            if (item.draft || event.button !== 1) return;
            event.preventDefault();
            onOpenIssueInNewTab(item.id);
          }}
        />
      </div>
    );
  } else if (shownGroups.length === 0) {
    body = <p {...stylex.props(styles.message)}>{emptyText}</p>;
  } else {
    body = (
      <div
        ref={listRef}
        role="region"
        aria-label={t("issueList")}
        onScroll={(event) => scroll.set(tabId, teamId, { top: event.currentTarget.scrollTop })}
        {...stylex.props(styles.scroll)}
      >
        <SharedIssueList
          groups={listGroups}
          onAdd={canCreate ? (statusId) => openNewIssue({ statusId }) : undefined}
          renderRow={renderListRow}
          selecting={selection.ids.size > 0}
          onVisibleChange={selection.setOrder}
        />
      </div>
    );
  }

  // The views bar waits for the workspace's warm scope, as it did before the shared layout.
  const showViews = warm !== false;
  return (
    <div {...stylex.props(styles.frame)}>
      <IssuesScreenLayout>
        <IssuesScreenLayout.Header
          teamName={teamName}
          teamKey={teamKey}
          tabs={
            showViews ? (
              <ViewTabs
                {...views.switcher}
                counts={tabCounts}
                addDisabled={!views.switcher.ready}
              />
            ) : undefined
          }
          actions={
            <>
              {draftAvailable ? (
                <DraftsToggle checked={draftMode} onChange={onDraftModeChange} />
              ) : null}
              <Button
                size="sm"
                disabled={!canCreate}
                onClick={() => openNewIssue({ assignToSelf: true })}
              >
                {t("newIssue")}
              </Button>
            </>
          }
        />
        <IssuesScreenLayout.Toolbar
          start={
            showViews && !views.newer ? (
              <>
                <FilterMenu {...views.filterMenu} />
                <ActiveFilterChips
                  groups={views.filterMenu.groups}
                  onChange={views.filterMenu.onChange}
                />
              </>
            ) : null
          }
          end={
            <>
              {showViews ? (
                <>
                  <ViewActions {...views.switcher} dirty={views.dirty} onReset={views.reset} />
                  <ScopeChip scope={views.scope} teamLabel={teamName} />
                  <LayoutToggle
                    value={effectiveLayout}
                    boardOffered={boardOffered}
                    onChange={onLayoutChange}
                  />
                  {views.newer ? null : <DisplayMenu {...views.displayMenu} />}
                </>
              ) : null}
              <div {...stylex.props(styles.search)}>
                <SearchField
                  value={text}
                  onChange={setText}
                  autoFocus={focusSearch}
                  onAutoFocused={onSearchFocused}
                />
              </div>
            </>
          }
        />
        <IssuesScreenLayout.Content
          onDismissPeek={() => onPeekChange(null)}
          peekIssueId={peek.shown ? peekId : null}
          focusIssueId={createdId}
          onIssueFocused={() => setCreatedId(null)}
          peek={
            // No selection, no peek: the layout keeps no space for an empty one.
            peek.shown ? (
              <IssuePeekPanel
                host={host}
                onClose={() => onPeekChange(null)}
                position={peekPosition}
                onPrevious={hasPrevious ? () => void stepPeek(-1) : undefined}
                onNext={hasNext ? () => void stepPeek(1) : undefined}
                onOpenIssue={(token) => {
                  const child = peek.children.find((entry) => entry.token === token);
                  if (child !== undefined) open(child.id);
                }}
              />
            ) : null
          }
        >
          {body}
          {bulk.bar}
          {draftAvailable ? (
            <DraftBar
              name={draft.changeset?.name ?? null}
              summary={ops.length > 0 ? draftSummaryOf(ops) : null}
              busy={draftBusy}
              disabledReason={draftBlockedReason}
              message={draftMessage}
              onDiscard={() => void runDraftAction(() => draft.discard(), t("draftDiscarded"))}
              onPublish={() => void runDraftAction(() => draft.publish(), t("draftPublished"))}
            />
          ) : null}
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <NewIssueDialog
        {...newIssueForm({
          statusId: newIssueStatusId,
          parent: newIssue.parent,
          initialAssigneeMemberId: newIssue.assignToSelf ? selfMemberId || null : null,
          initialValues:
            notePrefill === null
              ? undefined
              : {
                  title: notePrefill.title,
                  description: notePrefill.description,
                  priority: notePrefill.priority,
                },
          onOpenChange: (open) => {
            if (!open) setNotePrefill(null);
            setNewIssue((prev) => ({
              open,
              parent: open ? prev.parent : null,
              assignToSelf: open ? prev.assignToSelf : false,
            }));
            setNewIssueError(null);
          },
          onCreated: (issueId, asDraft) => {
            // A private draft has no peek to open.
            if (asDraft) return;
            open(issueId);
            setCreatedId(issueId);
          },
        })}
        open={newIssue.open}
      />
      {(() => {
        if (datePicker === null) return null;
        const row = (allIssues ?? []).find((entry) => entry.id === datePicker.issueId);
        const item =
          row === undefined || !isLive(row)
            ? null
            : withDraftedPatch(toItemView(row, workspace, ctx), mergeOps(updateOps, row.id), ctx);
        return (
          <IssueDueDatePicker
            issueId={datePicker.issueId}
            dueDate={item?.dueDate ?? null}
            startDate={item?.startDate ?? null}
            today={today}
            weekStartsOn={weekStartsOn}
            locale={uiLocale}
            onChange={(patch) => {
              if (item === null) return;
              void change(item, patch, toastFailed);
            }}
            onClose={() => setDatePicker(null)}
          />
        );
      })()}
      {propertyShortcutMenu}
    </div>
  );
}

function SearchResults({
  found,
  ready,
  workspace,
  ctx,
  teamKeyOf,
  leasesById,
  peekId,
  openId,
  openInNewTab,
}: {
  found: LocalRow[] | null;
  ready: string[];
  workspace: LocalRow | null;
  ctx: ReturnType<typeof lookups>;
  teamKeyOf: Map<string, string>;
  leasesById: ReadonlyMap<string, ReturnType<typeof leaseChipOf>>;
  peekId: string | null;
  openId(id: string): void;
  openInNewTab(id: string): void;
}) {
  const t = useTranslations("issuesScreen");
  if (!ready.some((scope) => scope.startsWith("team:"))) {
    return <p {...stylex.props(styles.message)}>{t("stillDownloading")}</p>;
  }
  if (found === null) return <p {...stylex.props(styles.message)}>{t("searching")}</p>;
  const results = found
    .filter((row) => isLive(row) && ready.includes(row.scopeKey))
    .map((row) => ({ row, item: toItemView(row, workspace, ctx) }));
  if (results.length === 0) return <p {...stylex.props(styles.message)}>{t("noMatch")}</p>;
  return (
    <ul aria-label={t("searchResults")} {...stylex.props(styles.plain, styles.scroll)}>
      {results.map(({ row, item }) => (
        <li key={row.id} {...stylex.props(styles.result)}>
          <span {...stylex.props(styles.resultKey)}>
            {teamKeyOf.get(item.teamId) ?? row.scopeKey.replace("team:", "")}
          </span>
          <div {...stylex.props(styles.resultRow)}>
            <IssueRowView
              item={item}
              selected={item.id === peekId}
              lease={leasesById.get(item.id) ?? null}
              openId={openId}
              openInNewTab={openInNewTab}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
