/**
 * The product components that no other harness route draws, with sample data, for before and after
 * captures: ?view=gallery-<name>, where <name> is a key of GALLERY below.
 */
import * as stylex from "@stylexjs/stylex";
import {
  AgentHandoffDialog,
  Avatar,
  Button,
  ChipPicker,
  CommentsView,
  ComposerDescriptionEditor,
  DatePicker,
  DescriptionEditorView,
  DocsExplorerSidebar,
  DocsLanding,
  DocumentChoiceDialog,
  DraftBadge,
  DocBlocksView,
  DraftBar,
  EmptyNoteStart,
  HomeView,
  InboxView,
  IssueCard,
  IssueRow,
  LeaseChip,
  MarkdownImportDialog,
  MembersSettings,
  NoteToolbar,
  OnboardingFlowView,
  PageHeader,
  SidebarItem,
  SprintCloseDialog,
  SprintsPanel,
  SyncFooter,
  SyncStatus,
  TeamMark,
  UiCopyProvider,
  WorkspaceChooserCard,
  WorkspaceJoinCard,
  WorkspaceSignInCard,
  WorkspaceInviteCard,
  DEFAULT_SPRINTS_COPY,
  UI_COPY,
  localizeCopy,
  type DocsExplorerSectionView,
  type DocsRowActions,
  type HomeCopy,
  type StepId,
} from "@rumik/web-ui";
import { useState, type ComponentProps, type ReactNode } from "react";
import es from "../../../packages/i18n/messages/es.json";
import { NewHome } from "./home-screen";

type Explorer = Extract<ComponentProps<typeof DocsLanding>["explorer"], { state: "ready" }>;
type DocRow = Explorer["docs"][number];
type ExplorerSection = Explorer["sections"][number];

const noop = () => {};
const resolved = () => Promise.resolve();
const NOW = Date.parse("2026-12-18T12:00:00Z");

const styles = stylex.create({
  page: { display: "flex", flexWrap: "wrap", gap: "24px", alignItems: "flex-start", padding: 24 },
  column: { display: "flex", flexDirection: "column", gap: "12px", width: 360 },
  wide: { display: "flex", flexDirection: "column", gap: "12px", width: 640 },
  full: { width: "100%" },
  note: { width: 720 },
});

function Page({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.page)}>{children}</div>;
}
function Column({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div {...stylex.props(wide ? styles.wide : styles.column)}>{children}</div>;
}

const LEASE = {
  agentName: "claude-code",
  expiresAt: Date.now() + 14 * 60_000,
  runUrlMode: "text",
} as const;

const card = (extra: Record<string, unknown> = {}) => ({
  issueKey: "RMK-11",
  title: "Tiered local-first sync over Convex",
  statusCategory: "started" as const,
  statusName: "In Progress",
  priority: 2 as const,
  labels: [{ name: "sync", color: "#7C9BEA" }],
  assigneeName: "Cris Sot",
  onOpen: noop,
  ...extra,
});

function Parts() {
  const [date, setDate] = useState<string | null>("2026-12-18");
  return (
    <Page>
      <Column>
        <IssueCard {...card()} />
        <IssueCard {...card({ draft: true, issueKey: null, unsynced: true })} />
        <IssueCard {...card({ lease: LEASE, project: { name: "Desktop", color: "#4CC38A" } })} />
        <IssueCard {...card({ subIssues: { done: 2, total: 4 }, queued: true })} />
      </Column>
      <Column wide>
        <IssueRow {...card()} />
        <IssueRow {...card({ selected: true, edited: true })} />
        <IssueRow {...card({ draft: true, lease: LEASE })} />
        <DraftBar
          name="Sync polish"
          summary={{ text: "3 changes · 2 issues, 1 doc", total: 3 }}
          busy={false}
          onPublish={noop}
          onDiscard={noop}
          onReview={noop}
        />
        <PageHeader title="Dev" actions={<Button size="sm">New issue</Button>} />
        <div>
          <SyncStatus state="synced" label="Synced · 2 min ago" />
          <SyncStatus state="offline" label="Offline · 4 queued" />
          <SyncStatus state="conflict" label="2 changes rejected" />
        </div>
        <SyncFooter
          status={{ state: "idle", pending: 2, rejected: 1, lastSyncedAt: NOW }}
          now={NOW + 120_000}
          items={[]}
          reasonOf={() => ""}
          onCopy={resolved}
          onDismiss={noop}
        />
      </Column>
      <Column>
        <div>
          <DraftBadge kind="draft" />
          <DraftBadge kind="edited" />
        </div>
        <div>
          <LeaseChip {...LEASE} />
          <LeaseChip
            {...LEASE}
            agentName="codex"
            runUrl="https://example.com/run"
            runUrlMode="link"
          />
        </div>
        <div>
          <Avatar name="Cris Sot" />
          <Avatar name="Ana Ruiz" />
          <Avatar name={null} />
          <TeamMark teamKey="DEV" open />
          <TeamMark teamKey="DS" open={false} />
        </div>
        <div>
          <SidebarItem label="Issues" count={128} selected />
          <SidebarItem label="Docs" count={3} />
          <SidebarItem label="Overview" level={1} />
        </div>
        <ChipPicker
          label="Priority"
          variant="chip"
          value="2"
          onChange={noop}
          options={[{ value: "2", label: "High" }]}
        />
        <DatePicker label="Due date" value={date} onChange={setDate} today={new Date(NOW)} />
      </Column>
      <Column wide>
        <CommentsView
          comments={[
            {
              id: "1",
              authorName: "Ana Ruiz",
              createdLabel: "2h",
              edited: false,
              deleted: false,
              body: "Looks right. Keep the **lease** at 30 minutes.\n\n```ts\nconst ttl = 30;\n```",
              mine: true,
            },
            {
              id: "2",
              authorName: "Claude",
              createdLabel: "1h",
              edited: true,
              deleted: false,
              body: "Done: `lease.ts` renews on heartbeat.",
            },
          ]}
          onSend={resolved}
          newId={() => "id"}
          onEdit={resolved}
          onDelete={resolved}
        />
      </Column>
    </Page>
  );
}

const HOME_COPY: HomeCopy = {
  welcomeBack: "Welcome back",
  quickActions: "Quick actions",
  search: "Search",
  listTitle: {
    sprints: "My issues in current sprints",
    assigned: "Assigned to me",
    created: "Created by me",
  },
  listEmpty: {
    sprints: "Nothing of yours is in a running sprint. Press {key} to create an issue.",
    assigned: "Nothing assigned to you. Press {key} to create an issue.",
    created: "You have not created an open issue.",
  },
  privateTitle: "Private",
  privateEmpty: "No private drafts or notes yet.",
  sprintTitle: "Current sprint",
  myDay: "My day",
  docs: "Docs",
  quickNoteTitle: "Quick note",
  quickNoteBody: "Jot something down.",
  quickNoteAction: "New note",
  unpublishedTitle: "Don't forget to publish",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  untitledNote: "Untitled note",
  docOrigin: { workspace: "workspace", draft: "private" },
  sprintProgress: (done, total) => `${done} of ${total} done`,
  sprintDaysLeft: (days) => (days === 1 ? "Last day" : `${days} days left`),
  loading: (title) => `${title} (loading)`,
  waitingTitle: "Waiting on you",
  waitingEmpty: "Nothing is waiting on you.",
  subscribedTitle: "Subscribed",
  subscribedEmpty: "You are not subscribed to anything yet.",
  inbox: "Inbox",
  unknownActor: "Someone",
  notificationKinds: {
    assigned: "assigned you",
    mentioned: "mentioned you",
    commented: "commented",
    status_changed: "changed the status",
    agent_lease: "updated an agent lease",
  },
};

const homeIssue = (id: number, title: string) => ({
  id: String(id),
  key: `RMK-${id}`,
  unsynced: false,
  title,
  priority: 2 as const,
  statusName: "In Progress",
  statusCategory: "started" as const,
  labels: [{ name: "sync", color: "#7C9BEA" }],
  assigneeName: "Cris Sot",
  updatedAt: NOW,
  lease: null,
});

const notification = (id: string, title: string) => ({
  id,
  actorName: "Bob Lee",
  kind: "assigned" as const,
  bucket: "waiting" as const,
  issueId: `issue-${id}`,
  issueKey: "RMK-7",
  issueTitle: title,
  preview: "Can you take the retry path?",
  readAt: null,
  createdAt: NOW,
});

function Home() {
  return (
    <HomeView
      title="Rumik Core"
      loading={false}
      intro={{ dateLabel: "Friday 18 December", greeting: "Good morning, Cris", summary: "2 open" }}
      nowMs={NOW}
      formatAgo={() => "6m"}
      filter="sprints"
      issues={[
        {
          id: "started",
          name: "In Progress",
          category: "started",
          items: [homeIssue(11, "Tiered local-first sync"), homeIssue(12, "Lease heartbeat")],
        },
      ]}
      issueCount={2}
      drafts={[]}
      waitingOnYou={[notification("a", "Retry the publish")]}
      subscribed={[notification("b", "Docs bank export")]}
      sprints={[
        {
          id: "sp1",
          teamKey: "WEB",
          teamName: "Web",
          label: "Sprint 4: Hardening",
          startsOn: "2026-12-14",
          endsOn: "2026-12-27",
          daysLeft: 9,
          total: 8,
          done: 3,
        },
      ]}
      copy={HOME_COPY}
      keys={{ createIssue: ["C"], search: ["Ctrl", "K"] }}
      runUrlMode="text"
      onSearch={noop}
      onOpenIssue={noop}
      onOpenDoc={noop}
      onOpenSprint={noop}
      onOpenNote={noop}
    />
  );
}

const sprint = (id: string, label: string, state: "upcoming" | "active" | "ended" | "closed") => ({
  id,
  label,
  name: null,
  startsOn: "2026-12-14",
  endsOn: "2026-12-27",
  state,
  issueCount: 8,
  unfinishedCount: 3,
  nextLabel: "Sprint 5",
});

function Inbox() {
  const item = (id: string, readAt: number | null) => ({
    id,
    actorName: "Ana Ruiz",
    kind: "mentioned" as const,
    bucket: "waiting" as const,
    issueId: id,
    teamKey: "DEV",
    issueKey: "RMK-19",
    issueTitle: "Publish review diff",
    preview: "@Cris can you check the merge?",
    readAt,
    createdAt: NOW,
  });
  return (
    <Page>
      <Column wide>
        <InboxView
          loading={false}
          items={[item("1", null), item("2", NOW)]}
          unreadCount={1}
          nowMs={NOW}
          formatAgo={() => "2h"}
          onOpenIssue={noop}
          onMarkRead={noop}
          onMarkUnread={noop}
          onMarkAllRead={noop}
          onArchive={noop}
        />
      </Column>
      <Column wide>
        <SprintsPanel
          sprints={[
            sprint("1", "Sprint 4: Hardening", "active"),
            sprint("2", "Sprint 3", "closed"),
          ]}
          zone="America/Lima"
          defaultDraft={{ name: null, startsOn: "2026-12-28", endsOn: "2027-01-10" }}
          canManage
          onCreate={noop}
          onUpdate={noop}
          onArchive={noop}
          onClose={noop}
        />
      </Column>
    </Page>
  );
}

const WS = {
  identity: {
    name: "Acme",
    logoUrl: null,
    authMethods: ["password", "google"] as const,
    signup: "open" as const,
  },
  deploymentOrigin: "https://happy-otter-123.convex.site",
  displayMode: "self-hosted" as const,
  host: "happy-otter-123.convex.site",
};

function Auth() {
  return (
    <Page>
      <Column>
        <WorkspaceChooserCard
          entries={[
            {
              id: "cloud",
              name: "Rumik Cloud",
              logoUrl: null,
              deploymentOrigin: "https://cloud-otter-123.convex.site",
              displayMode: "cloud",
              host: "cloud-otter-123.convex.site",
              lastEmail: "ada@example.com",
              signedIn: true,
            },
            {
              id: "self",
              name: "Acme",
              logoUrl: null,
              deploymentOrigin: WS.deploymentOrigin,
              displayMode: "self-hosted",
              host: WS.host,
              lastEmail: null,
              signedIn: false,
            },
          ]}
          onSelect={noop}
          onCopyAddress={noop}
          onRemove={noop}
          onAdd={noop}
          onCreateCloudWorkspace={noop}
        />
      </Column>
      <Column>
        <WorkspaceSignInCard
          {...WS}
          hasWorkspace
          onSignIn={noop}
          onGoogleSignIn={noop}
          onForgotPassword={noop}
          onSwitchWorkspace={noop}
        />
      </Column>
      <Column>
        <WorkspaceJoinCard
          result={{ status: "found", ...WS }}
          onFind={noop}
          onContinue={noop}
          onBack={noop}
        />
      </Column>
      <Column>
        <WorkspaceInviteCard
          {...WS}
          preview={{
            workspaceName: "Rumik Core",
            role: "member",
            invitedByName: "Cristian",
            emailHint: "a***@example.com",
            expired: false,
            teamNames: ["Engineering"],
          }}
          onCreateAccount={noop}
          onGoogleSignIn={noop}
          onBack={noop}
        />
      </Column>
    </Page>
  );
}

function Members() {
  return (
    <Page>
      <div {...stylex.props(styles.full)}>
        <MembersSettings
          viewerId="m1"
          viewerRole="owner"
          members={[
            {
              id: "m1",
              displayName: "Cris Sot",
              email: "cris@example.com",
              role: "owner",
              status: "active",
              teams: [{ id: "t1", key: "DEV" }],
            },
            {
              id: "m2",
              displayName: "Ana Ruiz",
              email: "ana@example.com",
              role: "member",
              status: "suspended",
              teams: [{ id: "t2", key: "DS" }],
            },
          ]}
          agentCount={1}
          invitations={[
            {
              id: "i1",
              email: "bo@example.com",
              role: "member",
              teams: [{ id: "t1", key: "DEV" }],
              expired: false,
              invitedBy: "Cris Sot",
              link: "https://example.com/join",
              expiresLabel: "expires in 6 days",
            },
          ]}
          teamOptions={[{ id: "t1", key: "DEV", name: "Engineering" }]}
          createdLink="https://example.com/join/abc"
          createdNotice="Email is not configured. Copy the link."
          capabilities={{
            rows: [
              {
                id: "write",
                action: "Write in a team",
                cells: { owner: { can: true, condition: "after joining" }, member: { can: true } },
              },
            ],
            roles: [
              { id: "owner", label: "Owner" },
              { id: "member", label: "Member" },
            ],
          }}
          onInvite={noop}
          onChangeRole={noop}
          onSuspend={noop}
          onReactivate={noop}
          onRemove={noop}
          onRevokeInvitation={noop}
          onCopyLink={noop}
        />
      </div>
    </Page>
  );
}

const doc = (number: number, scopeKey: string, title: string, minutesAgo: number): DocRow => ({
  id: `d${number}`,
  number,
  scopeKey,
  title,
  status: "draft",
  ownerMemberId: "me",
  tags: [],
  updatedAt: NOW - minutesAgo * 60_000,
});
const section = (
  kind: ExplorerSection["kind"],
  scopeKey: string,
  numbers: number[],
): ExplorerSection => ({
  kind,
  title: scopeKey,
  scopeKey,
  nodes: numbers.map((n) => ({
    kind: "doc",
    id: `d${n}`,
    label: "",
    key: `DOC-${n}`,
    status: "draft",
  })),
});

function Landing({ empty }: { empty?: boolean }) {
  const docs = empty
    ? []
    : [doc(1, "ws", "Onboarding guide", 180), doc(2, "user:me", "Private notes", 3000)];
  return (
    <DocsLanding
      explorer={{
        state: "ready",
        complete: true,
        memberId: "me",
        docs,
        sections: [
          section("workspace", "ws", empty ? [] : [1]),
          section("drafts", "user:me", empty ? [] : [2]),
        ],
        folders: [],
        teams: [],
      }}
      offline={false}
      onNewDoc={noop}
      onImport={noop}
      onSearch={noop}
      onOpen={noop}
      onOpenTable={noop}
      newMenuKeys="N"
      commandMenuKeys="⌘K"
      now={NOW}
    />
  );
}

function Import() {
  return (
    <MarkdownImportDialog
      open
      onOpenChange={noop}
      destinations={[
        { scopeKey: "user:me", kind: "drafts", label: "Drafts", folders: [], existingTitles: [] },
        {
          scopeKey: "team:dev",
          kind: "team",
          label: "Engineering",
          folders: [{ id: "f", label: "Specs" }],
          existingTitles: [],
        },
      ]}
      online
      onImportFile={resolved}
    />
  );
}

const ROW_MENU_FOLDERS = [
  { id: "architecture", name: "Architecture" },
  { id: "decisions", name: "Decisions", parentFolderId: "architecture" },
  { id: "design", name: "Design" },
  { id: "runbooks", name: "Runbooks" },
  { id: "releases", name: "Releases", parentFolderId: "runbooks" },
];

const ROW_MENU_SECTIONS: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    folders: ROW_MENU_FOLDERS,
    nodes: [
      {
        kind: "folder",
        id: "architecture",
        label: "Architecture",
        children: [
          { kind: "doc", id: "d1", label: "Sync engine", key: "DOC-1", status: "published" },
          {
            kind: "folder",
            id: "decisions",
            label: "Decisions",
            children: [
              { kind: "doc", id: "d2", label: "Local first", key: "DOC-2", status: "published" },
              {
                kind: "doc",
                id: "d3",
                label: "One menu builder",
                key: "DOC-3",
                status: "draft",
              },
            ],
          },
        ],
      },
      { kind: "folder", id: "design", label: "Design", children: [] },
      {
        kind: "folder",
        id: "runbooks",
        label: "Runbooks",
        children: [
          {
            kind: "folder",
            id: "releases",
            label: "Releases",
            children: [
              {
                kind: "doc",
                id: "d4",
                label: "Release steps",
                key: "DOC-4",
                status: "published",
              },
            ],
          },
        ],
      },
      { kind: "doc", id: "d5", label: "Welcome", key: "DOC-5", status: "published" },
    ],
  },
];

const ROW_MENU_ACTIONS: DocsRowActions = {
  writeBlock: null,
  onRenameDoc: resolved,
  onMoveDoc: noop,
  onDeleteDoc: noop,
  onRenameFolder: resolved,
  onMoveFolder: noop,
  onDeleteFolder: noop,
};

function RowMenus() {
  return (
    <div style={{ display: "flex", gap: 32, padding: 24 }}>
      <div style={{ width: 280, height: 620 }}>
        <DocsExplorerSidebar
          sections={ROW_MENU_SECTIONS}
          selectedDocId={null}
          compact={false}
          canCompact={false}
          onCompactChange={noop}
          sort="name"
          onSortChange={noop}
          onSelectDoc={noop}
          onNewDoc={noop}
          onCreateFolder={noop}
          rowActions={ROW_MENU_ACTIONS}
        />
      </div>
    </div>
  );
}

function esUiText(key: string): string {
  const value = key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node !== null && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      es.ui,
    );
  return typeof value === "string" ? value : key;
}

function formatIcu(message: string, values: Record<string, string | number> = {}): string {
  const plural = /^\{(\w+), plural, one \{([\s\S]*?)\} other \{([\s\S]*?)\}\}$/.exec(message);
  if (plural !== null) {
    const count = Number(values[plural[1]!]);
    const branch = count === 1 ? plural[2]! : plural[3]!;
    return branch
      .replace(/#/g, String(count))
      .replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
  }
  return message.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ""));
}

const ES_COPY = localizeCopy(UI_COPY, {
  text: esUiText,
  format: (key, values) => formatIcu(esUiText(key), values),
});

const FIX_SECTIONS: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    folders: [
      { id: "architecture", name: "Architecture" },
      { id: "design", name: "Design" },
    ],
    nodes: [
      {
        kind: "folder",
        id: "architecture",
        label: "Architecture",
        children: [
          { kind: "doc", id: "d1", label: "Sync engine", key: "DOC-1", status: "published" },
        ],
      },
      { kind: "folder", id: "design", label: "Design", children: [] },
    ],
  },
];

const DEPTH_CHAIN = Array.from({ length: 8 }, (_, index) => ({
  id: `l${index}`,
  name: `L${index}`,
  ...(index === 0 ? {} : { parentFolderId: `l${index - 1}` }),
}));

const depthNode = (index: number): DocsExplorerSectionView["nodes"][number] => ({
  kind: "folder",
  id: `l${index}`,
  label: `L${index}`,
  children: index < 7 ? [depthNode(index + 1)] : [],
});

const DEPTH_SECTIONS: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    folders: [...DEPTH_CHAIN, { id: "other", name: "Other" }],
    nodes: [depthNode(0), { kind: "folder", id: "other", label: "Other", children: [] }],
  },
];

function RowMenuFixes() {
  const state = new URLSearchParams(window.location.search).get("state");
  const sections = state === "depth" ? DEPTH_SECTIONS : FIX_SECTIONS;
  const actions: DocsRowActions =
    state === "offline"
      ? { ...ROW_MENU_ACTIONS, writeBlock: "Changing docs needs a connection." }
      : state === "admin" || state === "spanish"
        ? {
            ...ROW_MENU_ACTIONS,
            folderBlock: () => "Only an admin can change workspace folders.",
          }
        : ROW_MENU_ACTIONS;
  const spanishActions: DocsRowActions = {
    ...ROW_MENU_ACTIONS,
    folderBlock: () => "Solo un administrador puede cambiar las carpetas del espacio de trabajo.",
  };
  const sidebar = (
    <div style={{ width: 300, height: 560 }}>
      <DocsExplorerSidebar
        sections={sections}
        selectedDocId={null}
        compact={false}
        canCompact={state === "options"}
        onCompactChange={noop}
        sort="name"
        onSortChange={noop}
        onSelectDoc={noop}
        onNewDoc={noop}
        onCreateFolder={noop}
        rowActions={state === "spanish" ? spanishActions : actions}
      />
    </div>
  );
  return (
    <div style={{ display: "flex", gap: 32, padding: 24 }}>
      {state === "spanish" ? (
        <UiCopyProvider copy={ES_COPY} locale="es">
          {sidebar}
        </UiCopyProvider>
      ) : (
        sidebar
      )}
    </div>
  );
}

function Choice() {
  const entry = (id: string, scopeLabel: string) => ({
    id,
    key: `DOC-${id}`,
    title: "Runbook",
    scopeKey: scopeLabel,
    scopeLabel,
    shared: false,
    duplicateTitle: true,
  });
  return (
    <DocumentChoiceDialog
      request={{
        kind: "choose",
        title: "Runbook",
        candidates: [entry("2", "Core"), entry("3", "Web")],
      }}
      onCancel={noop}
      onChoose={noop}
      onCreate={resolved}
    />
  );
}

function Handoff() {
  return (
    <AgentHandoffDialog
      open
      onOpenChange={noop}
      labels={{
        title: "Hand off to an agent",
        description: "Copy the command and paste it into your agent.",
        textLabel: "Command",
        copy: "Copy",
        copied: "Copied",
        close: "Close",
        keyLabel: "Issue key",
        keyHint: "Like RMK-12",
        keyInvalid: "Not an issue key",
        audioOption: "Include the audio file",
      }}
      text="rumik issue show RMK-11"
      onTextChange={noop}
      onCopy={resolved}
      keyField={{ value: "RMK-11", onChange: noop, valid: true }}
      audioOption={{ path: "~/Rumik/audio/sample.ogg", checked: true, onCheckedChange: noop }}
    />
  );
}

/** "Discuss with AI" on a long note, with the hint and the message after opening an app. */
function DiscussNote() {
  const line = "[00:12] THEM: We could move the launch to Friday and tell the team today.\n";
  return (
    <AgentHandoffDialog
      open
      onOpenChange={noop}
      labels={{
        title: "Discuss with AI",
        description:
          "This is the whole note, with its transcripts. Edit it if you like, then copy it into any AI, or open an app with it already written. Nothing is sent until you send it there.",
        textLabel: "Text for the AI",
        copy: "Copy as context",
        copied: "Copied",
        close: "Close",
        audioOption:
          "Also mention the audio file. Only an app on this computer that can open files can use it:",
      }}
      text={`I want to discuss the note below with you.\n\n# Weekly sync\n\n${line.repeat(80)}`}
      onTextChange={noop}
      onCopy={resolved}
      audioOption={{
        path: "~/Rumik/note-audio/sample/note/part-1.opus",
        checked: false,
        onCheckedChange: noop,
      }}
      openIn={{
        label: "Open in",
        apps: [
          { id: "claudeCode", name: "Claude Code" },
          { id: "claudeDesktop", name: "Claude Desktop" },
          { id: "codex", name: "Codex" },
        ],
        onOpen: noop,
        hint: "Too long to prefill in Claude Code: it opens empty and you paste the text.",
        status: {
          text: "Codex is opening with the text written. Review it and send it there. If nothing opens, paste it: it is already copied.",
          failed: false,
        },
      }}
    />
  );
}

function CloseSprint() {
  return (
    <SprintCloseDialog
      sprint={{ id: "1", label: "Sprint 4", unfinishedCount: 3, nextLabel: "Sprint 5" }}
      copy={DEFAULT_SPRINTS_COPY}
      onConfirm={noop}
      onCancel={noop}
    />
  );
}

function Notes() {
  const note = (content: unknown[]) => ({ rev: 1, content: { type: "doc", content } });
  return (
    <Page>
      <div {...stylex.props(styles.note)}>
        <NoteToolbar capture={{ onVoice: noop, onMeeting: noop }} onCommand={noop} />
        <DescriptionEditorView
          presentation="page"
          heading={null}
          ariaLabel="Note body"
          body={note([
            {
              type: "recordingBlock",
              attrs: {
                recordingId: "rec-1",
                kind: "meeting",
                title: "Weekly sync",
                durationMs: 372_000,
                lines: [
                  { speaker: "me", text: "We publish on Friday.", offsetMs: 2000 },
                  { speaker: "them", text: "The retry path still needs a test.", offsetMs: 9000 },
                ],
              },
            },
          ])}
          onSave={async () => ({ status: "saved", rev: 2 })}
          onReload={async () => undefined}
          onNotify={noop}
          recordingBlock={{
            active: {
              recordingId: "rec-1",
              phase: "listening",
              kind: "meeting",
              startedAt: 0,
              baseMs: 0,
              elapsedMs: 41_000,
              resumedAt: null,
            },
            onRecord: noop,
            onStop: noop,
            onPause: noop,
          }}
        />
        <EmptyNoteStart capture={{ onVoice: noop, onMeeting: noop }} onWrite={noop} />
      </div>
    </Page>
  );
}

function Onboarding() {
  const step = new URLSearchParams(window.location.search).get("step") as StepId | null;
  return (
    <OnboardingFlowView
      sessionName="Cris"
      email="cris@example.com"
      host="app.rumik.dev"
      webUrl="https://app.rumik.dev"
      siteUrl="https://site.example.com"
      inviteLinkForToken={(token) => `https://app.rumik.dev/join#${token}`}
      {...(step === null
        ? {}
        : {
            step,
            resumeWorkspace: {
              workspaceId: "w1",
              slug: "rumik-core",
              name: "Rumik Core",
              issuePrefix: "RMK",
              timezone: "America/Lima",
              me: { displayName: "Cris" },
            },
            teams: [{ teamId: "t1", name: "Engineering", key: "ENG" }],
          })}
      actions={{
        createWorkspace: async () => ({ workspaceId: "w1", slug: "rumik-core" }),
        createTeam: resolved,
        createInvitation: async () => ({ token: "t" }),
        updateGettingStarted: resolved,
      }}
      onNotify={noop}
      onNavigateStep={noop}
      onComplete={noop}
    />
  );
}

function CodeBlocks() {
  const pageBody = {
    rev: 1,
    content: {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Code block" }] },
        {
          type: "codeBlock",
          attrs: { language: "ts" },
          content: [
            {
              type: "text",
              text: '// Moves a folder, or puts it at the top level\nexport async function moveFolder(id, parentId) {\n  await updateFolder({ folderId: id, parentFolderId: parentId });\n  return "moved";\n}',
            },
          ],
        },
        {
          type: "codeBlock",
          attrs: { language: "bash" },
          content: [{ type: "text", text: "bun run verify" }],
        },
        {
          type: "codeBlock",
          attrs: { language: "zig" },
          content: [{ type: "text", text: "const answer: u8 = 42;" }],
        },
        {
          type: "codeBlock",
          attrs: { language: null },
          content: [{ type: "text", text: "plain fence text" }],
        },
      ],
    },
  };
  const composerBody = {
    type: "doc",
    content: [
      {
        type: "codeBlock",
        attrs: { language: "bash" },
        content: [{ type: "text", text: "bun run verify" }],
      },
    ],
  };
  const readOnlyBlocks = [
    {
      type: "codeBlock",
      attrs: { language: "ts" },
      content: [{ type: "text", text: "const value: number = 42;\nconsole.log(value);" }],
    },
    {
      type: "codeBlock",
      attrs: { language: "zig" },
      content: [{ type: "text", text: "const answer: u8 = 42;" }],
    },
    {
      type: "codeBlock",
      attrs: { language: null },
      content: [{ type: "text", text: "plain fence text" }],
    },
  ];
  return (
    <Page>
      <Column wide>
        <DescriptionEditorView
          presentation="page"
          heading={null}
          ariaLabel="Doc body"
          noun="doc"
          body={pageBody as never}
          onSave={resolved as never}
          onReload={resolved as never}
          onNotify={noop}
        />
      </Column>
      <Column wide>
        <ComposerDescriptionEditor
          initialContent={composerBody}
          onChange={noop}
          ariaLabel="Description"
        />
      </Column>
      <Column wide>
        <DocBlocksView blocks={readOnlyBlocks as never} />
      </Column>
    </Page>
  );
}

export const GALLERY = {
  "gallery-parts": Parts,
  "gallery-home-screen": () => <NewHome />,
  "gallery-home-screen-busy": () => <NewHome state="busy" />,
  "gallery-home-screen-empty": () => <NewHome state="empty" />,
  "gallery-home-screen-new": () => <NewHome state="new" />,
  "gallery-home": Home,
  "gallery-inbox": Inbox,
  "gallery-auth": Auth,
  "gallery-members": Members,
  "gallery-docs-landing": () => <Landing />,
  "gallery-docs-empty": () => <Landing empty />,
  "gallery-row-menus": RowMenus,
  "gallery-row-menu-fixes": RowMenuFixes,
  "gallery-import": Import,
  "gallery-choice": Choice,
  "gallery-handoff": Handoff,
  "gallery-discuss-note": () => <DiscussNote />,
  "gallery-close-sprint": CloseSprint,
  "gallery-notes": Notes,
  "gallery-onboarding": Onboarding,
  "gallery-code-block": CodeBlocks,
} as const;
