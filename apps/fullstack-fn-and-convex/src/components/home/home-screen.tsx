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
import { docHref } from "@/lib/docs/docs-nav";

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
  index: number;
  undoing?: boolean;
  synced?: boolean;
};
type TakeCall = { done: boolean; undo: boolean };

// See docs/features/home.md#how-it-works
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
  peek: peekFromSearch,
  onPeekChange,
}: {
  slug: string;
  workspaceId: string;
  /** An owner or admin (the Getting started list reads pending invitations only for them). */
  isAdmin?: boolean;
  /** The list tab the URL opens; absent is Today. */
  filter?: "assigned" | "created" | undefined;
  peek?: string | undefined;
  onPeekChange?(peek: string | undefined): void;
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

  const [localPeekId, setLocalPeekId] = useState<string | undefined>(undefined);
  const [peekTeam, setPeekTeam] = useState<{ issueId: string; teamId: string } | null>(null);
  const peekId = onPeekChange === undefined ? localPeekId : peekFromSearch;
  const setPeekId = (next: string | undefined) => {
    if (next === peekId) return;
    if (onPeekChange === undefined) setLocalPeekId(next);
    else onPeekChange(next);
  };
  const [newIssue, setNewIssue] = useState<{ teamId: string } | null>(null);
  const [takes, setTakes] = useState<Record<string, TakeEntry>>({});
  const attemptRef = useRef(0);
  const callsRef = useRef(new Map<number, TakeCall>());
  const issueRows = useReplicaRows("issues");
  const peek = useMemo<PeekRequest | null>(() => {
    if (peekId === undefined) return null;
    if (ready !== null) {
      const found = [
        ...ready.todayIssues,
        ...ready.assignedIssues,
        ...ready.createdIssues,
        ...ready.unassigned,
        ...ready.updated,
        ...ready.recent,
        ...ready.leases,
      ].find((entry) => entry.id === peekId);
      if (found !== undefined) return { teamId: found.teamId, issueId: found.id };
    }
    const taken = takes[peekId]?.issue;
    if (taken !== undefined) return { teamId: taken.teamId, issueId: taken.id };
    const row = issueRows?.find((entry) => entry.id === peekId);
    if (row !== undefined) {
      const teamId = row.scopeKey.startsWith("team:")
        ? row.scopeKey.slice("team:".length)
        : typeof row.data.teamId === "string"
          ? row.data.teamId
          : "";
      if (teamId !== "") return { teamId, issueId: peekId };
    }
    if (peekTeam?.issueId === peekId) return { teamId: peekTeam.teamId, issueId: peekId };
    return null;
  }, [peekId, ready, takes, issueRows, peekTeam]);

  const replicaMoved = (issueId: string): boolean => {
    if (issueRows === undefined) return false;
    const row = issueRows.find((entry) => entry.id === issueId);
    if (row === undefined) return true;
    const { assigneeMemberId, archivedAt, deletedAt } = row.data;
    if (archivedAt !== undefined || deletedAt !== undefined) return true;
    return typeof assigneeMemberId === "string" && assigneeMemberId !== "";
  };
  const superseded = (entry: TakeEntry): boolean =>
    entry.synced === true || replicaMoved(entry.issue.id);

  useEffect(() => {
    if (issueRows === undefined) return;
    setTakes((prev) => {
      let next = prev;
      for (const [id, entry] of Object.entries(prev)) {
        const moved = replicaMoved(id);
        if (moved && entry.synced !== true) {
          next = { ...next, [id]: { ...entry, synced: true } };
        } else if (!moved && entry.synced === true && entry.phase === "lost") {
          const { [id]: _released, ...rest } = next;
          next = rest;
        }
      }
      return next;
    });
  }, [issueRows, takes]);

  const seenReset = useRef(shell.resetToken);
  useEffect(() => {
    if (shell.resetToken === seenReset.current) return;
    seenReset.current = shell.resetToken;
    setPeekId(undefined);
    setNewIssue(null);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- resetToken is the signal.
  }, [shell.resetToken]);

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
      setPeekId(undefined);
      setNewIssue({ teamId: target.teamId });
      return;
    }
    shell.openNewMenu();
  };
  useCommandHandler("new-issue", requestNewIssue, true, { runPending: false });

  const seenRequest = useRef(shell.newIssueRequest?.seq ?? 0);
  useEffect(() => {
    const request = shell.newIssueRequest;
    if (request === null || request.seq === seenRequest.current) return;
    seenRequest.current = request.seq;
    setPeekId(undefined);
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
    setPeekTeam({ issueId, teamId });
    setPeekId(issueId);
  };

  // See docs/features/home.md#take
  const dropTake = (issueId: string, attempt: number) =>
    setTakes((prev) => {
      if (prev[issueId]?.attempt !== attempt) return prev;
      const { [issueId]: _removed, ...rest } = prev;
      return rest;
    });
  const patchTake = (issueId: string, attempt: number, patch: Partial<TakeEntry>) =>
    setTakes((prev) => {
      const current = prev[issueId];
      if (current === undefined || current.attempt !== attempt) return prev;
      return { ...prev, [issueId]: { ...current, ...patch } };
    });

  const releaseTake = async (entry: TakeEntry) => {
    const issueId = entry.issue.id;
    const row = await store.getRow("issues", issueId);
    const assignee = row?.data.assigneeMemberId;
    if (
      row === null ||
      row.data.archivedAt !== undefined ||
      row.data.deletedAt !== undefined ||
      (typeof assignee === "string" && assignee !== "" && assignee !== memberId)
    ) {
      dropTake(issueId, entry.attempt);
      return;
    }
    dropTake(issueId, entry.attempt);
    const result = await writes.update(
      { id: issueId, teamId: entry.issue.teamId },
      { assigneeMemberId: null, sprintId: entry.previousSprintId },
    );
    if (!result.ok) {
      setTakes((prev) => ({ ...prev, [issueId]: { ...entry, phase: "taken", undoing: false } }));
      toastFailed(result.reason === "failed" ? errorMessage(result.error) : needsConnection);
    }
  };

  const takeIssue = (item: HomeScreenIssue) => {
    if (!online || ready === null) return;
    const index = ready.unassigned.findIndex((issue) => issue.id === item.id);
    const base = ready.unassigned[index];
    if (base === undefined) return;
    const attempt = attemptRef.current + 1;
    attemptRef.current = attempt;
    const call: TakeCall = { done: false, undo: false };
    callsRef.current.set(attempt, call);
    const entry: TakeEntry = {
      phase: "pending",
      issue: base,
      previousSprintId: base.sprintId,
      attempt,
      index,
    };
    const runningSprintId =
      ready.sprintCards.find((card) => card.teamId === base.teamId)?.id ?? null;
    setTakes((prev) => ({ ...prev, [base.id]: entry }));
    // Keep these reads on refs, or Undo acts on a stale state: docs/features/home.md#take
    const undo = () => {
      if (call.done) {
        void releaseTake(entry);
        return;
      }
      call.undo = true;
      patchTake(base.id, attempt, { undoing: true });
    };
    const toastId = toastWithUndo({
      message: `Took ${base.key ?? base.title}`,
      duration: TAKE_UNDO_MS,
      onUndo: undo,
    });
    void (async () => {
      const result = await writes.takeIssue({ id: base.id, teamId: base.teamId }, runningSprintId);
      if (result.kind === "taken") {
        call.done = true;
        if (call.undo) await releaseTake(entry);
        else patchTake(base.id, attempt, { phase: "taken" });
        return;
      }
      toast.dismiss(toastId);
      if (result.kind === "lost") {
        patchTake(base.id, attempt, {
          phase: "lost",
          undoing: false,
          holderName: memberNameOf(result.assigneeMemberId),
        });
        return;
      }
      dropTake(base.id, attempt);
      toastFailed(result.kind === "offline" ? needsConnection : errorMessage(result.error));
    })();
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

  const ownTakes = Object.values(takes).filter(
    (entry) => entry.phase !== "lost" && entry.undoing !== true,
  );
  const ownFresh = (issue: HomeIssue): boolean =>
    ownTakes.some((entry) => entry.issue.id === issue.id) || peek?.issueId === issue.id;
  const listed = (issue: HomeIssue) => screenIssue(issue, { fresh: ownFresh(issue) || undefined });
  const today: HomeScreenIssue[] = (ready?.todayIssues ?? []).map(listed);
  const assigned: HomeScreenIssue[] = (ready?.assignedIssues ?? []).map(listed);
  for (const entry of ownTakes) {
    const mine = ready?.assignedIssues.find((issue) => issue.id === entry.issue.id);
    const shown = mine ?? (superseded(entry) ? undefined : entry.issue);
    if (shown === undefined) continue;
    if (!today.some((issue) => issue.id === shown.id)) {
      today.unshift(screenIssue(shown, { fresh: true }));
    }
    if (!assigned.some((issue) => issue.id === shown.id)) {
      assigned.unshift(screenIssue(shown, { fresh: true }));
    }
  }
  const peeked = (issue: HomeIssue) =>
    screenIssue(issue, { fresh: peek?.issueId === issue.id || undefined });
  const unassignedItems: HomeScreenIssue[] = [];
  let takenFromBase = 0;
  for (const issue of ready?.unassigned ?? []) {
    const entry = takes[issue.id];
    const live = entry !== undefined && !superseded(entry) ? entry : undefined;
    if (live?.phase === "taken" && live.undoing !== true) {
      takenFromBase += 1;
      continue;
    }
    const take =
      entry?.phase === "lost"
        ? ({
            state: "lost",
            holderName: entry.holderName ?? DEFAULT_INBOX_COPY.unknownActor,
          } as const)
        : live !== undefined
          ? ({ state: "pending" } as const)
          : online
            ? ({ state: "ready" } as const)
            : ({ state: "offline", reason: needsConnection } as const);
    unassignedItems.push({ ...peeked(issue), take });
  }
  let lostKept = 0;
  for (const entry of Object.values(takes)) {
    if (entry.phase !== "lost") continue;
    if (unassignedItems.some((issue) => issue.id === entry.issue.id)) continue;
    lostKept += 1;
    unassignedItems.splice(
      entry.index,
      0,
      screenIssue(entry.issue, {
        take: {
          state: "lost",
          holderName: entry.holderName ?? DEFAULT_INBOX_COPY.unknownActor,
        },
      }),
    );
  }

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
        })).filter(
          (item) => (item.id !== "issue" && item.id !== "sprint") || shell.teams.length > 0,
        )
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
    setPeekId(undefined);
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
        slug={slug}
        onOpenDoc={(target, options) => {
          const href = docHref(slug, target.docId, target.teamKey);
          if (options.newTab) {
            window.open(href, "_blank", "noopener,noreferrer");
            return;
          }
          if (target.teamKey !== undefined) {
            void navigate({
              to: "/w/$slug/team/$teamKey/docs",
              params: { slug, teamKey: target.teamKey },
              search: { doc: target.docId, tab: "editor" },
            });
          } else {
            void navigate({
              to: "/w/$slug/docs",
              params: { slug },
              search: { doc: target.docId, tab: "editor" },
            });
          }
        }}
        onOpenFull={(target) => {
          setPeekId(undefined);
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
          today,
          assigned,
          created: (ready?.createdIssues ?? []).map(peeked),
        }}
        initialTab={(filter ?? "today") as HomeScreenTab}
        resetKey={`${filter ?? "today"}:${shell.resetToken}`}
        loading={ready === null}
        loadingLabel="Loading your issues"
        unassigned={{
          items: unassignedItems,
          total: Math.max(0, (ready?.unassignedCount ?? 0) - takenFromBase) + lostKept,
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
          setPeekTeam({ issueId: base.id, teamId: base.teamId });
          setPeekId(base.id);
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
