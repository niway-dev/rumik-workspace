import * as stylex from "@stylexjs/stylex";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslations } from "@rumik/i18n";
import { matchSingleKeyShortcut } from "@rumik/domain/shortcuts";
import { compareSortKeys } from "@rumik/domain/sync";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import type { LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import { calendarDropPatch, isTeamOnlyFilter } from "@rumik/domain/views";
import {
  buildBoard,
  copyIssueBranch,
  createIssueWrites,
  listGroupsOf,
  type BoardItem,
  viewCountsOf,
  DraftActionError,
  draftSummary,
  firstTrashFailure,
  isCopyBranchShortcut,
  leasesByIssue,
  mergeOps,
  openTokenOf,
  toProjectRow,
  type ProjectRow,
  publishFailureCopy,
  useAutoStartOnBranchCopy,
  useReplicaRows,
  useReplicaScopes,
  useQueuedMoves,
  useScopeReady,
  useStableItems,
  useStableMap,
  useSyncEngine,
  useIsSyncOffline,
  useSyncPendingCount,
  type DraftOp,
  currentSprint,
  useTeamSprints,
  useTeamViews,
  useWarmScope,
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
  IssueList as SharedIssueList,
  IssueRow,
  IssuesScreenLayout,
  LayoutToggle,
  NewIssueDialog,
  DatePicker,
  ScopeChip,
  useCommandHandler,
  isDialogOpen,
  isOverlayOpen,
  isPlainEscape,
  Skeleton,
  useSheetPresence,
  ViewActions,
  ViewTabs,
  patchOf,
  toastDone,
  toastFailed,
  toastRemoved,
  toastUndoFailed,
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
  parseIsoDay,
  type BoardMove,
  type NewIssueParent,
  type NewIssueValues,
  type WeekDay,
  type SubIssue,
  useUiCopy,
  useUiLocale,
  useBulkIssues,
  useIssueSelection,
  type IssueSelection,
} from "@rumik/web-ui";
import { isMac } from "@/features/tabs/native-window";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useImageUpload } from "./use-issue-images";
import type { TabScroll } from "@/features/tabs/desktop-tabs-provider";
import { IssuePeek, type IssuePatch } from "./issue-peek";
import { issueActionLabels, issueActionReasons } from "./issue-action-rules";
import { issueLinkOf } from "./issue-link";
import { useDesktopCreatableProjectAndLabel } from "./use-creatable-project-label";
import { UnavailablePeek } from "./unavailable-peek";
import { useDesktopDraft } from "./use-desktop-draft";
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
  lookups,
  orderStatuses,
  toIssueLike,
  leaseChipOf,
  toItemView,
  toLabelRows,
  toMemberRows,
  toStatusView,
  warmTeamsOf,
  withDraftedPatch,
  type ItemView,
} from "./replica-view";
import { useErrorMessage } from "@rumik/i18n/ui";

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

type Say = { done(message: string): void; failed(message: string): void };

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

/** Stable empty draft ops: a screen without a draft must not re-run its board memo on every render. */
const EMPTY_OPS: DraftOp[] = [];

/** The private-draft state every tab shares. */
export type DraftState = {
  mode: boolean;
  busy: boolean;
  message: { text: string; kind: "info" | "error" } | null;
  setMode(mode: boolean): void;
  setBusy(busy: boolean): void;
  setMessage(message: { text: string; kind: "info" | "error" } | null): void;
};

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
  peekMotion: { display: "flex", flex: "1 1 0", minWidth: 0 },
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

/** The row's position among its siblings; the same order the server keeps. */
function sortKeyOf(row: LocalRow): string {
  return typeof row.data.sortKey === "string" ? row.data.sortKey : "";
}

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
  workspace,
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
  workspace: LocalRow | null;
  /**
   * Workspace-wide, owned by the shell: switching tabs must never turn a member's private edits
   * into live writes, nor re-enable Publish while an earlier one is still running.
   */
  draftState: DraftState;
  /** The new-tab shortcut opened this tab: the header search takes focus (once). */
  focusSearch?: boolean;
  onSearchFocused?: () => void;
}) {
  const errorMessage = useErrorMessage();
  const { mode: draftMode, busy: draftBusy, message: draftMessage } = draftState;
  const {
    setMode: onDraftModeChange,
    setBusy: setDraftBusy,
    setMessage: setDraftMessage,
  } = draftState;
  const scopeKey = `team:${teamId}`;
  const { engine, store } = useSyncEngine();
  const client = useConvexClient();
  const warm = useWarmScope(scopeKey);
  const ready = useScopeReady(scopeKey);
  const scopes = useReplicaScopes();
  const teams = useReplicaRows("teams");
  const members = useReplicaRows("members");
  const labels = useReplicaRows("labels");
  const projectRows = useReplicaRows("projects");
  const statusRows = useReplicaRows("statuses");
  const teamIssues = useReplicaRows("issues", { scopeKey });
  const allIssues = useReplicaRows("issues");
  // Every warm scope's lease rows: search results and the peek can show another team's issue.
  const leaseRows = useReplicaRows("issueLeases");

  const [text, setText] = useState("");
  const tPeek = useTranslations("issuePeek");
  const [writeError, setWriteError] = useState<string | null>(null);
  // A failed edit, archive or move belongs to the issue it happened on, not to the next peek.
  useEffect(() => setWriteError(null), [peekId]);
  // The unsaved description of the last peek that unmounted, keyed by issue. It is shown (read-only)
  // only when the peeked issue then disappeared; a normal close changes `peekId` and ignores it.
  const [leftDraft, setLeftDraft] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [newIssue, setNewIssue] = useState<{
    open: boolean;
    error: string | null;
    parent: NewIssueParent | null;
  }>({ open: false, error: null, parent: null });
  const [datePicker, setDatePicker] = useState<{ issueId: string; anchor: Element | null } | null>(
    null,
  );
  // The status a board column or list section asked for with its `+`; `null` takes the team's default.
  const [newIssueStatusId, setNewIssueStatusId] = useState<string | null>(null);
  // The issue just created: it takes focus once the view shows it.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const found = useIssueSearch(text);
  const online = !useIsSyncOffline();
  const draft = useDesktopDraft(workspace?.id ?? null);
  const uploadImage = useImageUpload(workspace?.id ?? null, teamId);
  const imageUploads = useMemo(
    () => ({ upload: uploadImage, offline: !online }),
    [uploadImage, online],
  );
  const draftAvailable = workspace !== null && draft.userScope !== null;
  const ops = draft.changeset?.ops ?? EMPTY_OPS;
  const updateOps = useMemo(() => ops.filter((op) => op.opType === "update"), [ops]);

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

  // Opening the peek leaves focus on the card or row, so its own Escape handler never hears the
  // key. One `document` listener for the screen's life: see `isOverlayOpen`.
  const closePeekRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !isPlainEscape(event) ||
        isTyping(event.target) ||
        inOverlay(event.target) ||
        isDialogOpen(document) ||
        isOverlayOpen(document)
      ) {
        return;
      }
      closePeekRef.current?.();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, []);

  const t = useTranslations("issuesScreen");
  const tComments = useTranslations("comments");
  const uiIssues = useUiCopy().issues;
  const { card: cardCopy, writes: words, bulk: bulkCopy } = uiIssues;
  const uiLocale = useUiLocale();
  const writeRefusals = {
    "no-workspace": words.noWorkspace,
    "no-member": words.noMember,
    "missing-issue": words.missingIssue,
    unsynced: words.syncing,
  };
  const draftErrorText = (error: DraftActionError) =>
    error.reason === undefined
      ? error.message
      : { noDraft: words.noDraft, offline: words.draftOffline, syncing: words.draftSyncing }[
          error.reason
        ];
  const unknownStatus = t("unknownStatus");
  const formerMember = tComments("formerMember");
  const ctx = useMemo(
    () =>
      lookups({
        words: { unknownStatus, formerMember },
        statuses: statusRows ?? [],
        labels: labels ?? [],
        members: members ?? [],
        projects: projectRows ?? [],
      }),
    [statusRows, labels, members, projectRows, unknownStatus, formerMember],
  );
  const teamStatuses = useMemo(
    () =>
      (statusRows ?? [])
        .filter((row) => row.scopeKey === scopeKey && isLive(row))
        .map(toStatusView),
    [statusRows, scopeKey],
  );
  const orderedStatuses = useMemo(() => orderStatuses(teamStatuses), [teamStatuses]);
  const teamLabels = useMemo(
    () =>
      toLabelRows(
        (labels ?? []).filter(
          (row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === scopeKey),
        ),
      ),
    [labels, scopeKey],
  );
  const teamRow = (teams ?? []).find((row) => row.id === teamId);
  const teamDefaultStatusId =
    typeof teamRow?.data.defaultStatusId === "string" ? teamRow.data.defaultStatusId : null;
  // The team's own and the workspace's projects: the board's project chips, and the filter bar's choices.
  const projects = useMemo(
    () =>
      (projectRows ?? [])
        .filter((row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === scopeKey))
        .map(toProjectRow),
    [projectRows, scopeKey],
  );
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
  // The team's own labels and projects, with the workspace's: what the filter bar can offer.
  const labelRows = useMemo(
    () =>
      toLabelRows(
        (labels ?? []).filter((row) => row.scopeKey === "ws" || row.scopeKey === scopeKey),
      ),
    [labels, scopeKey],
  );
  const memberRows = useMemo(() => toMemberRows(members ?? []), [members]);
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

  const teamKeyOf = useMemo(
    () => new Map((teams ?? []).map((team) => [team.id, String(team.data.key ?? "")] as const)),
    [teams],
  );

  // The chip ticks on its own, but the set of live leases is recomputed with the replica rows.
  const leases = useMemo(() => leasesByIssue(leaseRows ?? [], Date.now()), [leaseRows]);
  // A chip that did not change keeps its object: one lease change re-renders only its row.
  const chips = useMemo(
    () => new Map([...leases].map(([id, lease]) => [id, leaseChipOf(lease)] as const)),
    [leases],
  );
  const leasesById = useStableMap(chips);
  const openRef = useRef(onPeekChange);
  openRef.current = onPeekChange;
  const openId = useCallback((id: string) => openRef.current(id), []);
  const newTabRef = useRef(onOpenIssueInNewTab);
  newTabRef.current = onOpenIssueInNewTab;
  const openInNewTabId = useCallback((id: string) => newTabRef.current(id), []);
  const focusRef = useRef(onFocusIssue);
  focusRef.current = onFocusIssue;
  const focusIssueId = useCallback((id: string) => focusRef.current(id), []);

  // The peek can open a search result of another team, so it resolves against every issue.
  const peekRow = peekId === null ? undefined : (allIssues ?? []).find((row) => row.id === peekId);
  const livePeekItem: ItemView | null =
    peekRow !== undefined && isLive(peekRow) && scopeIsWarm(scopes, peekRow.scopeKey)
      ? toItemView(peekRow, workspace, ctx)
      : null;
  const peekEdited =
    livePeekItem !== null && updateOps.some((op) => op.targetId === livePeekItem.id);
  const peekItem =
    livePeekItem !== null && peekEdited
      ? withDraftedPatch(livePeekItem, mergeOps(updateOps, livePeekItem.id), ctx)
      : livePeekItem;
  // The peek is open for an issue, or for the unsaved text of one that went away.
  const peekShown =
    peekItem !== null || (peekId !== null && leftDraft !== null && leftDraft.id === peekId);
  // The unsaved text of a gone issue exists nowhere else: an Escape from outside must not drop it.
  const showsLeftText = peekItem === null && peekId !== null && leftDraft?.id === peekId;
  closePeekRef.current = peekId === null || showsLeftText ? null : () => onPeekChange(null);
  // It slides in from the right edge when it opens. Closing unmounts it at once: the screen no
  // longer has the issue to keep showing while it would slide out.
  const peekPresence = useSheetPresence(peekShown, "panel-right");
  const statusesOf = useCallback(
    (scope: string) =>
      orderStatuses(
        (statusRows ?? []).filter((row) => row.scopeKey === scope && isLive(row)).map(toStatusView),
      ),
    [statusRows],
  );
  const peekStatuses = useMemo(
    () => (peekRow === undefined ? [] : statusesOf(peekRow.scopeKey)),
    [statusesOf, peekRow],
  );

  // The peeked issue's own team scope, with the workspace's: the catalogs it can pick from.
  const peekScopeKey = peekRow?.scopeKey ?? null;
  // Inactive members stay in the list so comments and an existing assignee still show their name;
  // the pickers and @mentions filter on `status`.
  const peekMembers = useMemo(
    () =>
      toMemberRows(members ?? []).map(({ memberId, displayName, status }) => ({
        memberId,
        displayName,
        status,
      })),
    [members],
  );
  const peekLabels = useMemo(
    () =>
      (labels ?? [])
        .filter((row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === peekScopeKey))
        .map((row) => ({
          id: row.id,
          name: String(row.data.name ?? row.id),
          color: String(row.data.color ?? ""),
        })),
    [labels, peekScopeKey],
  );
  const peekProjects = useMemo(
    () =>
      (projectRows ?? [])
        .filter((row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === peekScopeKey))
        .map(toProjectRow),
    [projectRows, peekScopeKey],
  );

  // The projects and labels this screen created. The peek lists them until the replica holds their
  // rows: otherwise the peek's own fallback shows the new value as an archived one.
  const [createdHere, setCreatedHere] = useState<{
    projects: ProjectRow[];
    labels: { id: string; name: string; color: string }[];
  }>({ projects: [], labels: [] });
  // The creates the peek and the dialog offer: they run in this team's scope, as the web's do.
  const creatable = useDesktopCreatableProjectAndLabel({
    workspaceId: workspace?.id ?? null,
    teamId,
    labelCount: peekLabels.length,
    onCreated: (row) =>
      setCreatedHere((prev) =>
        row.kind === "project"
          ? { ...prev, projects: [...prev.projects, { id: row.id, name: row.name }] }
          : {
              ...prev,
              labels: [...prev.labels, { id: row.id, name: row.name, color: row.color ?? "" }],
            },
      ),
  });
  const peekProjectsShown = withCreated(peekProjects, createdHere.projects, projectRows ?? []);
  // The team's sprints for the peek's Sprint row: open ones are choosable, closed ones only read.
  const teamSprints = useTeamSprints(teamId);
  const peekSprints = useMemo(
    () => teamSprints.sprints.map(({ id, label, open }) => ({ id, label, open })),
    [teamSprints.sprints],
  );
  // The sprint the New issue dialog starts in: the team's active one, when there is one.
  const newIssueSprint = useMemo(() => {
    const current = currentSprint(teamSprints.sprints);
    return current === undefined ? null : { id: current.id, label: current.label };
  }, [teamSprints.sprints]);
  const peekLabelsShown = withCreated(peekLabels, createdHere.labels, labels ?? []);

  const workspaceSlug = typeof workspace?.data.slug === "string" ? workspace.data.slug : null;

  // The children of the peeked issue, joined with their statuses. A child in another team is not
  // among the rows this screen reads, so it is not listed (the web does the same).
  const peekChildren: SubIssue[] =
    peekItem === null
      ? []
      : (teamIssues ?? [])
          .filter((row) => isLive(row) && row.data.parentIssueId === peekItem.id)
          .sort((a, b) => compareSortKeys(sortKeyOf(a), sortKeyOf(b)))
          .map((row) => {
            const child = withDraftedPatch(
              toItemView(row, workspace, ctx),
              mergeOps(updateOps, row.id),
              ctx,
            );
            const status = teamStatuses.find((entry) => entry.id === child.statusId);
            return {
              id: child.id,
              token: openTokenOf(child),
              key: child.unsynced || child.issueKey === null ? cardCopy.unsynced : child.issueKey,
              title: child.title,
              statusName: status?.name ?? "",
              statusCategory: status?.category ?? "unstarted",
              specReview: status?.name === "Spec Review",
            };
          });

  const linkOf = (item: ItemView) =>
    issueLinkOf({
      webUrl,
      slug: workspaceSlug,
      teamKey: teamKeyOf.get(item.teamId) ?? "",
      token: openTokenOf(item),
    });
  const peekLink = peekItem === null ? null : linkOf(peekItem);
  const copyText = async (
    text: string,
    done: string,
    failed: string,
    say: { done(message: string): void; failed(message: string): void },
  ) => {
    try {
      await navigator.clipboard.writeText(text);
      say.done(done);
    } catch {
      say.failed(failed);
    }
  };
  const inPeek = { done: setNotice, failed: setNotice };
  const inToast = { done: toastDone, failed: toastFailed };
  const copyLink = async (link: string | null, say: Say) => {
    if (link !== null) await copyText(link, t("linkCopied"), t("linkCopyFailed"), say);
  };

  const writes = createIssueWrites({
    engine,
    store,
    draft,
    server: {
      moveIssue: (args) => client.mutation(api.issues.moveIssue, args),
    },
    workspaceId: workspace?.id ?? null,
    teamId,
    scopeKey,
    defaultStatusId: teamDefaultStatusId,
    statusRows: statusRows ?? [],
    memberId: "",
    newId: newLogicalId,
  });

  const change = async (
    item: Pick<ItemView, "id" | "unsynced" | "teamId">,
    patch: IssuePatch,
    failed: (message: string) => void = setWriteError,
  ): Promise<boolean> => {
    setWriteError(null);
    const result = draftMode
      ? await writes.updateDraft(item, patch)
      : await writes.update(item, patch);
    if (result.ok) return true;
    if (result.reason === "failed") {
      failed(
        result.error instanceof DraftActionError ? draftErrorText(result.error) : t("saveFailed"),
      );
    } else {
      failed(writeRefusals[result.reason]);
    }
    return false;
  };

  // The same `formatBranchName` as the web, CLI and MCP. An unsynced issue has no key, so no branch yet.
  // Only a warm team's issue opens in the peek, so the member can always write it.
  const copyBranch = async (item: ItemView | null, say: Say) => {
    if (item === null || item.issueKey === null) return;
    const template = workspace?.data.branchNameTemplate;
    try {
      const result = await copyIssueBranch({
        key: item.issueKey,
        title: item.title,
        labelNames: item.labels.map((label) => label.name),
        teamKey: teamKeyOf.get(item.teamId) ?? "",
        template: typeof template === "string" ? template : null,
        statusCategory: item.statusCategory,
        statuses: statusesOf(`team:${item.teamId}`),
        autoStart,
        // An edit in draft mode goes to the private draft, not live: starting is not one of them.
        canWrite: workspace !== null && !draftMode,
        start: async (statusId) => {
          const result = await writes.update(item, { statusId });
          if (!result.ok) {
            throw result.reason === "failed"
              ? result.error
              : new Error(writeRefusals[result.reason]);
          }
        },
      });
      say.done(
        result.startError !== undefined
          ? t("copiedStartFailed", { name: result.name })
          : result.started
            ? t("copiedStarted", { name: result.name })
            : t("copied", { name: result.name }),
      );
    } catch {
      say.failed(t("branchCopyFailed"));
    }
  };
  // `Cmd/Ctrl+Shift+.`; the listener lives for the screen's life and reads the latest closure.
  const copyBranchRef = useRef(copyBranch);
  copyBranchRef.current = copyBranch;
  const peekItemRef = useRef(peekItem);
  peekItemRef.current = peekItem;
  const inPeekRef = useRef(inPeek);
  inPeekRef.current = inPeek;
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isDialogOpen(document) || !isCopyBranchShortcut(event)) {
        return;
      }
      if ((peekItemRef.current?.issueKey ?? null) === null) return;
      event.preventDefault();
      void copyBranchRef.current(peekItemRef.current, inPeekRef.current);
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  // Archive goes through the outbox like any write; its optimistic `archivedAt` drops the row
  // from the live board. Move is a live mutation (the server re-checks both teams). Either one
  // closes the peek once it succeeds; a failed move leaves it open with the error.
  const moveTargetsFrom = useCallback(
    (ownTeamId: string | undefined) =>
      warmTeamsOf(teams, scopes?.warm)
        .filter((row) => row.id !== ownTeamId)
        .map((row) => ({
          id: row.id,
          name: String(row.data.name ?? row.id),
          key: String(row.data.key ?? ""),
        })),
    [teams, scopes],
  );
  const moveTargets = useMemo(
    () => moveTargetsFrom(peekItem?.teamId),
    [moveTargetsFrom, peekItem?.teamId],
  );
  // Close only the peek the action came from: docs/features/issues.md (Delete and Undo).
  const currentPeekRef = useRef(peekId);
  currentPeekRef.current = peekId;
  const closePeekOf = (id: string) => {
    if (currentPeekRef.current === id) onPeekChange(null);
  };

  // Archive and Delete are both reversible, so neither asks first: the toast offers Undo.
  const removeIssue = async (
    item: ItemView | null,
    action: "archive" | "delete",
    failed: (message: string) => void,
  ) => {
    if (item === null || workspace === null) return;
    setWriteError(null);
    const { id } = item;
    const title = item.title || tPeek("removed.untitled");
    const result =
      action === "archive"
        ? await writes.archive(item)
        : firstTrashFailure(await writes.deleteIssues([id]));
    if (!result.ok) {
      if (result.reason === "failed") failed(errorMessage(result.error));
      else if (result.reason === "missing-issue") failed(writeRefusals[result.reason]);
      return;
    }
    closePeekOf(id);
    const trash = { onOpenTrash, trashLabel: tPeek("removed.openTrash") };
    // The issue's peek is closed by now: the Undo speaks through toasts, not the screen's error line.
    const undo = async () => {
      const restored = firstTrashFailure(await writes.restoreIssues([id]));
      if (restored.ok) return;
      const reason =
        restored.reason === "failed"
          ? errorMessage(restored.error)
          : writeRefusals[restored.reason];
      toastUndoFailed({ ...trash, message: tPeek("removed.undoFailed", { title, reason }) });
    };
    toastRemoved({
      ...trash,
      message: tPeek(action === "archive" ? "removed.archived" : "removed.trashed", { title }),
      undoLabel: tPeek("removed.undo"),
      onUndo: () => void undo(),
    });
  };
  const moveIssue = async (
    item: ItemView | null,
    toTeamId: string,
    failed: (message: string) => void,
  ) => {
    if (item === null || workspace === null) return;
    setWriteError(null);
    const result = await writes.move(item, toTeamId);
    if (!result.ok) {
      if (result.reason === "failed") failed(errorMessage(result.error));
      return;
    }
    closePeekOf(item.id);
  };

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
    members: peekMembers.map(({ memberId, displayName, status }) => ({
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
          options: peekAssigneeOptions(peekMembers, view?.assigneeMemberId ?? null, uiIssues.peek),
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
            setDatePicker({ issueId: item.id, anchor: rowElementOf(item.id) });
          },
        },
      },
      propertiesBlock: reasons.properties,
      onCreateSubIssue: () => {
        if (item === null || item.issueKey === null || createSubIssueReason !== null) return;
        setNewIssueStatusId(null);
        setNewIssue({
          open: true,
          error: null,
          parent: { id: item.id, key: item.issueKey, title: item.title },
        });
      },
      createSubIssueDisabled: createSubIssueReason !== null,
      createSubIssueDisabledReason: createSubIssueReason,
      labels: issueActionLabels(tPeek),
      selection: bulk.menuOf(issueId) ?? undefined,
    };
  };

  const team = teamRow;
  const teamName = typeof team?.data.name === "string" ? team.data.name : t("team");

  // A create needs the workspace id, the team's statuses and a warm scope: the server would
  // reject a blank status, and a team the member lost has no scope to write to.
  const newIssueStatuses = useMemo(() => orderStatuses(teamStatuses), [teamStatuses]);
  const canCreate = workspace !== null && warm !== false && newIssueStatuses.length > 0;
  const draftSummaryOf = (list: typeof ops) => {
    const summary = draftSummary(list);
    return {
      ...summary,
      text: words.draftSummary({
        changes: words.draftChanges({ count: summary.total }),
        created: summary.created,
        edited: summary.edited,
      }),
    };
  };
  const openNewIssue = (statusId?: string) => {
    if (!canCreate) return;
    setNewIssueStatusId(statusId ?? null);
    setNewIssue({ open: true, error: null, parent: null });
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
      setNewIssue({ open: true, error: null, parent: null });
    };
    take();
    return onTicketPrefill(take);
  }, [canCreate, teamId]);
  useCommandHandler("new-issue", openNewIssue, canCreate);
  const defaultStatusId = teamDefaultStatusId;
  const initialStatusId =
    newIssueStatuses.find((status) => status.id === defaultStatusId)?.id ??
    newIssueStatuses.find((status) => status.category === "unstarted")?.id ??
    newIssueStatuses[0]?.id ??
    "";
  const dialogLabels = useMemo(
    () =>
      (labels ?? [])
        .filter((row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === scopeKey))
        .map((row) => ({ id: row.id, name: String(row.data.name ?? row.id) })),
    [labels, scopeKey],
  );
  const dialogMembers = useMemo(
    () =>
      (members ?? []).map((row) => ({
        memberId: row.id,
        displayName: String(row.data.displayName ?? row.id),
        status: String(row.data.status ?? ""),
      })),
    [members],
  );

  const submitNewIssue = async (values: NewIssueValues, asDraft: boolean) => {
    setNewIssue((prev) => ({ ...prev, error: null }));
    const result = asDraft ? await writes.createDraft(values) : await writes.create(values);
    if (!result.ok) {
      const message = asDraft ? t("draftAddFailed") : t("createFailed");
      setNewIssue((prev) => ({ ...prev, error: message }));
      throw result.reason === "failed" ? result.error : new Error(message);
    }
  };
  const open = (id: string) => onPeekChange(id);

  // The list scrolls vertically and the board horizontally; each keeps its own axis of the tab's
  // remembered position, restored when the region mounts (the tab was shown again).
  const listRef = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) element.scrollTop = scroll.get(tabId, teamId).top;
    },
    [scroll, tabId, teamId],
  );

  // Publish and Discard are live mutations: the server re-checks every op, so they never queue.
  const pendingSyncs = useSyncPendingCount();
  const draftBlockedReason = !online
    ? words.draftOffline
    : pendingSyncs > 0
      ? t("changesSyncing")
      : null;
  const runDraftAction = async (action: () => Promise<unknown>, done: string) => {
    setDraftBusy(true);
    setDraftMessage(null);
    try {
      await action();
      setDraftMessage({ text: done, kind: "info" });
    } catch (error) {
      setDraftMessage({
        text: publishFailureCopy(
          errorData(error),
          error instanceof DraftActionError ? draftErrorText(error) : errorMessage(error),
          {
            reasons: {
              stale: words.publishStale,
              unknownBase: words.publishStale,
              exists: words.publishExists,
              empty: words.publishEmpty,
              discarded: words.publishDiscarded,
              published: words.publishPublished,
            },
            change: (seq) => words.publishChange({ seq }),
          },
        ),
        kind: "error",
      });
    } finally {
      setDraftBusy(false);
    }
  };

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
          lease: leaseChipOf(leases.get(item.id)),
          queued: queuedIds.has(item.id),
        })),
      })),
    [cards, teamStatuses, rows, leases, queuedIds],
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
    () => listGroupsOf(rows.status === "ready" ? rows.groups : []),
    [rows],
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
          selectedId={peekId ?? undefined}
          moveBlock={(item) => boardMoveBlock({ canWrite: boardCanWrite, draftMode }, item, words)}
          onMove={moveCard}
          onRefuse={setMoveError}
          onAdd={canCreate ? (statusId) => openNewIssue(statusId) : undefined}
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
          onAdd={canCreate ? (statusId) => openNewIssue(statusId) : undefined}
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
          teamKey={typeof team?.data.key === "string" ? team.data.key : ""}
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
              <Button size="sm" disabled={!canCreate} onClick={() => openNewIssue()}>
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
          peekIssueId={peekShown ? peekId : null}
          focusIssueId={createdId}
          onIssueFocused={() => setCreatedId(null)}
          peek={
            // No selection, no peek: the layout keeps no space for an empty one.
            peekShown ? (
              <div {...stylex.props(styles.peekMotion, ...peekPresence.motion)}>
                {peekItem === null && peekId !== null && leftDraft?.id === peekId ? (
                  <UnavailablePeek text={leftDraft.text} onClose={() => onPeekChange(null)} />
                ) : null}
                {peekItem === null ? null : (
                  <IssuePeek
                    key={peekItem.id}
                    workspaceId={workspace?.id ?? null}
                    item={peekItem}
                    lease={leaseChipOf(leases.get(peekItem.id))}
                    statuses={peekStatuses}
                    members={peekMembers}
                    labels={peekLabelsShown}
                    projects={peekProjectsShown}
                    sprints={peekSprints}
                    onChange={(patch) => change(peekItem, patch)}
                    onCopyBranch={() => void copyBranch(peekItem, inPeek)}
                    moveTargets={moveTargets}
                    onArchive={() => void removeIssue(peekItem, "archive", setWriteError)}
                    onDelete={() => void removeIssue(peekItem, "delete", setWriteError)}
                    onMove={(toTeamId) => void moveIssue(peekItem, toTeamId, setWriteError)}
                    autoStart={autoStart}
                    onAutoStartChange={setAutoStart}
                    notice={notice}
                    onClose={() => onPeekChange(null)}
                    onDescriptionLeave={(text) =>
                      setLeftDraft(text === null ? null : { id: peekItem.id, text })
                    }
                    error={writeError}
                    edited={peekEdited}
                    draftMode={draftMode}
                    position={peekPosition}
                    onPrevious={hasPrevious ? () => void stepPeek(-1) : undefined}
                    onNext={hasNext ? () => void stepPeek(1) : undefined}
                    subIssues={peekChildren}
                    onOpenIssue={(token) => {
                      const child = peekChildren.find((entry) => entry.token === token);
                      if (child !== undefined) open(child.id);
                    }}
                    onCopyLink={
                      peekLink === null ? undefined : () => void copyLink(peekLink, inPeek)
                    }
                    onCreateProject={workspace === null ? undefined : creatable.onCreateProject}
                    onCreateLabel={workspace === null ? undefined : creatable.onCreateLabel}
                  />
                )}
              </div>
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
        draftMode={draftAvailable ? draftMode : undefined}
        open={newIssue.open}
        onOpenChange={(open) => {
          if (!open) setNotePrefill(null);
          setNewIssue((prev) => ({
            open,
            error: null,
            parent: open ? prev.parent : null,
          }));
        }}
        {...(notePrefill === null
          ? {}
          : {
              initialValues: {
                title: notePrefill.title,
                description: notePrefill.description,
                priority: notePrefill.priority,
              },
            })}
        teamName={teamName}
        {...(newIssue.parent === null ? {} : { parent: newIssue.parent })}
        {...(newIssueSprint === null ? {} : { sprint: newIssueSprint })}
        {...(typeof team?.data.key === "string" ? { teamKey: team.data.key } : {})}
        statuses={newIssueStatuses}
        initialStatusId={newIssueStatusId ?? initialStatusId}
        labels={dialogLabels}
        members={dialogMembers}
        projects={projects}
        // A create is a live write: the dialog offers none while offline.
        onCreateProject={online && workspace !== null ? creatable.onCreateProject : undefined}
        onCreateLabel={online && workspace !== null ? creatable.onCreateLabel : undefined}
        error={newIssue.error}
        newId={newLogicalId}
        imageUploads={imageUploads}
        onSubmit={submitNewIssue}
        onCreated={(issueId, asDraft) => {
          // A private draft has no peek to open.
          if (asDraft) return;
          open(issueId);
          setCreatedId(issueId);
        }}
      />
      {(() => {
        if (datePicker === null) return null;
        const row = (allIssues ?? []).find((entry) => entry.id === datePicker.issueId);
        if (row === undefined || !isLive(row)) return null;
        const item = withDraftedPatch(
          toItemView(row, workspace, ctx),
          mergeOps(updateOps, row.id),
          ctx,
        );
        const todayDate = parseIsoDay(today);
        if (todayDate === null) return null;
        return (
          <DatePicker
            key={datePicker.issueId}
            open
            hideTrigger
            anchor={datePicker.anchor}
            label={uiIssues.dates.dueDate}
            value={item.dueDate}
            locale={uiLocale}
            weekStartsOn={weekDayOf(weekStartsOn)}
            today={todayDate}
            onChange={(next) => {
              const patch =
                next === null
                  ? { dueDate: null }
                  : calendarDropPatch({ dueDate: item.dueDate, startDate: item.startDate }, next);
              void change(item, patch, toastFailed);
            }}
            onOpenChange={(open) => {
              if (open) return;
              setDatePicker(null);
              focusRow(datePicker.issueId);
            }}
          />
        );
      })()}
    </div>
  );
}

/**
 * The shown rows, then the rows this screen created that the replica does not hold yet. `held` is
 * every row the replica holds, archived ones included: an archived row is held, so it is not
 * added back.
 */
function withCreated<T extends { id: string }>(
  shown: T[],
  created: T[],
  held: readonly { id: string }[],
): T[] {
  const known = new Set(held.map((row) => row.id));
  return [...shown, ...created.filter((row) => !known.has(row.id))];
}

function scopeIsWarm(scopes: { warm: string[] } | undefined, scopeKey: string): boolean {
  return scopes === undefined || scopes.warm.includes(scopeKey);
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
