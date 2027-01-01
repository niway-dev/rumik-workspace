import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { toast } from "sonner";
import { useLocale, useTranslations } from "@rumik/i18n";
import { useErrorCopy, useErrorMessage } from "@rumik/i18n/ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  createIssueWrites,
  formatAgo,
  useHome,
  useInbox,
  useIsSyncOffline,
  useMinuteNow,
  useNoteActions,
  useNotes,
  useNotificationActions,
  useReplicaRows,
  useReplicaScopes,
  useRejected,
  useSyncEngine,
  useSyncStatus,
  type HomeDoc,
  type HomeIssue,
  type HomePin,
} from "@rumik/sync-react";
import {
  HomeScreenView,
  TAKE_UNDO_MS,
  initialsFromName,
  resolveNewIssueTarget,
  shortcutKeys,
  toastFailed,
  toastWithUndo,
  useCommandHandler,
  useLocalizedAgo,
  useUiCopy,
  type GettingStartedPlace,
  type HomeScreenCopy,
  type HomeScreenDoc,
  type HomeScreenInboxItem,
  type HomeScreenIssue,
  type HomeScreenLinks,
  type HomeScreenPinnedItem,
  type HomeScreenPrivateItem,
  type HomeScreenSprint,
  type HomeScreenStagedChanges,
  type HomeScreenStartItem,
  type HomeScreenTab,
} from "@rumik/web-ui";
import { useHomeCopy } from "@rumik/i18n/ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { isMac } from "@/features/tabs/native-window";
import { useDesktopDraft } from "@/features/issues/use-desktop-draft";
import { IssueOverlays } from "@/features/issues/issue-overlays";
import type { DraftState } from "@/features/issues/use-issue-overlay-host";
import { useNoteServer } from "@/features/notes/use-note-server";
import { useDesktopSetup } from "./getting-started";

/** The private block lists this many notes after the drafts. */
const HOME_NOTES = 5;

export type DesktopHomeTeam = { id: string; label: string };

/** What the desktop does when Home asks to open something; the shell maps each to a tab or overlay. */
export type DesktopHomeActions = {
  /** Opens a team's issues, with the issue's peek open when `issueId` is given. */
  openTeam(teamId: string, issueId: string): void;
  /** Opens a doc in the Docs screen, scoped to its team when it has one. */
  openDoc(docId: string, teamId: string | null): void;
  openDocs(): void;
  openIssues(): void;
  openInbox(): void;
  openNotes(): void;
  /** Opens a team's sprints screen. */
  openSprints(teamId: string): void;
  /** Opens the Calendar with that sprint selected (null: no selection). */
  openCalendar(sprintId: string | null): void;
  openThisWeek(): void;
  openNote(noteId: string): void;
  /** Opens the team's issues where the member's private draft lives. */
  openStagedChanges(teamId: string): void;
  openPin(pinId: string): void;
  unpinPin(pinId: string): void;
  /** Opens the rail's New menu (several teams to choose from). */
  openNewMenu(): void;
  /** Creates a private doc (untitled) and opens it with the cursor in its title. */
  newDoc(): void;
  toggleRecord(): void;
  openGettingStarted(place: GettingStartedPlace): void;
  openTrash(): void;
};

type PeekRequest = { teamId: string; issueId: string };
type NewIssueRequest = { teamId: string };
type TakeEntry = {
  phase: "pending" | "taken" | "lost";
  issue: HomeIssue;
  previousSprintId: string | null;
  holderName?: string;
  attempt: number;
};

/** "Wed 6": a civil date as a weekday and day, never shifted by a local time zone. */
function civilDayLabel(civil: string, locale: string): string {
  const date = new Date(`${civil}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return civil;
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC",
  })
    .format(date)
    .replace(",", "");
}

/**
 * Home on the desktop: the replica's `useHome` read mapped into the shared `HomeScreenView`, with
 * the issue peek, the new-issue form and Take over it. `useHome` answers `syncing` until the `ws`,
 * `user:` and every team scope have a cursor.
 */
export function DesktopHomeScreen({
  actions,
  filter,
  teams,
  pins,
  stagedChanges: staged,
  newIssueRequest,
  draftState,
  webUrl,
}: {
  actions: DesktopHomeActions;
  /** The saved tab's filter: opens that list tab; absent opens Today. */
  filter?: "assigned" | "created" | undefined;
  teams: readonly DesktopHomeTeam[];
  pins: readonly HomePin[];
  stagedChanges?: { changes: HomeScreenStagedChanges; teamId: string } | undefined;
  newIssueRequest: { teamId: string; seq: number } | null;
  draftState: DraftState;
  webUrl?: string;
}) {
  const t = useTranslations("home");
  const tIssues = useTranslations("issuesScreen");
  const locale = useLocale();
  const homeCopy = useHomeCopy();
  const copy: HomeScreenCopy = homeCopy;
  const errorMessage = useErrorMessage();
  const errorCopy = useErrorCopy();
  const uiCopy = useUiCopy();
  const needsConnection = uiCopy.feedback.app.needsConnection;

  const { engine, store } = useSyncEngine();
  const scopes = useReplicaScopes();
  const workspaces = useReplicaRows("workspaces");
  const memberRows = useReplicaRows("members");
  const workspaceId = workspaces?.[0]?.id ?? "";
  const memberId =
    scopes?.warm.find((scope) => scope.startsWith("user:"))?.slice("user:".length) ?? "";
  const online = !useIsSyncOffline();
  const client = useConvexClient();
  const draft = useDesktopDraft(workspaceId === "" ? null : workspaceId);
  const writes = useMemo(
    () =>
      createIssueWrites({
        engine,
        store,
        draft,
        server: {
          moveIssue: (args) => client.mutation(api.issues.moveIssue, args),
          takeIssue: (args) => client.mutation(api.issues.takeIssue, args),
        },
        workspaceId: workspaceId === "" ? null : workspaceId,
        teamId: "",
        scopeKey: "",
        defaultStatusId: null,
        statusRows: [],
        memberId,
        isOnline: () => online,
      }),
    [engine, store, draft, client, workspaceId, memberId, online],
  );

  const home = useHome(tIssues("unknownStatus"));
  const ready = home.state === "ready" ? home : null;
  const inbox = useInbox();
  const notificationActions = useNotificationActions();
  const notes = useNotes();
  const noteServer = useNoteServer(workspaceId);
  const noteActions = useNoteActions(workspaceId, noteServer);
  const syncStatus = useSyncStatus();
  const rejected = useRejected();
  const nowMs = useMinuteNow();
  const ago = useLocalizedAgo(formatAgo);
  const timeZone = ready?.zone ?? "UTC";

  const [peek, setPeek] = useState<PeekRequest | null>(null);
  const [newIssue, setNewIssue] = useState<NewIssueRequest | null>(null);
  const [takes, setTakes] = useState<Record<string, TakeEntry>>({});
  const takesRef = useRef(takes);
  takesRef.current = takes;
  const attemptRef = useRef(0);

  const warmTeamIds = useMemo(
    () =>
      new Set(
        (scopes?.warm ?? [])
          .filter((scope) => scope.startsWith("team:"))
          .map((scope) => scope.slice("team:".length)),
      ),
    [scopes],
  );

  const {
    setup,
    dialog: setupDialog,
    listAbsent,
  } = useDesktopSetup({
    workspaceId,
    hasIssues: (ready?.recent.length ?? 0) > 0,
    onOpen: actions.openGettingStarted,
  });

  // A team chosen in the New menu while Home is the active screen opens the form over Home.
  const seenRequest = useRef(newIssueRequest?.seq ?? 0);
  useEffect(() => {
    if (newIssueRequest === null || newIssueRequest.seq === seenRequest.current) return;
    seenRequest.current = newIssueRequest.seq;
    setPeek(null);
    setNewIssue({ teamId: newIssueRequest.teamId });
  }, [newIssueRequest]);

  const teamIdOf = (teamKey: string | null) =>
    teamKey === null ? null : (ready?.teams.find((team) => team.key === teamKey)?.id ?? null);

  const memberNameOf = (id: string) => {
    const row = memberRows?.find((entry) => entry.id === id);
    const name = row?.data.displayName;
    return typeof name === "string" && name !== "" ? name : homeCopy.unknownActor;
  };

  const dueLabelOf = (dueDate: string | null): { label: string | null; today: boolean } => {
    if (dueDate === null) return { label: null, today: false };
    const today = ready?.today ?? "";
    if (today !== "" && dueDate === today) return { label: t("tabToday"), today: true };
    return {
      label: civilDayLabel(dueDate, locale),
      today: today !== "" && dueDate < today,
    };
  };

  const screenIssue = (issue: HomeIssue, extra: Partial<HomeScreenIssue> = {}): HomeScreenIssue => {
    const due = dueLabelOf(issue.dueDate);
    return {
      id: issue.id,
      key: issue.key,
      unsynced: issue.unsynced,
      title: issue.title,
      priority: issue.priority as HomeScreenIssue["priority"],
      statusCategory: issue.statusCategory,
      statusName: issue.statusName,
      projectName: issue.projectName,
      dueLabel: due.label,
      dueToday: due.today,
      updatedByName: issue.updatedByName,
      updatedAt: issue.updatedAt,
      ...extra,
    };
  };

  const openIssueOverlay = (teamId: string, issueId: string) => {
    if (!warmTeamIds.has(teamId)) {
      actions.openInbox();
      return;
    }
    setNewIssue(null);
    setPeek({ teamId, issueId });
  };

  const requestNewIssue = () => {
    const target = resolveNewIssueTarget(teams, null);
    if (target.kind === "team") {
      setPeek(null);
      setNewIssue({ teamId: target.teamId });
      return;
    }
    if (target.kind === "choose") actions.openNewMenu();
  };
  useCommandHandler("new-issue", requestNewIssue);

  // The optimistic take: Today at once, Unassigned pending while the call is in flight, and the
  // lost state with who holds the issue when someone was faster.
  const takeIssue = (item: HomeScreenIssue) => {
    if (!online || ready === null) return;
    const base = ready.unassigned.find((issue) => issue.id === item.id);
    if (base === undefined) return;
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    const previousSprintId = base.sprintId;
    const runningSprintId =
      ready.sprintCards.find((card) => card.teamId === base.teamId)?.id ?? null;
    setTakes((prev) => ({
      ...prev,
      [base.id]: {
        phase: "pending",
        issue: base,
        previousSprintId,
        attempt,
      },
    }));
    const toastId = toastWithUndo({
      message: t("tookIssue", { key: base.key ?? base.title }),
      duration: TAKE_UNDO_MS,
      undoLabel: t("undo"),
      onUndo: () => void undoTake(base.id, attempt),
    });
    void (async () => {
      const result = await writes.takeIssue({ id: base.id, teamId: base.teamId }, runningSprintId);
      if (result.kind === "taken") {
        setTakes((prev) => {
          const current = prev[base.id];
          if (current === undefined || current.attempt !== attempt) return prev;
          return { ...prev, [base.id]: { ...current, phase: "taken" } };
        });
        return;
      }
      if (result.kind === "lost") {
        toast.dismiss(toastId);
        setTakes((prev) => {
          const current = prev[base.id];
          if (current === undefined || current.attempt !== attempt) return prev;
          return {
            ...prev,
            [base.id]: {
              ...current,
              phase: "lost",
              holderName: memberNameOf(result.assigneeMemberId),
            },
          };
        });
        return;
      }
      toast.dismiss(toastId);
      setTakes((prev) => {
        if (prev[base.id]?.attempt !== attempt) return prev;
        const { [base.id]: _removed, ...rest } = prev;
        return rest;
      });
      toastFailed(result.kind === "offline" ? needsConnection : errorMessage(result.error));
    })();
  };

  const undoTake = async (issueId: string, attempt: number) => {
    const entry = takesRef.current[issueId];
    if (entry === undefined || entry.attempt !== attempt) return;
    const row = await store.getRow("issues", issueId);
    if (row === null || row.data.archivedAt !== undefined || row.data.deletedAt !== undefined)
      return;
    const assignee = row.data.assigneeMemberId;
    // Undo sends nothing if someone else has it by now.
    if (typeof assignee === "string" && assignee !== "" && assignee !== memberId) return;
    setTakes((prev) => {
      if (prev[issueId]?.attempt !== attempt) return prev;
      const { [issueId]: _removed, ...rest } = prev;
      return rest;
    });
    const result = await writes.update(
      { id: issueId, teamId: entry.issue.teamId },
      { assigneeMemberId: null, sprintId: entry.previousSprintId },
    );
    if (!result.ok) {
      setTakes((prev) => ({ ...prev, [issueId]: entry }));
      toastFailed(result.reason === "failed" ? errorMessage(result.error) : needsConnection);
    }
  };

  const inboxItems: HomeScreenInboxItem[] = useMemo(() => {
    const sorted = [...inbox.items].sort(
      (a, b) =>
        Number(a.readAt !== null) - Number(b.readAt !== null) ||
        b.createdAt - a.createdAt ||
        (a.id < b.id ? 1 : -1),
    );
    return sorted.map((item) => {
      const actor = item.actorName ?? homeCopy.unknownActor;
      const agent = item.actorAgentName !== null;
      return {
        id: item.id,
        actorLabel: agent ? "AI" : initialsFromName(actor),
        agent,
        title: `${actor} ${homeCopy.notificationKinds[item.kind]}`,
        subtitle: [item.issueKey, item.issueTitle].filter((part) => part).join(" "),
        ageLabel: ago(item.createdAt, nowMs),
        unread: item.readAt === null,
      };
    });
  }, [inbox.items, homeCopy, ago, nowMs]);

  const agentIssues = ready?.leases ?? [];
  const agentItems: HomeScreenInboxItem[] = useMemo(
    () =>
      agentIssues.map((issue) => ({
        id: `agent:${issue.id}`,
        actorLabel: "AI",
        agent: true,
        title: t("agentWorking", { name: issue.lease?.agentName ?? "" }),
        subtitle: [issue.key, issue.title].filter((part) => part).join(" "),
        ageLabel: ago(issue.updatedAt, nowMs),
        unread: false,
      })),
    [agentIssues, t, ago, nowMs],
  );

  const openInboxItem = (item: HomeScreenInboxItem) => {
    const notification = inbox.items.find((entry) => entry.id === item.id);
    if (notification !== undefined) {
      const open = () => openIssueOverlay(notification.teamId, notification.issueId);
      if (notification.readAt === null) {
        void notificationActions
          .markRead(notification.id)
          .catch((error: unknown) => toastFailed(errorMessage(error)))
          .finally(open);
      } else open();
      return;
    }
    const agent = agentIssues.find((issue) => `agent:${issue.id}` === item.id);
    if (agent !== undefined) openIssueOverlay(agent.teamId, agent.id);
  };

  const onOpenPrivateItem = (item: HomeScreenPrivateItem) => {
    if (item.kind === "note") actions.openNote(item.id);
    else actions.openDoc(item.id, null);
  };

  const privateItems: HomeScreenPrivateItem[] = useMemo(() => {
    const items: HomeScreenPrivateItem[] = [
      ...(ready?.drafts ?? []).map((doc: HomeDoc) => ({
        id: doc.id,
        kind: "draft" as const,
        title: doc.title,
        updatedAt: doc.updatedAt,
      })),
      ...(notes ?? []).slice(0, HOME_NOTES).map((note) => ({
        id: note.id,
        kind: "note" as const,
        title: note.title,
        updatedAt: note.updatedAt,
      })),
    ];
    return items.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  }, [ready?.drafts, notes]);

  const pinnedItems: HomeScreenPinnedItem[] = pins.map((pin) => ({
    id: pin.id,
    title: pin.label,
    kind: pin.ref.kind,
  }));

  const docItems: HomeScreenDoc[] = (ready?.docs ?? []).map((doc) => ({
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updatedAt,
  }));

  const sprint: HomeScreenSprint | null =
    ready?.sprint == null
      ? null
      : {
          id: ready.sprint.id,
          label: ready.sprint.label,
          done: ready.sprint.done,
          inProgress: ready.sprint.inProgress,
          total: ready.sprint.total,
          endsLabel: civilDayLabel(ready.sprint.endsOn, locale),
          otherRunning: ready.sprint.otherRunning,
        };

  const linkSlot =
    (onClick: () => void) =>
    ({
      children,
      className,
      style,
    }: {
      children: ReactNode;
      className?: string;
      style?: CSSProperties;
    }) => (
      <button type="button" className={className} style={style} onClick={onClick}>
        {children}
      </button>
    );

  const planSprintTeamId = ready?.teams[0]?.id ?? null;
  const links: HomeScreenLinks = {
    issues: linkSlot(actions.openIssues),
    calendar: linkSlot(() => actions.openCalendar(ready?.sprint?.id ?? null)),
    ...(planSprintTeamId === null
      ? {}
      : { planSprint: linkSlot(() => actions.openSprints(planSprintTeamId)) }),
    inbox: linkSlot(actions.openInbox),
    notes: linkSlot(actions.openNotes),
    docs: linkSlot(actions.openDocs),
    thisWeek: linkSlot(actions.openThisWeek),
  };

  // Lists with the optimistic Take entries applied.
  const ownFresh = (issue: HomeIssue): boolean =>
    takes[issue.id]?.phase === "pending" ||
    takes[issue.id]?.phase === "taken" ||
    peek?.issueId === issue.id;

  const optimistic = Object.values(takes).filter(
    (entry) => entry.phase === "pending" || entry.phase === "taken",
  );
  const today: HomeScreenIssue[] = (ready?.todayIssues ?? []).map((issue) =>
    screenIssue(issue, {
      fresh: ownFresh(issue) || undefined,
    }),
  );
  for (const entry of optimistic) {
    if (!(ready?.todayIssues ?? []).some((issue) => issue.id === entry.issue.id)) {
      today.unshift(screenIssue(entry.issue, { fresh: true }));
    }
  }
  const assigned: HomeScreenIssue[] = (ready?.assignedIssues ?? []).map((issue) =>
    screenIssue(issue, {
      fresh: ownFresh(issue) || undefined,
    }),
  );
  for (const entry of optimistic) {
    if (!(ready?.assignedIssues ?? []).some((issue) => issue.id === entry.issue.id)) {
      assigned.unshift(screenIssue(entry.issue, { fresh: true }));
    }
  }
  const created: HomeScreenIssue[] = (ready?.createdIssues ?? []).map((issue) =>
    screenIssue(issue, {
      fresh: peek?.issueId === issue.id || undefined,
    }),
  );
  const unassignedItems: HomeScreenIssue[] = [];
  for (const issue of ready?.unassigned ?? []) {
    const entry = takes[issue.id];
    if (entry?.phase === "taken") continue;
    const take =
      entry?.phase === "pending"
        ? ({ state: "pending" } as const)
        : entry?.phase === "lost"
          ? ({ state: "lost", holderName: entry.holderName ?? homeCopy.unknownActor } as const)
          : online
            ? ({ state: "ready" } as const)
            : ({ state: "offline", reason: needsConnection } as const);
    unassignedItems.push(
      screenIssue(issue, {
        take,
        fresh: peek?.issueId === issue.id || undefined,
      }),
    );
  }
  const takenFromBase = Object.values(takes).filter(
    (entry) =>
      entry.phase === "taken" &&
      (ready?.unassigned ?? []).some((issue) => issue.id === entry.issue.id),
  ).length;
  const unassigned = {
    items: unassignedItems,
    total: Math.max(0, (ready?.unassignedCount ?? 0) - takenFromBase),
  };
  const updated = {
    items: (ready?.updated ?? []).map((issue) =>
      screenIssue(issue, {
        fresh: peek?.issueId === issue.id || undefined,
      }),
    ),
    total: ready?.updatedCount ?? 0,
  };

  const emptyIssues =
    ready !== null &&
    ready.recent.length === 0 &&
    ready.assignedCount === 0 &&
    ready.createdCount === 0 &&
    ready.inSprintsCount === 0 &&
    ready.unassignedCount === 0 &&
    ready.updatedCount === 0 &&
    ready.todayIssues.length === 0;
  const startHere: HomeScreenStartItem[] | undefined =
    ready !== null && listAbsent && emptyIssues
      ? [
          {
            id: "issue",
            title: t("startHereItems.issue.title"),
            description: t("startHereItems.issue.description"),
            ...(shortcutKeys("createIssue", "desktop", isMac() ? "mac" : "other") === null
              ? {}
              : {
                  keyHint:
                    shortcutKeys("createIssue", "desktop", isMac() ? "mac" : "other")?.join("") ??
                    "",
                }),
            icon: <span aria-hidden>◉</span>,
          },
          {
            id: "doc",
            title: t("startHereItems.doc.title"),
            description: t("startHereItems.doc.description"),
            icon: <span aria-hidden>▤</span>,
          },
          {
            id: "sprint",
            title: t("startHereItems.sprint.title"),
            description: t("startHereItems.sprint.description"),
            icon: <span aria-hidden>▦</span>,
          },
          {
            id: "invite",
            title: t("startHereItems.invite.title"),
            description: t("startHereItems.invite.description"),
            icon: <span aria-hidden>＋</span>,
          },
        ]
      : undefined;
  const onStartHere = (item: HomeScreenStartItem) => {
    if (item.id === "issue") requestNewIssue();
    else if (item.id === "doc") actions.newDoc();
    else if (item.id === "sprint") {
      if (planSprintTeamId !== null) actions.openSprints(planSprintTeamId);
    } else if (item.id === "invite") actions.openGettingStarted("invite");
  };

  const quickNote = async (text: string) => {
    try {
      await noteActions.createNote({ title: text });
    } catch (error) {
      toastFailed(errorMessage(error));
      throw error;
    }
  };

  const closeOverlays = () => {
    setPeek(null);
    setNewIssue(null);
  };

  const overlayProps = {
    onClosePeek: () => setPeek(null),
    onCloseNewIssue: () => setNewIssue(null),
    draftState,
    onOpenTrash: actions.openTrash,
    ...(webUrl === undefined || webUrl === "" ? {} : { webUrl }),
  };
  const peekOverlay =
    peek === null ? undefined : (
      <IssueOverlays
        {...overlayProps}
        peek={peek}
        onOpenFull={(target) => {
          setPeek(null);
          actions.openTeam(target.teamId, target.issueId);
        }}
      />
    );

  return (
    <>
      <HomeScreenView
        copy={copy}
        memberName={ready?.memberName ?? ""}
        nowMs={nowMs}
        zone={timeZone}
        formatAgo={ago}
        keys={{
          createIssue: shortcutKeys("createIssue", "desktop", isMac() ? "mac" : "other") ?? [],
        }}
        sync={{
          status: syncStatus,
          items: rejected.items,
          reasonOf: (item) => errorCopy(item.code, item.message),
          onCopy: (text) => navigator.clipboard.writeText(text),
          onDismiss: rejected.dismiss,
        }}
        links={links}
        setup={setup}
        startHere={startHere}
        onStartHere={onStartHere}
        lists={{ today, assigned, created }}
        initialTab={(filter ?? "today") as HomeScreenTab}
        unassigned={unassigned}
        updated={updated}
        sprint={sprint}
        inboxItems={inboxItems}
        agentItems={agentItems}
        {...(staged === undefined
          ? {}
          : {
              stagedChanges: staged.changes,
              onOpenStagedChanges: () => actions.openStagedChanges(staged.teamId),
            })}
        privateItems={privateItems}
        pinnedItems={pinnedItems}
        docs={docItems}
        onNewDoc={actions.newDoc}
        onNewIssue={requestNewIssue}
        newIssueDisabled={teams.length === 0}
        onOpenIssue={(issue) => {
          const found =
            ready === null
              ? undefined
              : [
                  ...ready.todayIssues,
                  ...ready.assignedIssues,
                  ...ready.createdIssues,
                  ...ready.unassigned,
                  ...ready.updated,
                ].find((entry) => entry.id === issue.id);
          const base =
            found ?? Object.values(takes).find((entry) => entry.issue.id === issue.id)?.issue;
          if (base !== undefined) {
            setNewIssue(null);
            setPeek({ teamId: base.teamId, issueId: base.id });
          }
        }}
        onTakeIssue={takeIssue}
        onOpenInboxItem={openInboxItem}
        onOpenAgentItem={openInboxItem}
        onOpenPrivateItem={onOpenPrivateItem}
        onOpenPinned={(item) => actions.openPin(item.id)}
        onUnpinPinned={(item) => actions.unpinPin(item.id)}
        onOpenDoc={(doc) => {
          const full = ready?.docs.find((entry) => entry.id === doc.id);
          actions.openDoc(doc.id, full?.origin === "team" ? teamIdOf(full.teamKey) : null);
        }}
        onQuickNote={quickNote}
        onRecord={actions.toggleRecord}
        overlay={peekOverlay}
        onOverlayClose={closeOverlays}
      />
      {peek === null && newIssue !== null ? (
        <IssueOverlays {...overlayProps} newIssue={newIssue} />
      ) : null}
      {setupDialog}
    </>
  );
}
