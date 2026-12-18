import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HomeView, type HomeCopy, type HomeViewIssue, type HomeViewProps } from "../../index";

const COPY: HomeCopy = {
  welcomeBack: "Welcome back",
  quickActions: "Quick actions",
  newIssue: "New issue",
  newDoc: "New doc",
  search: "Search",
  assignedTitle: "Assigned to me",
  recentTitle: "Recently updated in my teams",
  leasesTitle: "Agent leases",
  docsTitle: "Recent docs",
  teamsTitle: "Your teams",
  myDay: "My day",
  agents: "Agents",
  docs: "Docs",
  browseTeams: "Browse all teams",
  assignedEmpty: "Nothing assigned to you. Press {key} to file an issue.",
  recentEmpty: "Nothing has changed yet. Press {key} to file the first issue.",
  teamsEmpty: "You are not in a team yet.",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  docOrigin: { workspace: "workspace", draft: "my drafts" },
  openCount: (count) => `${count} open`,
  leasedBy: (agent) => `Leased by ${agent}`,
  leaseLeft: (minutes) => `${minutes}m left`,
  loading: (title) => `${title} (loading)`,
};

const issue = (id: string, extra: Partial<HomeViewIssue> = {}): HomeViewIssue => ({
  id,
  key: `RMK-${id}`,
  unsynced: false,
  title: `Issue ${id}`,
  priority: 2,
  statusName: "In Progress",
  statusCategory: "started",
  labels: [],
  assigneeName: "Cris Sot",
  updatedAt: 0,
  lease: null,
  ...extra,
});

const base = (extra: Partial<HomeViewProps> = {}): HomeViewProps => ({
  title: "Rumik Core",
  loading: false,
  intro: { dateLabel: "Wednesday 16 December", greeting: "Good morning, Cris", summary: "x" },
  nowMs: 0,
  formatAgo: () => "6m",
  assigned: [],
  assignedCount: 0,
  recent: [],
  leases: [],
  docs: [],
  teams: [],
  copy: COPY,
  keys: { newIssue: ["C"], search: ["Ctrl", "K"] },
  runUrlMode: "text",
  onNewIssue: vi.fn(),
  onNewDoc: vi.fn(),
  onSearch: vi.fn(),
  onOpenIssue: vi.fn(),
  onOpenDoc: vi.fn(),
  onOpenTeam: vi.fn(),
  ...extra,
});

describe("HomeView", () => {
  it("shows a skeleton per block and no empty state while loading", () => {
    render(<HomeView {...base({ loading: true, intro: null })} />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    for (const title of [COPY.assignedTitle, COPY.recentTitle, COPY.teamsTitle]) {
      expect(screen.getByLabelText(`${title} (loading)`)).toHaveAttribute("aria-busy", "true");
    }
    expect(screen.queryByText(/Nothing assigned/)).toBeNull();
    expect(screen.queryByText(/not in a team/)).toBeNull();
  });

  it("says what is missing in every empty block, and hides leases and docs", () => {
    render(<HomeView {...base()} />);
    expect(screen.getByText(/Nothing assigned to you/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing has changed yet/)).toBeInTheDocument();
    expect(screen.getByText(/You are not in a team yet/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Agent leases" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Recent docs" })).toBeNull();
    expect(screen.queryByLabelText(/\(loading\)/)).toBeNull();
  });

  it("draws the rows and reports each open and quick action", () => {
    const props = base({
      assigned: [{ id: "g", name: "In Progress", category: "started", items: [issue("1")] }],
      assignedCount: 1,
      recent: [issue("2")],
      leases: [issue("3", { lease: { agentName: "Claude", expiresAt: 14 * 60_000 } })],
      docs: [{ id: "d1", key: "DOC-1", title: "", teamKey: null, origin: "draft" }],
      teams: [{ id: "t1", key: "WEB", name: "Web", open: 3 }],
    });
    render(<HomeView {...props} />);

    fireEvent.click(screen.getAllByRole("button", { name: /Issue 1/ })[0]!);
    expect(props.onOpenIssue).toHaveBeenCalledWith(props.assigned[0]!.items[0]);
    expect(screen.getByText("14m left")).toBeInTheDocument();
    expect(screen.getByText("6m")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Untitled/ }));
    expect(props.onOpenDoc).toHaveBeenCalledWith(props.docs[0]);
    expect(screen.getByText("my drafts")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Web/ }));
    expect(props.onOpenTeam).toHaveBeenCalledWith("WEB");
    expect(screen.getByText("3 open")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^New issue/ }));
    fireEvent.click(screen.getByRole("button", { name: /^New doc/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
    expect(props.onNewIssue).toHaveBeenCalledTimes(1);
    expect(props.onNewDoc).toHaveBeenCalledTimes(1);
    expect(props.onSearch).toHaveBeenCalledTimes(1);
  });

  it("draws only the links the app passes, with the shared link look", () => {
    render(
      <HomeView
        {...base({
          links: {
            myDay: ({ children, ...look }) => (
              <button type="button" {...look}>
                {children}
              </button>
            ),
          },
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "My day" })).toBeInTheDocument();
    expect(screen.queryByText("Browse all teams")).toBeNull();
  });
});
