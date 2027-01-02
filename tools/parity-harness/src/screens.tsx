import * as stylex from "@stylexjs/stylex";
import { useCallback, useState, type ReactNode } from "react";
import { useIssueCalendar } from "@rumik/sync-react";
import { LONG_DOC } from "./reading-fixture";
import {
  AppShell,
  Button,
  SyncFooter,
  ViewActions,
  RumikMark,
  DescriptionEditorView,
  DisplayMenu,
  DraftBar,
  DraftsToggle,
  DocInspectorDrawer,
  DocsExplorerSidebar,
  DocsScreenLayout,
  type DocsExplorerSectionView,
  FilterMenu,
  Input,
  IssueBoard,
  IssueCalendar,
  IssueDocsSection,
  IssuePeek,
  IssuePeekActivity,
  IssuePeekBody,
  IssuePeekDescription,
  IssuePeekHeader,
  IssuePeekProperties,
  IssuePeekTitle,
  IssueList,
  IssueRow,
  IssueSubIssues,
  IssuesScreenLayout,
  LayoutToggle,
  LeaseChip,
  NewIssueDialog,
  PriorityIcon,
  RumikSidebar,
  RumikSidebarBody,
  RumikSidebarFooter,
  RumikSidebarHeader,
  RumikSidebarNav,
  RumikSidebarSearch,
  RumikSidebarSwitcher,
  RumikSidebarThemeToggle,
  ScopeChip,
  StatusGlyph,
  ViewTabs,
  ActiveFilterChips,
  buildWorkspaceNav,
  type FilterMenuGroup,
  type NavResolver,
  type Priority,
  type SubIssue,
} from "@rumik/web-ui";
import {
  HUES,
  ISSUES,
  PEEK_ACTIVITY,
  PEEK_ID,
  PEEK_SUBS,
  PROJECTS,
  SAMPLE_PRIORITY_NAMES,
  TEAM,
  type SampleIssue,
} from "./fixtures";
import { BOARD_COLUMNS, BOARD_ITEMS, STATUSES } from "./board-model";

const noop = () => {};
const LEASE_EXPIRES = Date.now() + 14 * 60_000;

/** The `C` hint on the New issue button, copied from the web app's markup (harness only). */
const harnessHint = stylex.create({
  hint: {
    fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
    fontSize: "11px",
    marginLeft: "6px",
    opacity: 0.7,
  },
}).hint;

const harnessSearchStyles = stylex.create({
  search: { alignItems: "center", display: "flex", flex: "0 1 180px", minWidth: 0, width: "180px" },
  input: { minWidth: 0, width: "100%" },
});

const statusOf = (col: SampleIssue["col"]) => STATUSES.find((s) => s.name === col)!;

const PRESETS = [
  { id: "all", label: "All issues" },
  { id: "active", label: "Active" },
  { id: "attention", label: "Needs attention" },
  { id: "agents", label: "Ready for agents" },
];
const SAVED = [{ id: "mine", label: "My active work", newer: false }];

function Sidebar() {
  const sections = buildWorkspaceNav({
    teams: [
      { id: TEAM.id, key: TEAM.key, name: TEAM.name },
      { id: "design", key: "DS", name: "Design" },
      { id: "marketing", key: "MR", name: "Marketing" },
      { id: "onboarding", key: "DO", name: "Dev Onboarding" },
      { id: "finance", key: "DF", name: "Dev Finance" },
    ],
    openIssues: new Map([[TEAM.id, 22]]),
    draft: { id: "auth-sync", name: "Auth & sync refactor", count: 3, teamId: TEAM.id },
    current: { kind: "team-issues", teamId: TEAM.id },
    options: { home: false, settings: false, integrations: false, usage: false },
  });
  const resolve: NavResolver = () => ({ href: "#" });
  return (
    <RumikSidebar>
      <RumikSidebarHeader
        switcher={
          <RumikSidebarSwitcher name="Rumik Core" mark={<RumikMark size={18} />}>
            {null}
          </RumikSidebarSwitcher>
        }
        onCompose={noop}
      />
      <RumikSidebarSearch onOpen={noop} />
      <RumikSidebarBody>
        <RumikSidebarNav sections={sections} resolve={resolve} />
      </RumikSidebarBody>
      <RumikSidebarFooter trailing={<RumikSidebarThemeToggle theme="dark" onChange={noop} />}>
        <SyncFooter
          status={{ state: "idle", pending: 0, rejected: 0 }}
          items={[]}
          reasonOf={() => ""}
          onCopy={() => Promise.resolve()}
          onDismiss={noop}
        />
      </RumikSidebarFooter>
    </RumikSidebar>
  );
}

const FILTER_GROUPS: FilterMenuGroup[] = [
  {
    field: "status",
    label: "Status",
    options: STATUSES.map((s) => ({ value: s.name, label: s.name })),
    selected: ["Backlog", "In Progress", "In Review"],
  },
  {
    field: "assignee",
    label: "Assignee",
    options: [
      { value: "me", label: "Me" },
      { value: "mk", label: "Mika K." },
      { value: "al", label: "Ana L." },
      { value: "claude", label: "Claude · agent" },
      { value: "none", label: "Unassigned" },
    ],
    selected: ["me"],
  },
  {
    field: "priority",
    label: "Priority",
    options: SAMPLE_PRIORITY_NAMES.map((name, value) => ({ value: String(value), label: name })),
    selected: [],
  },
  {
    field: "project",
    label: "Project",
    options: Object.keys(PROJECTS).map((name) => ({ value: name, label: name })),
    selected: [],
  },
  {
    field: "labels",
    label: "Labels",
    options: Object.keys(HUES).map((name) => ({ value: name, label: name })),
    selected: [],
  },
  {
    field: "agent",
    label: "Agent",
    options: [
      { value: "ready", label: "Ready for agents" },
      { value: "leased", label: "Leased now" },
      { value: "none", label: "No agent" },
    ],
    selected: [],
  },
  {
    field: "draft",
    label: "Draft state",
    options: [
      { value: "mine", label: "In my private draft" },
      { value: "live", label: "Live only" },
    ],
    selected: [],
  },
  {
    field: "updated",
    label: "Updated",
    options: [
      { value: "today", label: "Today" },
      { value: "7d", label: "Past 7 days" },
      { value: "30d", label: "Past 30 days" },
    ],
    selected: [],
  },
];

function Toolbar({
  filters,
  layout,
}: {
  filters: FilterMenuGroup[];
  layout: "board" | "list" | "calendar";
}) {
  return (
    <IssuesScreenLayout.Toolbar
      start={
        <>
          <FilterMenu groups={filters} onChange={noop} onClear={noop} />
          <ActiveFilterChips groups={filters} onChange={noop} />
        </>
      }
      end={
        <>
          <ViewActions
            views={SAVED}
            selectedId="all"
            ready
            canSave={false}
            dirty={false}
            onReset={noop}
            onSave={() => Promise.resolve()}
            onRename={() => Promise.resolve()}
            onArchive={() => Promise.resolve()}
          />
          <ScopeChip scope="team" teamLabel="Dev team" />
          <LayoutToggle value={layout} boardOffered onChange={noop} />
          <DisplayMenu groupBy="status" orderBy="manual" onChange={noop} />
          <div {...stylex.props(harnessSearchStyles.search)}>
            <Input
              aria-label="Search issues"
              placeholder="Search issues"
              {...stylex.props(harnessSearchStyles.input)}
            />
          </div>
        </>
      }
    />
  );
}

function Header({ selected }: { selected: string }) {
  return (
    <IssuesScreenLayout.Header
      teamName={TEAM.name}
      teamKey={TEAM.key}
      tabs={
        <ViewTabs
          presets={PRESETS}
          views={SAVED}
          counts={{ attention: 9, agents: 5, mine: 6 }}
          selectedId={selected}
          onSelect={noop}
          onAdd={noop}
        />
      }
      actions={
        <>
          <DraftsToggle checked onChange={noop} />
          <Button size="sm" onClick={noop}>
            New issue
            <span {...stylex.props(harnessHint)}>C</span>
          </Button>
        </>
      }
    />
  );
}

function Peek({ description }: { description?: ReactNode }) {
  const issue = ISSUES.find((i) => i.id === PEEK_ID)!;
  const status = statusOf(issue.col);
  const priorityOptions = SAMPLE_PRIORITY_NAMES.map((name, value) => ({
    value: String(value),
    label: name,
    icon: <PriorityIcon priority={value as Priority} />,
  }));
  const statusOptions = STATUSES.map((s) => ({
    value: s.id,
    label: s.name,
    icon: <StatusGlyph category={s.category} label={s.name} />,
  }));
  return (
    <IssuePeek>
      <IssuePeekHeader
        position={{ index: 9, total: 16 }}
        onClose={noop}
        onPrevious={noop}
        onNext={noop}
        onCopyLink={noop}
      >
        {null}
      </IssuePeekHeader>
      <IssuePeekBody>
        <IssuePeekTitle identifier={issue.id} title={issue.title} onCommit={noop} />
        <IssuePeekProperties
          status={{ value: status.id, options: statusOptions, onChange: noop }}
          priority={{ value: "1", options: priorityOptions, onChange: noop }}
          assignee={{
            value: "",
            options: [{ value: "", label: "Unassigned" }],
            onChange: noop,
          }}
          lease={<LeaseChip agentName="Claude" expiresAt={LEASE_EXPIRES} runUrlMode="text" />}
          onReleaseLease={noop}
          labels={{
            value: [issue.tag],
            options: Object.keys(HUES).map((name) => ({ value: name, label: name })),
            onChange: noop,
          }}
          project={{
            value: issue.project,
            options: Object.keys(PROJECTS).map((name) => ({ value: name, label: name })),
            onChange: noop,
          }}
          estimate={{
            value: issue.est,
            options: [{ value: issue.est, label: issue.est }],
            onChange: noop,
          }}
          dates={{ startDate: null, dueDate: null, onChange: noop }}
        />
        <IssueDocsSection
          specDocId="spec-11"
          docIds={["doc-crdts"]}
          candidates={[
            {
              id: "spec-11",
              key: "DOC-11",
              title: "Tiered sync",
              source: "team",
              teamId: TEAM.id,
              folderPath: ["Specs"],
              tags: [],
            },
            {
              id: "doc-crdts",
              key: "DOC-12",
              title: "Why we left CRDTs",
              source: "team",
              teamId: TEAM.id,
              folderPath: ["ADRs"],
              tags: [],
            },
          ]}
          teamNames={{ [TEAM.id]: TEAM.name }}
          docHref={(id) => `#/docs/${id}`}
          onOpenDoc={noop}
          onSave={noop}
        />
        <IssuePeekDescription>
          {description ?? <p style={{ margin: 0 }}>{issue.desc}</p>}
        </IssuePeekDescription>
        <IssueSubIssues
          issues={PEEK_SUBS.map((sub): SubIssue => ({
            id: sub.id,
            token: sub.key,
            key: sub.key,
            title: sub.title,
            statusName: sub.done ? "Done" : "Todo",
            statusCategory: sub.done ? "completed" : "unstarted",
          }))}
          onOpen={noop}
        />
        <IssuePeekActivity rows={PEEK_ACTIVITY.map((row) => ({ ...row, time: row.time }))} />
      </IssuePeekBody>
    </IssuePeek>
  );
}

function DraftBarSample() {
  return (
    <DraftBar
      name="Auth & sync refactor"
      summary={{ text: "+1 new · 2 edited", total: 3 }}
      busy={false}
      onDiscard={noop}
      onPublish={noop}
      message={null}
    />
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <AppShell fill sidebar={<Sidebar />}>
      {children}
    </AppShell>
  );
}

export function BoardScreen() {
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <Toolbar filters={FILTER_GROUPS.map((g) => ({ ...g, selected: [] }))} layout="board" />
        <IssuesScreenLayout.Content peek={<Peek />}>
          <IssueBoard
            columns={BOARD_COLUMNS}
            ordering="manual"
            selectedId={PEEK_ID}
            onMove={noop}
            onOpen={noop}
          />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <DraftBarSample />
    </Shell>
  );
}

export function NewIssueScreen() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <BoardScreen />
      <NewIssueDialog
        open={open}
        onOpenChange={setOpen}
        teamName={TEAM.name}
        teamKey={TEAM.key}
        statuses={STATUSES}
        initialStatusId={statusOf("Todo").id}
        labels={Object.keys(HUES).map((name) => ({ id: name, name }))}
        members={[{ memberId: "me", displayName: "Cris S.", status: "active" }]}
        projects={Object.keys(PROJECTS).map((name) => ({ id: name, name }))}
        draftMode={false}
        newId={() => "harness"}
        initialValues={{ title: "Rotate device keys on rejoin" }}
        onSubmit={() => Promise.resolve()}
      />
    </>
  );
}

export function EmptyBoardScreen() {
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <Toolbar filters={FILTER_GROUPS.map((g) => ({ ...g, selected: [] }))} layout="board" />
        <IssuesScreenLayout.Content>
          <IssueBoard
            columns={STATUSES.map((status) => ({ status, items: [] }))}
            ordering="manual"
            onMove={noop}
            onOpen={noop}
            onAdd={noop}
          />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <DraftBarSample />
    </Shell>
  );
}

export function ListScreen() {
  const groups = STATUSES.map((status) => ({
    key: `status:${status.id}`,
    label: status.name,
    category: status.category,
    statusId: status.id,
    items: BOARD_ITEMS.filter((item) => item.statusId === status.id),
  }));
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <Toolbar filters={FILTER_GROUPS.map((g) => ({ ...g, selected: [] }))} layout="list" />
        <IssuesScreenLayout.Content>
          <div role="region" aria-label="Issue list" style={{ overflow: "auto", height: "100%" }}>
            <IssueList
              groups={groups}
              renderRow={(item) => <IssueRow {...item} onOpen={noop} />}
              onAdd={noop}
            />
          </div>
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <DraftBarSample />
    </Shell>
  );
}

export function FiltersScreen() {
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="mine" />
        <Toolbar filters={FILTER_GROUPS} layout="board" />
        <IssuesScreenLayout.Content>
          <IssueBoard columns={BOARD_COLUMNS} ordering="manual" onMove={noop} onOpen={noop} />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <DraftBarSample />
    </Shell>
  );
}

const editorProps = {
  body: { rev: 1, content: LONG_DOC },
  onSave: async () => ({ status: "saved" as const, rev: 2 }),
  onReload: async () => ({ rev: 2, content: LONG_DOC }),
  onNotify: noop,
};

/** The peek with a long migrated description, for the reading typography. */
export function ReadingPeekScreen() {
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <IssuesScreenLayout.Content
          peek={<Peek description={<DescriptionEditorView heading={null} {...editorProps} />} />}
        >
          <IssueBoard
            columns={BOARD_COLUMNS}
            ordering="manual"
            selectedId={PEEK_ID}
            onMove={noop}
            onOpen={noop}
          />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
    </Shell>
  );
}

/** The Docs page body, in a plain column. */
export function ReadingDocScreen() {
  return (
    <div style={{ height: "100%", overflow: "auto", padding: "40px 68px" }}>
      <DescriptionEditorView
        presentation="page"
        heading={null}
        ariaLabel="Document"
        noun="doc"
        {...editorProps}
      />
    </div>
  );
}

const DOC_SECTIONS: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    nodes: [
      {
        kind: "folder",
        id: "f-eng",
        label: "Engineering",
        children: [
          {
            kind: "doc",
            id: "d-sync",
            label: "Sync engine: tiered replication",
            key: "DOC-11",
            status: "published",
          },
          { kind: "doc", id: "d-outbox", label: "Outbox retries", key: "DOC-14", status: "draft" },
        ],
      },
      { kind: "folder", id: "f-ops", label: "Operations", children: [] },
      { kind: "doc", id: "d-handbook", label: "Handbook", key: "DOC-2", status: "published" },
    ],
  },
  {
    kind: "team",
    title: "RMK",
    scopeKey: "team:rmk",
    nodes: [
      { kind: "doc", id: "d-rfc", label: "RFC: scoped sync", key: "DOC-21", status: "in_review" },
    ],
  },
  {
    kind: "drafts",
    title: "MY DRAFTS",
    scopeKey: "user:me",
    nodes: [
      { kind: "doc", id: "d-idea", label: "Notes on retries", key: "DOC-30", status: "draft" },
    ],
  },
];

/** The v7 Editor screen: explorer, header, the doc page and the inspector, with sample data. */
export function DocsScreen({ mirror = false }: { mirror?: boolean }) {
  const [active, setActive] = useState<number | null>(1);
  return (
    <div style={{ height: "100%", width: "100%" }}>
      <DocsScreenLayout
        explorer={
          <DocsExplorerSidebar
            sections={DOC_SECTIONS}
            selectedDocId="d-sync"
            compact={false}
            canCompact={false}
            onCompactChange={noop}
            sort="updated"
            onSortChange={noop}
            newDocScopeKey="user:me"
            searchKeys="⌘K"
            onOpenTable={noop}
            backHref="#"
            inboxCount={2}
            agentsCount={1}
            onOpenSearch={noop}
            onSelectDoc={noop}
            onNewDoc={noop}
            onCreateFolder={noop}
            onImport={noop}
          />
        }
        header={{
          breadcrumb: ["RMK", "Docs", "Engineering", "DOC-11"],
          tab: "editor",
          onTabChange: noop,
          conflictCount: 0,
          revision: 12,
          sync: { label: "HOT · Convex OT · 2 editing", live: true },
          onShare: noop,
          inspectorOpen: true,
          onToggleInspector: noop,
        }}
      >
        <div style={{ display: "flex", flex: "1 1 0", minHeight: 0 }}>
          <div style={{ flex: "1 1 0", minWidth: 0, overflow: "auto", padding: "32px 68px" }}>
            <DescriptionEditorView
              presentation="page"
              heading={null}
              ariaLabel="Document"
              noun="doc"
              onActiveHeadingChange={setActive}
              {...editorProps}
            />
          </div>
          <DocInspectorDrawer
            outline={[
              { level: 1, text: "Sync engine: tiered replication", index: 0 },
              { level: 2, text: "Why a second look at the queue", index: 1 },
              { level: 3, text: "What the outbox keeps", index: 2 },
              { level: 3, text: "Steps to reproduce a stuck write", index: 3 },
            ]}
            activeHeading={active}
            properties={{
              status: { label: "Published", published: true },
              owner: "Ada Reyes",
              scope: "Workspace",
            }}
            revision={12}
            syncLabel="Online"
            presenceLabel="2 editing · live"
            {...(mirror
              ? {
                  mirror: {
                    label: "Mirrored",
                    active: true,
                    path: "workspace/Engineering/DOC-11-sync-engine.md",
                    copyText: "~/Rumik/workspace/Engineering/DOC-11-sync-engine.md",
                  },
                }
              : {})}
            linkedIssues={[
              {
                id: "i1",
                key: "RMK-11",
                title: "Tiered sync: HOT, WARM and COLD",
                statusName: "In Progress",
                statusCategory: "started",
                isSpec: true,
              },
              {
                id: "i2",
                key: "RMK-35",
                title: "Delta pull cursor survives an app restart",
                statusName: "In Progress",
                statusCategory: "started",
                isSpec: false,
              },
            ]}
            onOpenIssue={noop}
          />
        </div>
      </DocsScreenLayout>
    </div>
  );
}

export function DocsDesktopScreen() {
  return <DocsScreen mirror />;
}

type CalendarSample = {
  id: string;
  issueKey: string;
  title: string;
  statusCategory: "unstarted" | "started" | "review" | "completed";
  statusName: string;
  dueDate: string | null;
  startDate: string | null;
  priority: number;
  sortKey: string;
};

const calendarSample = (
  n: number,
  title: string,
  statusCategory: CalendarSample["statusCategory"],
  statusName: string,
  dueDate: string | null,
  priority = 3,
  startDate: string | null = null,
): CalendarSample => ({
  id: `c${n}`,
  issueKey: `DV-${n}`,
  title,
  statusCategory,
  statusName,
  dueDate,
  startDate,
  priority,
  sortKey: String(n).padStart(3, "0"),
});

// December 2026, the "today" of the harness is the 18th.
const CALENDAR_ITEMS: CalendarSample[] = [
  calendarSample(1, "Draft the release notes", "started", "In Progress", "2026-12-03", 2),
  calendarSample(2, "Fix the offline merge banner", "unstarted", "Todo", "2026-12-08"),
  calendarSample(3, "Review the sync outbox limits", "review", "In Review", "2026-12-08", 1),
  calendarSample(
    4,
    "Ship the desktop updater",
    "started",
    "In Progress",
    "2026-12-15",
    2,
    "2026-12-10",
  ),
  calendarSample(5, "Retire the old export", "completed", "Done", "2026-12-16"),
  calendarSample(6, "Agent lease expiry copy", "unstarted", "Todo", "2026-12-18", 1),
  calendarSample(7, "Quota warning at 80%", "started", "In Progress", "2026-12-18", 2),
  calendarSample(8, "Seed the demo workspace", "unstarted", "Todo", "2026-12-18"),
  calendarSample(9, "Docs bank search ranking", "unstarted", "Todo", "2026-12-18", 4),
  calendarSample(10, "Calendar: month grid", "review", "In Review", "2026-12-22", 2),
  calendarSample(11, "Holiday freeze checklist", "unstarted", "Todo", "2026-12-23"),
  calendarSample(12, "Year-end metrics", "unstarted", "Backlog", "2027-01-05"),
  calendarSample(13, "Rename the Backlog status", "unstarted", "Backlog", null),
  calendarSample(14, "Spike: calendar sync", "unstarted", "Backlog", null, 4),
  calendarSample(15, "Onboarding checklist", "unstarted", "Todo", null, 2),
];

export function CalendarScreen() {
  const [items, setItems] = useState(CALENDAR_ITEMS);
  const write = useCallback(
    async (item: CalendarSample, patch: { dueDate: string; startDate?: string }) => {
      setItems((current) =>
        current.map((row) => (row.id === item.id ? { ...row, ...patch } : row)),
      );
    },
    [],
  );
  const calendar = useIssueCalendar({ items, today: "2026-12-18", weekStartsOn: 1, write });
  const locked = new URLSearchParams(window.location.search).has("locked");
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <Toolbar filters={FILTER_GROUPS.map((g) => ({ ...g, selected: [] }))} layout="calendar" />
        <IssuesScreenLayout.Content>
          <IssueCalendar
            {...calendar}
            selectedId={undefined}
            moveBlock={() => (locked ? "You can view this team but not edit it" : null)}
            onOpen={noop}
          />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
    </Shell>
  );
}
