import { useMemo } from "react";
import { useLocale, useTranslations } from "@rumik/i18n";
import {
  formatAgo,
  useHome,
  useInbox,
  useIsSyncOffline,
  useMinuteNow,
  useNotes,
  useReplicaRows,
  useUnpublishedDocActions,
  useUnpublishedDocsSummary,
  type HomeDoc,
  type HomeIssue,
} from "@rumik/sync-react";
import {
  HomeView,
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
import { isMac } from "@/features/tabs/native-window";
import {
  copyDocBodyMarkdown,
  toUnpublishedReminderItems,
  useDocMergeDeps,
} from "@/features/docs/use-doc-merge-deps";

const GREETING_KEY = {
  morning: "greetingMorning",
  afternoon: "greetingAfternoon",
  evening: "greetingEvening",
} as const;

/** The private block lists this many notes after the drafts. */
const HOME_NOTES = 5;

/** What the desktop does when Home asks to open something; the shell maps each to a tab. */
export type DesktopHomeActions = {
  search(): void;
  /** Opens a team's issues, with the issue's peek open when `issueId` is given. */
  openTeam(teamId: string, issueId?: string): void;
  /** Opens a doc in the Docs screen, scoped to its team when it has one. */
  openDoc(docId: string, teamId: string | null): void;
  openMyDay(): void;
  openDocs(): void;
  /** Opens the Inbox screen (the Waiting on you / Subscribed blocks' link). */
  openInbox(): void;
  /** Opens a team's sprints screen. */
  openSprints(teamId: string): void;
  openNote(noteId: string): void;
  /** Creates a note and opens it (the quick-note card). */
  newNote(): void;
};

/**
 * Home on the desktop: the replica's `useHome` read mapped into the shared `HomeView`. `useHome`
 * answers `syncing` until the `ws`, `user:` and every team scope have a cursor, so a block draws a
 * skeleton while the replica downloads and an empty state only once it is known to be empty.
 */
export function DesktopHomeScreen({
  workspaceName,
  actions,
  filter,
}: {
  workspaceName: string;
  actions: DesktopHomeActions;
  /** The panel's filter; absent is the list of running sprints. */
  filter?: "assigned" | "created" | undefined;
}) {
  const t = useTranslations("home");
  const tInbox = useTranslations("inbox");
  const locale = useLocale();
  const home = useHome();
  const inbox = useInbox();
  const nowMs = useMinuteNow();

  const notes = useNotes();
  const workspaces = useReplicaRows("workspaces");
  const workspaceId = workspaces?.[0]?.id ?? "";
  const online = !useIsSyncOffline();
  const unpublishedSummary = useUnpublishedDocsSummary();
  const { deps: mergeDeps, discardChangeset } = useDocMergeDeps(workspaceId);
  const unpublishedActions = useUnpublishedDocActions({
    online,
    deps: mergeDeps,
    discardChangeset,
    onOpenDoc: (docId) => actions.openDoc(docId, null),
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

  const copy = useMemo<HomeCopy>(
    () => ({
      welcomeBack: t("welcomeBack"),
      quickActions: t("quickActions"),
      search: t("search"),
      listTitle: {
        sprints: t("listSprints"),
        assigned: t("listAssigned"),
        created: t("listCreated"),
      },
      // The key cap goes where `{key}` is: it is passed through untouched for the view to split on.
      listEmpty: {
        sprints: t("emptySprints", { key: "{key}" }),
        assigned: t("emptyAssigned", { key: "{key}" }),
        created: t("emptyCreated", { key: "{key}" }),
      },
      privateTitle: t("privateTitle"),
      privateEmpty: t("privateEmpty"),
      waitingTitle: t("waitingTitle"),
      waitingEmpty: t("waitingEmpty"),
      subscribedTitle: t("subscribedTitle"),
      subscribedEmpty: t("subscribedEmpty"),
      inbox: t("inbox"),
      sprintTitle: t("sprintTitle"),
      myDay: t("myDay"),
      docs: t("docs"),
      notificationKinds: {
        assigned: tInbox("kinds.assigned"),
        mentioned: tInbox("kinds.mentioned"),
        commented: tInbox("kinds.commented"),
        status_changed: tInbox("kinds.status_changed"),
        agent_lease: tInbox("kinds.agent_lease"),
      },
      unknownActor: tInbox("unknownActor"),
      quickNoteTitle: t("quickNoteTitle"),
      quickNoteBody: t("quickNoteBody"),
      quickNoteAction: t("quickNoteAction"),
      unpublishedTitle: t("unpublishedTitle"),
      draftKey: t("draftKey"),
      untitledDoc: t("untitledDoc"),
      untitledNote: t("untitledNote"),
      docOrigin: { workspace: t("docWorkspace"), draft: t("docDraft") },
      sprintProgress: (done, total) => t("sprintProgress", { done, total }),
      sprintDaysLeft: (days) => t("sprintDaysLeft", { days }),
      loading: (title) => t("loading", { title }),
    }),
    [t, tInbox],
  );

  const ready = home.state === "ready" ? home : null;
  const teamIdOf = (teamKey: string | null) =>
    teamKey === null ? null : (ready?.teams.find((team) => team.key === teamKey)?.id ?? null);

  const intro = useMemo(() => {
    if (ready === null) return null;
    // The first word of the display name, or nothing: the message drops the comma without one.
    const name = firstNameSuffix(ready.memberName).replace(/^, /, "");
    const hasName = name === "" ? "no" : "yes";
    const period = greetingPeriod(nowMs, ready.zone);
    const greetingKey = GREETING_KEY[period];
    const parts = [t("summaryAssigned", { count: ready.assignedCount })];
    if (ready.leases.length > 0) parts.push(t("summaryLeases", { count: ready.leases.length }));
    return {
      dateLabel: longDateLabel(nowMs, ready.zone, locale === "en" ? "en-GB" : locale),
      greeting: t(greetingKey, { hasName, name }),
      summary: `${parts.join(", ")}.`,
    };
  }, [ready, nowMs, locale, t]);

  const openIssue = (issue: HomeIssue) => {
    const teamId = teamIdOf(issue.teamKey);
    if (teamId !== null) actions.openTeam(teamId, issue.id);
  };
  const openDoc = (doc: HomeDoc) =>
    actions.openDoc(doc.id, doc.origin === "team" ? teamIdOf(doc.teamKey) : null);

  const links: HomeLinks = {
    myDay: ({ children, ...look }) => (
      <button type="button" onClick={actions.openMyDay} {...look}>
        {children}
      </button>
    ),
    docs: ({ children, ...look }) => (
      <button type="button" onClick={actions.openDocs} {...look}>
        {children}
      </button>
    ),
    inbox: ({ children, ...look }) => (
      <button type="button" onClick={actions.openInbox} {...look}>
        {children}
      </button>
    ),
  };

  const openNotification = (item: HomeViewNotification) => {
    if (item.teamId === undefined) return;
    actions.openTeam(item.teamId, item.issueId);
  };

  const os = isMac() ? "mac" : "other";
  const list: HomeListFilter = filter ?? "sprints";
  const issues = {
    sprints: [ready?.inSprints ?? [], ready?.inSprintsCount ?? 0],
    assigned: [ready?.assigned ?? [], ready?.assignedCount ?? 0],
    created: [ready?.created ?? [], ready?.createdCount ?? 0],
  } as const;
  const homeNotes = useMemo<HomeViewNote[]>(
    () =>
      (notes ?? []).slice(0, HOME_NOTES).map((note) => ({
        id: note.id,
        title: note.title,
        updatedAt: note.updatedAt,
      })),
    [notes],
  );

  return (
    <HomeView
      title={workspaceName}
      loading={ready === null}
      intro={intro}
      nowMs={nowMs}
      formatAgo={formatAgo}
      filter={list}
      issues={[...issues[list][0]]}
      issueCount={issues[list][1]}
      drafts={ready?.drafts ?? []}
      notes={homeNotes}
      waitingOnYou={inbox.waitingOnYou}
      subscribed={inbox.subscribed}
      onOpenNotification={openNotification}
      sprints={ready?.sprintCards ?? []}
      copy={copy}
      keys={{
        createIssue: shortcutKeys("createIssue", "desktop", os) ?? [],
        search: shortcutKeys("commandMenu", "desktop", os) ?? [],
      }}
      // The desktop never follows an agent-supplied URL in the webview: it shows the text.
      runUrlMode="text"
      links={links}
      onSearch={actions.search}
      onOpenIssue={openIssue}
      onOpenDoc={openDoc}
      onOpenNote={(note) => actions.openNote(note.id)}
      onNewNote={actions.newNote}
      unpublished={{
        items: unpublishedItems,
        online,
        busyDocId: unpublishedActions.busyDocId,
        confirmingDocId: unpublishedActions.pendingDiscardDocId,
        errorFor: unpublishedActions.errorFor,
        onOpen: (docId) => actions.openDoc(docId, null),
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
      onOpenSprint={(teamKey) => {
        const teamId = teamIdOf(teamKey);
        if (teamId !== null) actions.openSprints(teamId);
      }}
    />
  );
}
