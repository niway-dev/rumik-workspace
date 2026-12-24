import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  HomeView,
  DEFAULT_INBOX_COPY,
  currentOs,
  firstNameSuffix,
  greetingPeriod,
  longDateLabel,
  shortcutKeys,
  type HomeCopy,
  type HomeLinks,
  type HomeListFilter,
  type HomeViewNote,
  type HomeViewNotification,
} from "@rumik/web-ui";
import { GettingStartedSection } from "@/components/home/getting-started";
import {
  formatAgo,
  useHome,
  useInbox,
  useMinuteNow,
  useNoteActions,
  useNotes,
  useUnpublishedDocActions,
  useUnpublishedDocsSummary,
  type HomeDoc,
  type HomeIssue,
} from "@rumik/sync-react";

import { useOpenNewIssue } from "@/components/command-menu/workspace-commands";
import { useWebNoteServer } from "@/components/notes/use-web-note-server";
import {
  copyDocBodyMarkdown,
  toUnpublishedReminderItems,
  useDocMergeDeps,
} from "@/lib/docs/use-doc-merge-deps";
import { useOnline } from "@/lib/docs/use-online";

const GREETINGS = {
  morning: "Good morning",
  afternoon: "Good afternoon",
  evening: "Good evening",
} as const;

/** "Good morning" before noon, "Good afternoon" before 18:00, "Good evening" after, in the member's zone. */
export function greetingFor(nowMs: number, zone: string): string {
  return GREETINGS[greetingPeriod(nowMs, zone)];
}

/** "Wednesday 16 December", in the member's zone. */
export function longDate(nowMs: number, zone: string): string {
  return longDateLabel(nowMs, zone);
}

/** "5 issues assigned to you, 1 agent lease running." */
export function summaryOf(assigned: number, leases: number): string {
  const parts = [
    `${assigned === 0 ? "No" : assigned} ${assigned === 1 ? "issue" : "issues"} assigned to you`,
  ];
  if (leases > 0) parts.push(`${leases} agent ${leases === 1 ? "lease" : "leases"} running`);
  return `${parts.join(", ")}.`;
}

/** The web's words for Home. The page is English-only here, as the rest of the web app is. */
const COPY: HomeCopy = {
  welcomeBack: "Welcome back",
  quickActions: "Quick actions",
  search: "Search",
  listTitle: {
    sprints: "My issues in current sprints",
    assigned: "Assigned to me",
    created: "Created by me",
  },
  listEmpty: {
    sprints: "None of your issues is in a running sprint. Press {key} to create an issue.",
    assigned: "Nothing assigned to you. Press {key} to create an issue.",
    created: "You have not created an open issue. Press {key} to create one.",
  },
  privateTitle: "Private",
  privateEmpty: "No private drafts or notes yet. They show here and stay yours.",
  waitingTitle: "Waiting on you",
  waitingEmpty: "Nothing is waiting on you. Assignments, mentions and agent leases land here.",
  subscribedTitle: "Subscribed",
  subscribedEmpty:
    "You're not subscribed to any updates yet. Comment on or create an issue to follow it.",
  inbox: "Inbox",
  sprintTitle: "Current sprint",
  myDay: "My day",
  docs: "Docs",
  notificationKinds: DEFAULT_INBOX_COPY.kinds,
  unknownActor: DEFAULT_INBOX_COPY.unknownActor,
  quickNoteTitle: "Quick note",
  quickNoteBody: "Capture a thought before it gets away. It stays private.",
  quickNoteAction: "New note",
  unpublishedTitle: "Don't forget to publish",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  untitledNote: "Untitled note",
  docOrigin: { workspace: "workspace", draft: "private" },
  sprintProgress: (done, total) => `${done} of ${total} done`,
  sprintDaysLeft: (days) => (days <= 1 ? "Last day" : `${days} days left`),
  loading: (title) => `${title} (loading)`,
};

/** The workspace Home on the web: Convex data mapped into the shared `HomeView`. */
export function HomeScreen({
  slug,
  workspaceId,
  isAdmin = false,
  filter,
}: {
  slug: string;
  workspaceId: string;
  /** An owner or admin (the Getting started card reads pending invitations only for them). */
  isAdmin?: boolean;
  /** The panel's filter in the URL; absent is the default list of running sprints. */
  filter?: "assigned" | "created" | undefined;
}) {
  const home = useHome();
  const inbox = useInbox();
  const navigate = useNavigate();
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const title = details.data?.name ?? slug;
  const notes = useNotes();
  const noteServer = useWebNoteServer(workspaceId);
  const noteActions = useNoteActions(workspaceId, noteServer);
  const homeNotes = useMemo<HomeViewNote[]>(
    () =>
      (notes ?? []).slice(0, 5).map((note) => ({
        id: note.id,
        title: note.title,
        updatedAt: note.updatedAt,
      })),
    [notes],
  );

  const nowMs = useMinuteNow();
  const online = useOnline();
  const unpublishedSummary = useUnpublishedDocsSummary();
  const { deps: mergeDeps, discardChangeset } = useDocMergeDeps(workspaceId);
  const openUnpublishedDoc = useCallback(
    (docId: string) => {
      void navigate({
        to: "/w/$slug/docs",
        params: { slug },
        search: { doc: docId, tab: "editor" },
      });
    },
    [navigate, slug],
  );
  const unpublishedActions = useUnpublishedDocActions({
    online,
    deps: mergeDeps,
    discardChangeset,
    onOpenDoc: openUnpublishedDoc,
    onPublished: () => {
      toast.success("Your draft was published");
    },
    onCopyContent: copyDocBodyMarkdown,
  });
  const unpublishedItems = useMemo(
    () => toUnpublishedReminderItems(unpublishedSummary.docs),
    [unpublishedSummary.docs],
  );
  const unpublishedById = useMemo(
    () => new Map(unpublishedSummary.docs.map((entry) => [entry.docId, entry])),
    [unpublishedSummary.docs],
  );

  const openIssue = (issue: HomeIssue) =>
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey: issue.teamKey },
      // A create the server has not numbered opens by its id, like the board does.
      search: { layout: "board", peek: issue.key ?? issue.id },
    });
  const openDoc = (doc: HomeDoc) =>
    void (doc.origin === "team" && doc.teamKey !== null
      ? navigate({
          to: "/w/$slug/team/$teamKey/docs",
          params: { slug, teamKey: doc.teamKey },
          search: { doc: doc.id, tab: "editor" },
        })
      : navigate({
          to: "/w/$slug/docs",
          params: { slug },
          search: { doc: doc.id, tab: "editor" },
        }));
  const openSprint = (teamKey: string) =>
    void navigate({ to: "/w/$slug/team/$teamKey/sprints", params: { slug, teamKey } });
  const openNotification = (item: HomeViewNotification) => {
    const teamKey = item.teamKey ?? null;
    if (teamKey === null) {
      void navigate({ to: "/w/$slug/inbox", params: { slug } });
      return;
    }
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey },
      search: { layout: "board", peek: item.issueKey ?? item.issueId },
    });
  };
  const openNote = (note: HomeViewNote) =>
    void navigate({ to: "/w/$slug/notes", params: { slug }, search: { note: note.id } });
  const newNote = () => {
    void noteActions
      .createNote()
      .then(({ noteId }) =>
        navigate({ to: "/w/$slug/notes", params: { slug }, search: { note: noteId } }),
      )
      .catch(() => undefined);
  };

  // The command menu owns Cmd/Ctrl+K on `window`; this presses the same key rather than reaching
  // into its state, so the button and the shortcut can never disagree.
  const openSearch = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

  const links: HomeLinks = {
    myDay: ({ children, ...look }) => (
      <Link to="/w/$slug/today" params={{ slug }} {...look}>
        {children}
      </Link>
    ),
    docs: ({ children, ...look }) => (
      <Link
        to="/w/$slug/docs"
        params={{ slug }}
        search={{ doc: undefined, tab: "editor" }}
        {...look}
      >
        {children}
      </Link>
    ),
    inbox: ({ children, ...look }) => (
      <Link to="/w/$slug/inbox" params={{ slug }} {...look}>
        {children}
      </Link>
    ),
  };

  const ready = home.state === "ready" ? home : null;
  const os = currentOs();
  const list: HomeListFilter = filter ?? "sprints";
  const issues = {
    sprints: [ready?.inSprints ?? [], ready?.inSprintsCount ?? 0],
    assigned: [ready?.assigned ?? [], ready?.assignedCount ?? 0],
    created: [ready?.created ?? [], ready?.createdCount ?? 0],
  } as const;
  return (
    <HomeView
      title={title}
      loading={ready === null}
      intro={
        ready === null
          ? null
          : {
              dateLabel: longDate(nowMs, ready.zone),
              greeting: `${greetingFor(nowMs, ready.zone)}${firstNameSuffix(ready.memberName)}`,
              summary: summaryOf(ready.assignedCount, ready.leases.length),
            }
      }
      nowMs={nowMs}
      formatAgo={formatAgo}
      filter={list}
      issues={[...issues[list][0]]}
      issueCount={issues[list][1]}
      drafts={ready?.drafts ?? []}
      waitingOnYou={inbox.waitingOnYou}
      subscribed={inbox.subscribed}
      onOpenNotification={openNotification}
      notes={homeNotes}
      sprints={ready?.sprintCards ?? []}
      copy={COPY}
      keys={{
        createIssue: shortcutKeys("createIssue", "web", os) ?? [],
        search: shortcutKeys("commandMenu", "web", os) ?? [],
      }}
      runUrlMode="link"
      links={links}
      onSearch={openSearch}
      onOpenIssue={openIssue}
      onOpenDoc={openDoc}
      onOpenNote={openNote}
      onNewNote={newNote}
      onOpenSprint={openSprint}
      unpublished={{
        items: unpublishedItems,
        online,
        busyDocId: unpublishedActions.busyDocId,
        confirmingDocId: unpublishedActions.pendingDiscardDocId,
        errorFor: unpublishedActions.errorFor,
        onOpen: openUnpublishedDoc,
        onReview: (docId) => {
          const entry = unpublishedById.get(docId);
          if (entry !== undefined) unpublishedActions.review(entry);
        },
        onPublish: (docId) => {
          const entry = unpublishedById.get(docId);
          if (entry !== undefined) void unpublishedActions.publish(entry);
        },
        onDiscard: (docId) => {
          const entry = unpublishedById.get(docId);
          if (entry !== undefined) void unpublishedActions.discard(entry);
        },
        onConfirmDiscard: () => void unpublishedActions.confirmDiscard(),
        onCancelDiscard: unpublishedActions.cancelDiscard,
        onCopyText: (docId) => {
          const entry = unpublishedById.get(docId);
          if (entry !== undefined) void unpublishedActions.copyText(entry);
        },
      }}
      banner={
        <GettingStartedSection
          slug={slug}
          workspaceId={workspaceId}
          isAdmin={isAdmin}
          hasIssues={ready === null ? undefined : ready.recent.length > 0}
          onNewIssue={openNewIssue}
        />
      }
    />
  );
}
