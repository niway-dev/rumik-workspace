import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { useErrorMessage } from "@rumik/i18n/ui";
import { compareSortKeys } from "@rumik/domain/sync";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import type { LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import {
  copyIssueBranch,
  createIssueWrites,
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
  useScopeReady,
  useStableMap,
  useSyncEngine,
  useIsSyncOffline,
  useSyncPendingCount,
  type DraftOp,
  currentSprint,
  useTeamSprints,
  useWarmScope,
} from "@rumik/sync-react";
import {
  toastDone,
  toastFailed,
  toastRemoved,
  toastUndoFailed,
  type NewIssueDialogProps,
  type NewIssueParent,
  type NewIssueValues,
  type SubIssue,
  type NewIssueInitialValues,
  isDialogOpen,
  isOverlayOpen,
  isPlainEscape,
  useSheetPresence,
  useUiCopy,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useImageUpload } from "./use-issue-images";
import { issueLinkOf } from "./issue-link";
import { useDesktopCreatableProjectAndLabel } from "./use-creatable-project-label";
import { useDesktopDraft } from "./use-desktop-draft";
import {
  isLive,
  leaseChipOf,
  lookups,
  orderStatuses,
  toItemView,
  toLabelRows,
  toMemberRows,
  toStatusView,
  warmTeamsOf,
  withDraftedPatch,
  type ItemView,
} from "./replica-view";
import type { IssuePatch } from "./issue-peek";

/** The private-draft state every tab shares. */
export type DraftState = {
  mode: boolean;
  busy: boolean;
  message: { text: string; kind: "info" | "error" } | null;
  setMode(mode: boolean): void;
  setBusy(busy: boolean): void;
  setMessage(message: { text: string; kind: "info" | "error" } | null): void;
};

/** Stable empty draft ops: a screen without a draft must not re-run its board memo on every render. */
const EMPTY_OPS: DraftOp[] = [];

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

export type IssueOverlayHostOptions = {
  /** The workspace-wide draft mode; omitted gives the overlay its own. */
  draftState?: DraftState;
  /** The issue the caller is showing in its peek, if one. */
  peekId?: string | null;
  /** Closes the caller's peek when an archive, move or Escape closes it. */
  onClosePeek?: () => void;
  /** Opens the desktop Trash from a delete or archive toast. */
  onOpenTrash?: () => void;
  /** The web app's origin, for the peek's copy-link action. */
  webUrl?: string;
};

/**
 * What the desktop team screen and `IssueOverlays` both need for one team: the replica rows,
 * derived catalogs, private-draft wiring, issue writes, copy/move/archive/delete, uploads and the
 * opened peek's own state. The screen keeps its layout, views, selection and search; everything
 * an issue overlay does comes from here, so there is only one copy.
 */
export function useIssueOverlayHost(teamId: string, options: IssueOverlayHostOptions = {}) {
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
  const workspaceRows = useReplicaRows("workspaces");
  const workspace = workspaceRows?.[0] ?? null;
  // Every warm scope's lease rows: search results and the peek can show another team's issue.
  const leaseRows = useReplicaRows("issueLeases");

  const t = useTranslations("issuesScreen");
  const tPeek = useTranslations("issuePeek");
  const tComments = useTranslations("comments");
  const uiIssues = useUiCopy().issues;
  const { card: cardCopy, writes: words } = uiIssues;
  const errorMessage = useErrorMessage();

  const peekId = options.peekId ?? null;
  const [writeError, setWriteError] = useState<string | null>(null);
  // A failed edit, archive or move belongs to the issue it happened on, not to the next peek.
  useEffect(() => setWriteError(null), [peekId]);
  // The unsaved description of the last peek that unmounted, keyed by issue. It is shown (read-only)
  // only when the peeked issue then disappeared; a normal close changes `peekId` and ignores it.
  const [leftDraft, setLeftDraft] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [datePicker, setDatePicker] = useState<{ issueId: string } | null>(null);
  const [newIssueError, setNewIssueError] = useState<string | null>(null);
  const [autoStart, setAutoStart] = useAutoStartOnBranchCopy();
  const online = !useIsSyncOffline();
  const isOnline = useCallback(() => online, [online]);
  const draft = useDesktopDraft(workspace?.id ?? null);
  const uploadImage = useImageUpload(workspace?.id ?? null, teamId);
  const imageUploads = useMemo(
    () => ({ upload: uploadImage, offline: !online }),
    [uploadImage, online],
  );
  const draftAvailable = workspace !== null && draft.userScope !== null;
  const ops = draft.changeset?.ops ?? EMPTY_OPS;
  const updateOps = useMemo(() => ops.filter((op) => op.opType === "update"), [ops]);

  // Draft mode lives in the shell on team screens; an overlay outside one keeps its own.
  const [ownDraftMode, setOwnDraftMode] = useState(false);
  const [ownDraftBusy, setOwnDraftBusy] = useState(false);
  const [ownDraftMessage, setOwnDraftMessage] = useState<DraftState["message"]>(null);
  const draftState: DraftState = options.draftState ?? {
    mode: ownDraftMode,
    busy: ownDraftBusy,
    message: ownDraftMessage,
    setMode: setOwnDraftMode,
    setBusy: setOwnDraftBusy,
    setMessage: setOwnDraftMessage,
  };
  const {
    mode: draftMode,
    busy: draftBusy,
    message: draftMessage,
    setMode: onDraftModeChange,
    setBusy: setDraftBusy,
    setMessage: setDraftMessage,
  } = draftState;
  const pendingSyncs = useSyncPendingCount();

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
  const projects = useMemo(
    () =>
      (projectRows ?? [])
        .filter((row) => isLive(row) && (row.scopeKey === "ws" || row.scopeKey === scopeKey))
        .map(toProjectRow),
    [projectRows, scopeKey],
  );
  const labelRows = useMemo(
    () =>
      toLabelRows(
        (labels ?? []).filter((row) => row.scopeKey === "ws" || row.scopeKey === scopeKey),
      ),
    [labels, scopeKey],
  );
  const memberRows = useMemo(() => toMemberRows(members ?? []), [members]);
  const teamName = typeof teamRow?.data.name === "string" ? teamRow.data.name : t("team");
  const teamKey = typeof teamRow?.data.key === "string" ? teamRow.data.key : "";

  const teamKeyOf = useMemo(
    () => new Map((teams ?? []).map((team) => [team.id, String(team.data.key ?? "")] as const)),
    [teams],
  );
  // The chip ticks on its own, but the set of live leases is recomputed with the replica rows.
  const leases = useMemo(() => leasesByIssue(leaseRows ?? [], Date.now()), [leaseRows]);
  const chips = useMemo(
    () => new Map([...leases].map(([id, lease]) => [id, leaseChipOf(lease)] as const)),
    [leases],
  );
  const leasesById = useStableMap(chips);

  const teamSprints = useTeamSprints(teamId);
  const peekSprints = useMemo(
    () => teamSprints.sprints.map(({ id, label, open }) => ({ id, label, open })),
    [teamSprints.sprints],
  );
  const newIssueSprint = useMemo(() => {
    const current = currentSprint(teamSprints.sprints);
    return current === undefined ? null : { id: current.id, label: current.label };
  }, [teamSprints.sprints]);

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

  const statusesOf = useCallback(
    (scope: string) =>
      orderStatuses(
        (statusRows ?? []).filter((row) => row.scopeKey === scope && isLive(row)).map(toStatusView),
      ),
    [statusRows],
  );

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
  const peekPresence = useSheetPresence(peekShown, "panel-right");
  const peekStatuses = useMemo(
    () => (peekRow === undefined ? [] : statusesOf(peekRow.scopeKey)),
    [statusesOf, peekRow],
  );

  // The peeked issue's own team scope, with the workspace's: the catalogs it can pick from.
  const peekScopeKey = peekRow?.scopeKey ?? null;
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

  // The projects and labels this host created. The peek lists them until the replica holds their
  // rows: otherwise the peek's own fallback shows the new value as an archived one.
  const [createdHere, setCreatedHere] = useState<{
    projects: ProjectRow[];
    labels: { id: string; name: string; color: string }[];
  }>({ projects: [], labels: [] });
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
      webUrl: options.webUrl ?? "",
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
      takeIssue: (args) => client.mutation(api.issues.takeIssue, args),
    },
    workspaceId: workspace?.id ?? null,
    teamId,
    scopeKey,
    defaultStatusId: teamDefaultStatusId,
    statusRows: statusRows ?? [],
    memberId: "",
    isOnline,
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

  const peekIdRef = useRef(peekId);
  peekIdRef.current = peekId;
  const closePeekOf = (id: string) => {
    if (peekIdRef.current === id) options.onClosePeek?.();
  };
  const closePeekRefForEscape = useRef<(() => void) | null>(null);
  closePeekRefForEscape.current =
    peekId === null || showsLeftText ? null : () => options.onClosePeek?.();
  // Opening the peek leaves focus on the card or row, so its own Escape handler never hears the
  // key. One `document` listener per host: see `isOverlayOpen`.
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
      closePeekRefForEscape.current?.();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, []);

  // `Cmd/Ctrl+Shift+.`; the listener lives for the host's life and reads the latest closure.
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
    const trash = { onOpenTrash: options.onOpenTrash, trashLabel: tPeek("removed.openTrash") };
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

  const newIssueStatuses = orderedStatuses;
  const canCreate = workspace !== null && warm !== false && newIssueStatuses.length > 0;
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
    setNewIssueError(null);
    const result = asDraft ? await writes.createDraft(values) : await writes.create(values);
    if (!result.ok) {
      const message = asDraft ? t("draftAddFailed") : t("createFailed");
      setNewIssueError(message);
      throw result.reason === "failed" ? result.error : new Error(message);
    }
  };
  const selfMemberId =
    scopes?.warm.find((scope) => scope.startsWith("user:"))?.slice("user:".length) ?? "";

  const newIssueForm = (
    request: {
      statusId?: string | null;
      parent?: NewIssueParent | null;
      initialValues?: NewIssueInitialValues;
      initialAssigneeMemberId?: string | null;
      onOpenChange?: (open: boolean) => void;
      onCreated?: (issueId: string, asDraft: boolean) => void;
    } = {},
  ): NewIssueDialogProps => ({
    open: false,
    onOpenChange: request.onOpenChange ?? noopOpen,
    teamName,
    ...(teamKey === "" ? {} : { teamKey }),
    statuses: newIssueStatuses,
    initialStatusId: request.statusId ?? initialStatusId,
    ...(request.initialAssigneeMemberId === null || request.initialAssigneeMemberId === undefined
      ? {}
      : { initialAssigneeMemberId: request.initialAssigneeMemberId }),
    labels: dialogLabels,
    members: dialogMembers,
    projects,
    ...(newIssueSprint === null ? {} : { sprint: newIssueSprint }),
    ...(request.parent === null || request.parent === undefined ? {} : { parent: request.parent }),
    ...(request.initialValues === undefined ? {} : { initialValues: request.initialValues }),
    ...(online && workspace !== null
      ? {
          onCreateProject: creatable.onCreateProject,
          onCreateLabel: creatable.onCreateLabel,
        }
      : {}),
    draftMode: draftAvailable ? draftMode : undefined,
    newId: newLogicalId,
    imageUploads,
    error: newIssueError,
    onSubmit: submitNewIssue,
    ...(request.onCreated === undefined ? {} : { onCreated: request.onCreated }),
  });

  return {
    teamId,
    scopeKey,
    workspace,
    warm,
    ready,
    scopes,
    teams,
    members,
    labels,
    projectRows,
    statusRows,
    teamIssues,
    allIssues,
    leaseRows,
    workspaceRows,
    teamRow,
    teamName,
    teamKey,
    teamDefaultStatusId,
    defaultStatusId,
    teamStatuses,
    orderedStatuses,
    teamLabels,
    labelRows,
    memberRows,
    projects,
    ctx,
    formerMember,
    teamKeyOf,
    leases,
    chips,
    leasesById,
    teamSprints,
    peekSprints,
    newIssueSprint,
    draft,
    draftAvailable,
    draftMode,
    draftBusy,
    draftMessage,
    draftState,
    ops,
    updateOps,
    draftErrorText,
    draftSummaryOf,
    draftBlockedReason,
    runDraftAction,
    onDraftModeChange,
    autoStart,
    setAutoStart,
    online,
    isOnline,
    uploadImage,
    imageUploads,
    creatable,
    createdHere,
    peek: {
      id: peekId,
      row: peekRow,
      item: peekItem,
      edited: peekEdited,
      shown: peekShown,
      showsLeftText,
      leftDraft,
      setLeftDraft,
      statuses: peekStatuses,
      labels: peekLabelsShown,
      projects: peekProjectsShown,
      sprints: peekSprints,
      children: peekChildren,
      link: peekLink,
      presence: peekPresence,
      moveTargets,
      error: writeError,
      setError: setWriteError,
      notice,
      setNotice,
      onDescriptionLeave: (text: string | null) =>
        setLeftDraft(text === null ? null : { id: peekItem?.id ?? "", text }),
    },
    writes,
    change,
    copyBranch,
    copyText,
    copyLink,
    inPeek,
    inToast,
    removeIssue,
    moveIssue,
    moveTargetsFrom,
    moveTargets,
    closePeekOf,
    statusesOf,
    linkOf,
    datePicker,
    setDatePicker,
    writeRefusals,
    writeError,
    setWriteError,
    selfMemberId,
    newIssueError,
    setNewIssueError,
    canCreate,
    initialStatusId,
    newIssueStatuses,
    dialogLabels,
    dialogMembers,
    submitNewIssue,
    newIssueForm,
  };
}

const noopOpen = () => {};

/** The row's position among its siblings; the same order the server keeps. */
function sortKeyOf(row: LocalRow): string {
  return typeof row.data.sortKey === "string" ? row.data.sortKey : "";
}

type Say = { done(message: string): void; failed(message: string): void };
