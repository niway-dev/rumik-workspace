import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HomeView, type HomeCopy, type HomeViewIssue, type HomeViewProps } from "../../index";
import { formatSprintDates } from "./home-blocks";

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

const notification = (
  id: string,
  extra: Partial<import("../../index").HomeViewNotification> = {},
) => ({
  id,
  actorName: "Bob",
  kind: "assigned" as const,
  bucket: "waiting" as const,
  issueId: `issue-${id}`,
  issueKey: "RMK-7",
  issueTitle: `Issue ${id}`,
  preview: null,
  readAt: null,
  createdAt: 0,
  ...extra,
});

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

const SPRINT = {
  id: "sp1",
  teamKey: "WEB",
  teamName: "Web",
  label: "Sprint 4: Hardening",
  startsOn: "2026-12-14",
  endsOn: "2026-12-27",
  daysLeft: 12,
  total: 8,
  done: 3,
};

const base = (extra: Partial<HomeViewProps> = {}): HomeViewProps => ({
  title: "Rumik Core",
  loading: false,
  intro: { dateLabel: "Wednesday 16 December", greeting: "Good morning, Cris", summary: "x" },
  nowMs: 0,
  formatAgo: () => "6m",
  filter: "sprints",
  issues: [],
  issueCount: 0,
  drafts: [],
  sprints: [],
  copy: COPY,
  keys: { createIssue: ["C"], search: ["Ctrl", "K"] },
  runUrlMode: "text",
  onSearch: vi.fn(),
  onOpenIssue: vi.fn(),
  onOpenDoc: vi.fn(),
  onOpenSprint: vi.fn(),
  ...extra,
});

describe("HomeView", () => {
  it("shows a skeleton per block and no empty state while loading", () => {
    render(<HomeView {...base({ loading: true, intro: null })} />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome back" })).toBeInTheDocument();
    for (const title of [
      COPY.listTitle.sprints,
      COPY.privateTitle,
      COPY.waitingTitle,
      COPY.subscribedTitle,
    ]) {
      expect(screen.getByLabelText(`${title} (loading)`)).toHaveAttribute("aria-busy", "true");
    }
    expect(screen.queryByText(/Nothing of yours/)).toBeNull();
    expect(screen.queryByText(/No private drafts/)).toBeNull();
  });

  it("titles the list after the filter and says what is missing in each empty state", () => {
    const { rerender } = render(<HomeView {...base()} />);
    expect(
      screen.getByRole("region", { name: "My issues in current sprints" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing of yours is in a running sprint/)).toBeInTheDocument();
    expect(screen.getByText(/No private drafts or notes yet/)).toBeInTheDocument();
    // No running sprint: no sprint card, and no "Waiting on you" block ever.
    expect(screen.queryByRole("region", { name: "Current sprint" })).toBeNull();
    expect(screen.getByRole("region", { name: "Waiting on you" })).toBeInTheDocument();
    expect(screen.getByText("Nothing is waiting on you.")).toBeInTheDocument();
    expect(screen.getByText("You are not subscribed to anything yet.")).toBeInTheDocument();

    rerender(<HomeView {...base({ filter: "created" })} />);
    expect(screen.getByRole("region", { name: "Created by me" })).toBeInTheDocument();
    expect(screen.getByText(/You have not created an open issue/)).toBeInTheDocument();
  });

  it("draws my issues by status, the drafts and the sprint card, and reports each open", () => {
    const props = base({
      issues: [{ id: "g", name: "In Progress", category: "started", items: [issue("1")] }],
      issueCount: 1,
      drafts: [{ id: "d1", key: "DRAFT", title: "", teamKey: null, origin: "draft" }],
      sprints: [SPRINT],
    });
    render(<HomeView {...props} />);

    fireEvent.click(screen.getByRole("button", { name: /Issue 1/ }));
    expect(props.onOpenIssue).toHaveBeenCalledWith(props.issues[0]!.items[0]);
    fireEvent.click(screen.getByRole("button", { name: /Untitled/ }));
    expect(props.onOpenDoc).toHaveBeenCalledWith(props.drafts[0]);
    expect(screen.getByText("private")).toBeInTheDocument();

    const card = screen.getByRole("region", { name: "Current sprint" });
    expect(within(card).getByText("3 of 8 done")).toBeInTheDocument();
    expect(within(card).getByText("12 days left")).toBeInTheDocument();
    expect(within(card).getByText("Dec 14 – Dec 27")).toBeInTheDocument();
    expect(within(card).queryByText(/2026-12-14/)).toBeNull();
    expect(within(card).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
    fireEvent.click(within(card).getByRole("button", { name: "Sprint 4: Hardening" }));
    expect(props.onOpenSprint).toHaveBeenCalledWith("WEB");

    expect(screen.queryByRole("button", { name: /^New (issue|doc)/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Search/ }));
    expect(props.onSearch).toHaveBeenCalledTimes(1);
  });

  it("formats sprint dates across years with both years, strictly in UTC", () => {
    render(
      <HomeView
        {...base({
          sprints: [{ ...SPRINT, startsOn: "2026-12-28", endsOn: "2027-01-10" }],
        })}
      />,
    );
    expect(screen.getByText("Dec 28, 2026 – Jan 10, 2027")).toBeInTheDocument();
    expect(formatSprintDates("2026-12-28", "2027-01-10")).toBe("Dec 28, 2026 – Jan 10, 2027");
    expect(formatSprintDates("2026-02-30", "2026-03-01")).toBe("2026-02-30 – 2026-03-01");
  });

  it("lists notes and the quick-note card only when the app passes them (the desktop)", () => {
    const onNewNote = vi.fn();
    const onOpenNote = vi.fn();
    const note = { id: "n1", title: "", updatedAt: 0 };
    const { rerender } = render(<HomeView {...base()} />);
    expect(screen.queryByRole("region", { name: "Quick note" })).toBeNull();

    rerender(<HomeView {...base({ notes: [note], onNewNote, onOpenNote })} />);
    fireEvent.click(screen.getByRole("button", { name: /Untitled note/ }));
    expect(onOpenNote).toHaveBeenCalledWith(note);
    const card = screen.getByRole("region", { name: "Quick note" });
    fireEvent.click(within(card).getByRole("button", { name: "New note" }));
    expect(onNewNote).toHaveBeenCalledTimes(1);
  });

  it("draws Waiting on you and Subscribed from unread Inbox items and opens an issue", () => {
    const onOpenNotification = vi.fn();
    const props = base({
      waitingOnYou: [notification("a")],
      subscribed: [notification("b", { kind: "commented", bucket: "subscribed", preview: "hi" })],
      onOpenNotification,
      links: {
        inbox: ({ children, ...look }) => (
          <a href="/inbox" {...look}>
            {children}
          </a>
        ),
      },
    });
    render(<HomeView {...props} />);
    const waiting = screen.getByRole("region", { name: "Waiting on you" });
    expect(within(waiting).getByText("Bob")).toBeInTheDocument();
    expect(within(waiting).getByText("assigned you")).toBeInTheDocument();
    expect(within(waiting).getByText("RMK-7")).toBeInTheDocument();
    fireEvent.click(within(waiting).getByRole("button", { name: /Issue a/ }));
    expect(onOpenNotification).toHaveBeenCalledWith(props.waitingOnYou![0]);
    const subscribed = screen.getByRole("region", { name: "Subscribed" });
    expect(within(subscribed).getByText("commented")).toBeInTheDocument();
    expect(within(subscribed).getByText("hi")).toBeInTheDocument();
    // The Inbox link renders beside each block when the app passes it.
    const linked = screen.getAllByRole("link", { name: "Inbox" });
    expect(linked).toHaveLength(2);
    expect(linked[0]).toHaveAttribute("href", "/inbox");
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
    expect(screen.queryByText("Docs")).toBeNull();
  });
});
