import { useNavigate, Link } from "@tanstack/react-router";
import { useConvex } from "convex/react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  createIssueWrites,
  draftSummary,
  formatAgo,
  useHome,
  useInbox,
  useMemberPrefs,
  useMinuteNow,
  useNoteActions,
  useNotes,
  useNotificationActions,
  useOpenChangeset,
  useRejected,
  useReplicaRows,
  useReplicaScopes,
  useSyncEngine,
  useSyncStatus,
  type HomeDoc,
  type HomeIssue,
} from "@rumik/sync-react";
import {
  DEFAULT_INBOX_COPY,
  HOME_SCREEN_COPY,
  HomeScreenView,
  TAKE_UNDO_MS,
  currentOs,
  initialsFromName,
  resolveNewIssueTarget,
  shortcutKeys,
  toastFailed,
  toastWithUndo,
  useCommandHandler,
  useUiCopy,
  type HomeScreenDoc,
  type HomeScreenInboxItem,
  type HomeScreenIssue,
  type HomeScreenLinks,
  type HomeScreenLinkSlot,
  type HomeScreenPinnedItem,
  type HomeScreenPrivateItem,
  type HomeScreenSprint,
  type HomeScreenStartItem,
  type HomeScreenTab,
} from "@rumik/web-ui";

import { useCreatePrivateDoc } from "@/components/command-menu/use-create-private-doc";
import { useWebSetup } from "@/components/home/getting-started";
import { useHomeShell } from "@/components/home/home-shell-context";
import { IssueOverlays } from "@/components/issues/issue-overlays";
import { useWebNoteServer } from "@/components/notes/use-web-note-server";
import { copyToClipboard, rejectedReasonOf } from "@/components/sync/sync-footer";
import { useOpenDraft } from "@/hooks/use-draft";
import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";

/** The private block lists this many notes after the drafts. */
const HOME_NOTES = 5;

const START_ITEMS = [
  {
    id: "issue",
    title: "Create the first issue",
    description: "Something to do, with or without a date",
    icon: "◉",
  },
  { id: "doc", title: "Write a doc", description: "A plan, a spec or meeting notes", icon: "▤" },
  { id: "sprint", title: "Plan a sprint", description: "Two weeks is a good start", icon: "▦" },
  { id: "invite", title: "Invite someone", description: "Send a link to your team", icon: "＋" },
];

type PeekRequest = { teamId: string; issueId: string };
type TakeEntry = {
  phase: "pending" | "taken" | "lost";
  issue: HomeIssue;
  previousSprintId: string | null;
  holderName?: string;
  attempt: number;
};

/** "Wed 6": a civil date as a weekday and day, never shifted by a local time zone. */
function civilDayLabel(civil: string): string {
  const date = new Date(`${civil}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return civil;
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" })
    .format(date)
    .replace(",", "");
}

/** The workspace Home on the web: the replica's `useHome` mapped into the shared view. */
export function HomeScreen({
  slug,
  workspaceId,
  isAdmin = false,
  filter,
}: {
  slug: string;
  workspaceId: string;
  /** An owner or admin (the Getting started list reads pending invitations only for them). */
  isAdmin?: boolean;
  /** The list tab the URL opens; absent is Today. */
  filter?: "assigned" | "created" | undefined;
}) {
  const shell = useHomeShell();
  const navigate = useNavigate();
  const copy = HOME_SCREEN_COPY;
  const needsConnection = useUiCopy().feedback.app.needsConnection;

  const { engine, store } = useSyncEngine();
  const scopes = useReplicaScopes();
  const memberRows = useReplicaRows("members");
  const memberId =
    scopes?.warm.find((scope) => scope.startsWith("user:"))?.slice("user:".length) ?? "";
  const online = useCanReachServer();
  const client = useConvex();
  const draft = useOpenDraft(workspaceId);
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
        workspaceId,
        teamId: "",
        scopeKey: "",
        defaultStatusId: null,
        statusRows: [],
        memberId,
        isOnline: () => online,
      }),
    [engine, store, draft, client, workspaceId, memberId, online],
  );

  const home = useHome();
  const ready = home.state === "ready" ? home : null;
  const inbox = useInbox();
  const notificationActions = useNotificationActions();
  const notes = useNotes();
  const noteServer = useWebNoteServer(workspaceId);
  const noteActions = useNoteActions(workspaceId, noteServer);
  const prefs = useMemberPrefs();
  const { changeset } = useOpenChangeset();
  const syncStatus = useSyncStatus();
  const rejected = useRejected();
  const nowMs = useMinuteNow();
  const createPrivateDoc = useCreatePrivateDoc(slug, workspaceId);
  const os = currentOs();

  const [peek, setPeek] = useState<PeekRequest | null>(null);
  const [newIssue, setNewIssue] = useState<{ teamId: string } | null>(null);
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

  const requestNewIssue = () => {
    const target = resolveNewIssueTarget(
      shell.teams.map((team) => ({ id: team.id, label: team.name })),
      null,
    );
    if (target.kind === "team") {
      setPeek(null);
      setNewIssue({ teamId: target.teamId });
      return;
    }
    if (target.kind === "choose") shell.openNewMenu();
  };
  useCommandHandler("new-issue", requestNewIssue);

  // A team chosen in the New menu while Home is on screen opens the form over Home.
  const seenRequest = useRef(shell.newIssueRequest?.seq ?? 0);
  useEffect(() => {
    const request = shell.newIssueRequest;
    if (request === null || request.seq === seenRequest.current) return;
    seenRequest.current = request.seq;
    setPeek(null);
    setNewIssue({ teamId: request.teamId });
  }, [shell.newIssueRequest]);

  const {
    setup,
    dialog: setupDialog,
    listAbsent,
  } = useWebSetup({
    slug,
    workspaceId,
    isAdmin,
    hasIssues: ready === null ? undefined : ready.recent.length > 0,
    onNewIssue: requestNewIssue,
  });

  const memberNameOf = (id: string) => {
    const name = memberRows?.find((entry) => entry.id === id)?.data.displayName;
    return typeof name === "string" && name !== "" ? name : DEFAULT_INBOX_COPY.unknownActor;
  };

  const screenIssue = (issue: HomeIssue, extra: Partial<HomeScreenIssue> = {}): HomeScreenIssue => {
    const today = ready?.today ?? "";
    const dueDate = issue.dueDate;
    return {
      id: issue.id,
      key: issue.key,
      unsynced: issue.unsynced,
      title: issue.title,
      priority: issue.priority as HomeScreenIssue["priority"],
      statusCategory: issue.statusCategory,
      statusName: issue.statusName,
      projectName: issue.projectName,
      dueLabel:
        dueDate === null ? null : dueDate === today ? copy.tabs.today : civilDayLabel(dueDate),
      dueToday: dueDate !== null && today !== "" && dueDate <= today,
      updatedByName: issue.updatedByName,
      updatedAt: issue.updatedAt,
      ...extra,
    };
  };

  const openIssueOverlay = (teamId: string, issueId: string) => {
    if (!warmTeamIds.has(teamId)) {
      void navigate({ to: "/w/$slug/inbox", params: { slug } });
      return;
    }
    setNewIssue(null);
    setPeek({ teamId, issueId });
  };

  // The optimistic take: Today at once, Unassigned pending while the call is in flight, and the
  // lost state with who holds the issue when someone was faster.
  const takeIssue = (item: HomeScreenIssue) => {
    if (!online || ready === null) return;
    const base = ready.unassigned.find((issue) => issue.id === item.id);
    if (base === undefined) return;
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    const runningSprintId =
      ready.sprintCards.find((card) => card.teamId === base.teamId)?.id ?? null;
    setTakes((prev) => ({
      ...prev,
      [base.id]: { phase: "pending", issue: base, previousSprintId: base.sprintId, attempt },
    }));
    const toastId = toastWithUndo({
      message: `Took ${base.key ?? base.title}`,
      duration: TAKE_UNDO_MS,
      onUndo: () => void undoTake(base.id, attempt),
    });
    const settle = (next: Partial<TakeEntry> | null) =>
      setTakes((prev) => {
        const current = prev[base.id];
        if (current === undefined || current.attempt !== attempt) return prev;
        if (next !== null) return { ...prev, [base.id]: { ...current, ...next } };
        const { [base.id]: _removed, ...rest } = prev;
        return rest;
      });
    void (async () => {
      const result = await writes.takeIssue({ id: base.id, teamId: base.teamId }, runningSprintId);
      if (result.kind === "taken") {
        settle({ phase: "taken" });
        return;
      }
      toast.dismiss(toastId);
      if (result.kind === "lost") {
        settle({ phase: "lost", holderName: memberNameOf(result.assigneeMemberId) });
        return;
      }
      settle(null);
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

  const inboxItems: HomeScreenInboxItem[] = useMemo(
    () =>
      [...inbox.items]
        .sort(
          (a, b) =>
            Number(a.readAt !== null) - Number(b.readAt !== null) ||
            b.createdAt - a.createdAt ||
            (a.id < b.id ? 1 : -1),
        )
        .map((item) => {
          const actor = item.actorName ?? DEFAULT_INBOX_COPY.unknownActor;
          const agent = item.actorAgentName !== null;
          return {
            id: item.id,
            actorLabel: agent ? "AI" : initialsFromName(actor),
            agent,
            title: `${actor} ${DEFAULT_INBOX_COPY.kinds[item.kind]}`,
            subtitle: [item.issueKey, item.issueTitle].filter((part) => part).join(" "),
            ageLabel: formatAgo(item.createdAt, nowMs),
            unread: item.readAt === null,
          };
        }),
    [inbox.items, nowMs],
  );

  const agentIssues = ready?.leases ?? [];
  const agentItems: HomeScreenInboxItem[] = agentIssues.map((issue) => ({
    id: `agent:${issue.id}`,
    actorLabel: "AI",
    agent: true,
    title: `${issue.lease?.agentName ?? ""} is working`,
    subtitle: [issue.key, issue.title].filter((part) => part).join(" "),
    ageLabel: formatAgo(issue.updatedAt, nowMs),
    unread: false,
  }));

  const openInboxItem = (item: HomeScreenInboxItem) => {
    const notification = inbox.items.find((entry) => entry.id === item.id);
    if (notification !== undefined) {
      const open = () => openIssueOverlay(notification.teamId, notification.issueId);
      if (notification.readAt !== null) return open();
      void notificationActions
        .markRead(notification.id)
        .catch((error: unknown) => toastFailed(errorMessage(error)))
        .finally(open);
      return;
    }
    const agent = agentIssues.find((issue) => `agent:${issue.id}` === item.id);
    if (agent !== undefined) openIssueOverlay(agent.teamId, agent.id);
  };

  const privateItems: HomeScreenPrivateItem[] = useMemo(
    () =>
      [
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
      ].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1)),
    [ready?.drafts, notes],
  );

  const pinnedItems: HomeScreenPinnedItem[] = shell.pins.map((pin) => ({
    id: pin.id,
    title: pin.label,
    kind: pin.ref.kind,
  }));

  const docItems: HomeScreenDoc[] = (ready?.docs ?? []).map((doc) => ({
    id: doc.id,
    title: doc.title,
    updatedAt: doc.updatedAt,
  }));

  const stagedTeamId = (() => {
    const target = changeset?.ops[0]?.targetScopeKey;
    return target?.startsWith("team:") ? target.slice("team:".length) : undefined;
  })();
  const stagedTeamKey = shell.teams.find((team) => team.id === stagedTeamId)?.key;
  const staged =
    changeset === null || changeset.ops.length === 0 || stagedTeamKey === undefined
      ? undefined
      : {
          teamKey: stagedTeamKey,
          changes: {
            id: changeset.changesetId,
            title: changeset.name === "" ? "Private drafts" : changeset.name,
            summary: draftSummary(changeset.ops).text,
          },
        };

  const sprint: HomeScreenSprint | null =
    ready?.sprint == null
      ? null
      : {
          id: ready.sprint.id,
          label: ready.sprint.label,
          done: ready.sprint.done,
          inProgress: ready.sprint.inProgress,
          total: ready.sprint.total,
          endsLabel: civilDayLabel(ready.sprint.endsOn),
          otherRunning: ready.sprint.otherRunning,
        };

  const linkTo =
    (
      render: (look: {
        className: string | undefined;
        style: CSSProperties | undefined;
        children: ReactNode;
      }) => ReactNode,
    ): HomeScreenLinkSlot =>
    (look) =>
      render(look);
  const firstTeamKey = shell.teams[0]?.key;
  const links: HomeScreenLinks = {
    ...(firstTeamKey === undefined
      ? {}
      : {
          issues: linkTo(({ children, ...look }) => (
            <Link
              to="/w/$slug/team/$teamKey/issues"
              params={{ slug, teamKey: firstTeamKey }}
              search={{ layout: "board", peek: undefined }}
              {...look}
            >
              {children}
            </Link>
          )),
          planSprint: linkTo(({ children, ...look }) => (
            <Link
              to="/w/$slug/team/$teamKey/sprints"
              params={{ slug, teamKey: firstTeamKey }}
              {...look}
            >
              {children}
            </Link>
          )),
        }),
    calendar: linkTo(({ children, ...look }) => (
      <Link
        to="/w/$slug/calendar"
        params={{ slug }}
        search={{ sprint: ready?.sprint?.id }}
        {...look}
      >
        {children}
      </Link>
    )),
    inbox: linkTo(({ children, ...look }) => (
      <Link to="/w/$slug/inbox" params={{ slug }} {...look}>
        {children}
      </Link>
    )),
    notes: linkTo(({ children, ...look }) => (
      <Link to="/w/$slug/notes" params={{ slug }} {...look}>
        {children}
      </Link>
    )),
    docs: linkTo(({ children, ...look }) => (
      <Link
        to="/w/$slug/docs"
        params={{ slug }}
        search={{ doc: undefined, tab: "editor" }}
        {...look}
      >
        {children}
      </Link>
    )),
    thisWeek: linkTo(({ children, ...look }) => (
      <Link to="/w/$slug/this-week" params={{ slug }} {...look}>
        {children}
      </Link>
    )),
  };

  // Lists with the optimistic Take entries applied.
  const ownFresh = (issue: HomeIssue): boolean =>
    takes[issue.id]?.phase === "pending" ||
    takes[issue.id]?.phase === "taken" ||
    peek?.issueId === issue.id;
  const optimistic = Object.values(takes).filter(
    (entry) => entry.phase === "pending" || entry.phase === "taken",
  );
  const withTaken = (list: HomeIssue[]) => {
    const rows = list.map((issue) => screenIssue(issue, { fresh: ownFresh(issue) || undefined }));
    for (const entry of optimistic) {
      if (!list.some((issue) => issue.id === entry.issue.id)) {
        rows.unshift(screenIssue(entry.issue, { fresh: true }));
      }
    }
    return rows;
  };
  const peeked = (issue: HomeIssue) =>
    screenIssue(issue, { fresh: peek?.issueId === issue.id || undefined });
  const unassignedItems: HomeScreenIssue[] = [];
  for (const issue of ready?.unassigned ?? []) {
    const entry = takes[issue.id];
    if (entry?.phase === "taken") continue;
    const take =
      entry?.phase === "pending"
        ? ({ state: "pending" } as const)
        : entry?.phase === "lost"
          ? ({
              state: "lost",
              holderName: entry.holderName ?? DEFAULT_INBOX_COPY.unknownActor,
            } as const)
          : online
            ? ({ state: "ready" } as const)
            : ({ state: "offline", reason: needsConnection } as const);
    unassignedItems.push({ ...peeked(issue), take });
  }
  const takenFromBase = Object.values(takes).filter(
    (entry) =>
      entry.phase === "taken" &&
      (ready?.unassigned ?? []).some((issue) => issue.id === entry.issue.id),
  ).length;

  const emptyIssues =
    ready !== null &&
    ready.recent.length === 0 &&
    ready.assignedCount === 0 &&
    ready.createdCount === 0 &&
    ready.inSprintsCount === 0 &&
    ready.unassignedCount === 0 &&
    ready.updatedCount === 0 &&
    ready.todayIssues.length === 0;
  const createKeys = shortcutKeys("createIssue", "web", os);
  const startHere: HomeScreenStartItem[] | undefined =
    ready !== null && listAbsent && emptyIssues
      ? START_ITEMS.map(({ icon, ...item }) => ({
          ...item,
          icon: <span aria-hidden>{icon}</span>,
          ...(item.id === "issue" && createKeys !== null ? { keyHint: createKeys.join("") } : {}),
        }))
      : undefined;
  const onStartHere = (item: HomeScreenStartItem) => {
    if (item.id === "issue") requestNewIssue();
    else if (item.id === "doc") createPrivateDoc("");
    else if (item.id === "sprint" && firstTeamKey !== undefined) {
      void navigate({
        to: "/w/$slug/team/$teamKey/sprints",
        params: { slug, teamKey: firstTeamKey },
      });
    } else if (item.id === "invite") {
      void navigate({ to: "/w/$slug/settings/members", params: { slug } });
    }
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
    onClosePeek: closeOverlays,
    onCloseNewIssue: () => setNewIssue(null),
    onOpenTrash: () => void navigate({ to: "/w/$slug/trash", params: { slug } }),
    issuePageUrl: (teamKey: string, token: string) =>
      `${window.location.origin}/w/${slug}/team/${encodeURIComponent(teamKey)}/issues?layout=board&peek=${encodeURIComponent(token)}`,
  };
  const peekOverlay =
    peek === null ? undefined : (
      <IssueOverlays
        {...overlayProps}
        peek={peek}
        onOpenFull={(target) => {
          setPeek(null);
          const teamKey = shell.teams.find((team) => team.id === target.teamId)?.key;
          if (teamKey === undefined) return;
          void navigate({
            to: "/w/$slug/team/$teamKey/issues",
            params: { slug, teamKey },
            search: { layout: "board", peek: target.issueId },
          });
        }}
      />
    );

  return (
    <>
      <HomeScreenView
        memberName={ready?.memberName ?? ""}
        nowMs={nowMs}
        zone={ready?.zone ?? "UTC"}
        formatAgo={formatAgo}
        keys={{ createIssue: createKeys ?? [] }}
        sync={{
          status: syncStatus,
          items: rejected.items,
          reasonOf: rejectedReasonOf,
          onCopy: copyToClipboard,
          onDismiss: rejected.dismiss,
        }}
        links={links}
        setup={setup}
        startHere={startHere}
        onStartHere={onStartHere}
        lists={{
          today: withTaken(ready?.todayIssues ?? []),
          assigned: withTaken(ready?.assignedIssues ?? []),
          created: (ready?.createdIssues ?? []).map(peeked),
        }}
        initialTab={(filter ?? "today") as HomeScreenTab}
        unassigned={{
          items: unassignedItems,
          total: Math.max(0, (ready?.unassignedCount ?? 0) - takenFromBase),
        }}
        updated={{ items: (ready?.updated ?? []).map(peeked), total: ready?.updatedCount ?? 0 }}
        sprint={sprint}
        inboxItems={inboxItems}
        agentItems={agentItems}
        {...(staged === undefined
          ? {}
          : {
              stagedChanges: staged.changes,
              onOpenStagedChanges: () =>
                void navigate({
                  to: "/w/$slug/team/$teamKey/issues",
                  params: { slug, teamKey: staged.teamKey },
                  search: { layout: "board", peek: undefined },
                }),
            })}
        privateItems={privateItems}
        pinnedItems={pinnedItems}
        docs={docItems}
        onNewDoc={() => createPrivateDoc("")}
        onNewIssue={requestNewIssue}
        newIssueDisabled={shell.teams.length === 0}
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
          if (base === undefined) return;
          setNewIssue(null);
          setPeek({ teamId: base.teamId, issueId: base.id });
        }}
        onTakeIssue={takeIssue}
        onOpenInboxItem={openInboxItem}
        onOpenAgentItem={openInboxItem}
        onOpenPrivateItem={(item) =>
          void (item.kind === "note"
            ? navigate({ to: "/w/$slug/notes", params: { slug }, search: { note: item.id } })
            : navigate({
                to: "/w/$slug/docs",
                params: { slug },
                search: { doc: item.id, tab: "editor" },
              }))
        }
        onOpenPinned={(item) => shell.openPin(item.id)}
        onUnpinPinned={(item) => void prefs.removePin(item.id)}
        onOpenDoc={(doc) => {
          const full = ready?.docs.find((entry) => entry.id === doc.id);
          void (full?.origin === "team" && full.teamKey !== null
            ? navigate({
                to: "/w/$slug/team/$teamKey/docs",
                params: { slug, teamKey: full.teamKey },
                search: { doc: doc.id, tab: "editor" },
              })
            : navigate({
                to: "/w/$slug/docs",
                params: { slug },
                search: { doc: doc.id, tab: "editor" },
              }));
        }}
        onQuickNote={quickNote}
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
