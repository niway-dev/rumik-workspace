import type { ReactNode } from "react";
import {
  AppShell,
  Button,
  DisplayMenu,
  DraftBar,
  DraftsToggle,
  FilterMenu,
  IssueBoard,
  IssuePeek,
  IssuePeekActivity,
  IssuePeekBody,
  IssuePeekDescription,
  IssuePeekHeader,
  IssuePeekProperties,
  IssuePeekTitle,
  IssueRow,
  IssueSubIssues,
  IssuesScreenLayout,
  LayoutToggle,
  LeaseChip,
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
  type BoardColumnData,
  type BoardCardItem,
  type FilterMenuGroup,
  type NavResolver,
  type Priority,
} from "@rumik/web-ui";
import {
  HUES,
  ISSUES,
  PEEK_ACTIVITY,
  PEEK_ID,
  PEEK_SUBS,
  PEOPLE,
  PROJECTS,
  SAMPLE_PRIORITY_NAMES,
  STATUS_CATEGORY,
  TEAM,
  type SampleIssue,
} from "./fixtures";

const noop = () => {};
const LEASE_EXPIRES = Date.now() + 14 * 60_000;

/** Column order and the glyph category of each status, as in the v5 board. */
const STATUSES = [
  { id: "backlog", name: "Backlog", category: STATUS_CATEGORY.Backlog },
  { id: "todo", name: "Todo", category: STATUS_CATEGORY.Todo },
  { id: "spec-review", name: "Spec Review", category: STATUS_CATEGORY["Spec Review"] },
  { id: "in-progress", name: "In Progress", category: STATUS_CATEGORY["In Progress"] },
  { id: "in-review", name: "In Review", category: STATUS_CATEGORY["In Review"] },
  { id: "done", name: "Done", category: STATUS_CATEGORY.Done },
];
const statusOf = (col: SampleIssue["col"]) => STATUSES.find((s) => s.name === col)!;

function toItem(issue: SampleIssue, index: number): BoardCardItem {
  const status = statusOf(issue.col);
  const isDraft = issue.id === "DRAFT";
  return {
    id: issue.id,
    statusId: status.id,
    sortKey: `a${index.toString().padStart(2, "0")}`,
    issueKey: isDraft ? null : issue.id,
    title: issue.title,
    statusCategory: status.category,
    statusName: status.name,
    priority: issue.prio,
    labels: issue.tag ? [{ name: issue.tag, color: HUES[issue.tag] ?? "#888" }] : [],
    assigneeName: issue.who === null ? null : (PEOPLE[issue.who] ?? null),
    parentName: issue.parent ?? null,
    project: { name: issue.project, color: PROJECTS[issue.project] ?? "#888" },
    subIssues: issue.sub ? { done: issue.sub[0], total: issue.sub[1] } : null,
    draft: issue.draft === "new",
    edited: issue.draft === "edit",
    unsynced: false,
    focusable: false,
    lease: issue.lease
      ? { agentName: "Claude", expiresAt: LEASE_EXPIRES, runUrlMode: "text" }
      : null,
  } as BoardCardItem;
}

const ITEMS = ISSUES.map(toItem);

function boardColumns(): BoardColumnData[] {
  return STATUSES.map((status) => ({
    status: { id: status.id, name: status.name, category: status.category },
    items: ITEMS.filter((item) => item.statusId === status.id),
  }));
}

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
        switcher={<RumikSidebarSwitcher name="Rumik Core">{null}</RumikSidebarSwitcher>}
        onCompose={noop}
      />
      <RumikSidebarSearch onOpen={noop} />
      <RumikSidebarBody>
        <RumikSidebarNav sections={sections} resolve={resolve} />
      </RumikSidebarBody>
      <RumikSidebarFooter trailing={<RumikSidebarThemeToggle theme="dark" onChange={noop} />}>
        Synced · r5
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

function Toolbar({ filters, layout }: { filters: FilterMenuGroup[]; layout: "board" | "list" }) {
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
          <ScopeChip scope="team" teamLabel="Dev team" />
          <LayoutToggle value={layout} boardOffered onChange={noop} />
          <DisplayMenu groupBy="status" orderBy="manual" onChange={noop} />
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
          </Button>
        </>
      }
    />
  );
}

function Peek() {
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
        fullPageHref="#"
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
          spec={{
            value: "spec-11",
            candidates: [{ id: "spec-11", key: "RMK-11-tiered-sync.md", title: "Tiered sync" }],
            onChange: noop,
          }}
        />
        <IssuePeekDescription>
          <p style={{ margin: 0 }}>{issue.desc}</p>
        </IssuePeekDescription>
        <IssueSubIssues
          issues={
            PEEK_SUBS.map((sub) => ({
              id: sub.id,
              token: sub.key,
              key: sub.key,
              title: sub.title,
              statusName: sub.done ? "Done" : "Todo",
              statusCategory: sub.done ? "completed" : "unstarted",
            })) as never
          }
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
      draftMode={false}
      onDraftModeChange={noop}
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
            columns={boardColumns()}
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

export function ListScreen() {
  const groups = STATUSES.map((status) => ({
    status,
    items: ITEMS.filter((item) => item.statusId === status.id),
  }));
  return (
    <Shell>
      <IssuesScreenLayout>
        <Header selected="all" />
        <Toolbar filters={FILTER_GROUPS.map((g) => ({ ...g, selected: [] }))} layout="list" />
        <IssuesScreenLayout.Content>
          <div role="region" aria-label="Issue list" style={{ overflow: "auto", height: "100%" }}>
            {groups.map(({ status, items }) => (
              <div key={status.id}>
                <h2 style={{ fontSize: 12.5, fontWeight: 600, margin: "10px 12px 4px" }}>
                  {status.name}{" "}
                  <span style={{ fontWeight: 400, opacity: 0.6 }}>{items.length}</span>
                </h2>
                {items.map((item) => (
                  <IssueRow key={item.id} {...item} onOpen={noop} />
                ))}
              </div>
            ))}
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
          <IssueBoard columns={boardColumns()} ordering="manual" onMove={noop} onOpen={noop} />
        </IssuesScreenLayout.Content>
      </IssuesScreenLayout>
      <DraftBarSample />
    </Shell>
  );
}
