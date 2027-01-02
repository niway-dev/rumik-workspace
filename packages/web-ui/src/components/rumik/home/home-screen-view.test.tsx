import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { CSSProperties, ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HomeScreenView, type HomeScreenIssue, type HomeScreenViewProps } from "../../../index";
import { fitHome } from "./fit-home";
import { HomePrivate } from "./home-right";
import { HOME_SCREEN_COPY } from "./home-screen-copy";

let box = { width: 900, height: 600 };
const observers: MockResizeObserver[] = [];

class MockResizeObserver {
  private active = false;
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.active = true;
    observers.push(this);
    this.deliver();
  }
  unobserve() {
    this.active = false;
  }
  disconnect() {
    this.active = false;
  }
  deliver() {
    if (!this.active) return;
    this.callback(
      [{ contentRect: box } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

function resize(next: { width: number; height: number }) {
  box = next;
  for (const observer of [...observers]) observer.deliver();
}

beforeEach(() => {
  box = { width: 900, height: 600 };
  observers.length = 0;
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const NOW = Date.parse("2026-12-31T18:00:00Z");
const noop = () => {};
const link =
  (onClick: () => void = noop) =>
  ({
    children,
    className,
    style,
  }: {
    children: ReactNode;
    className?: string;
    style?: CSSProperties;
  }) => (
    <a
      href="/issues"
      className={className}
      style={style}
      onClick={(event) => {
        event.preventDefault();
        onClick();
      }}
    >
      {children}
    </a>
  );

const issue = (id: string, extra: Partial<HomeScreenIssue> = {}): HomeScreenIssue => ({
  id,
  key: `RMK-${id}`,
  title: `Issue ${id}`,
  priority: 2,
  statusCategory: "started",
  statusName: "In Progress",
  projectName: "Core",
  updatedAt: NOW - 60_000,
  updatedByName: "Ana Ruiz",
  ...extra,
});

function baseProps(extra: Partial<HomeScreenViewProps> = {}): HomeScreenViewProps {
  return {
    memberName: "Cris Sot",
    nowMs: NOW,
    zone: "UTC",
    formatAgo: () => "6m",
    keys: { createIssue: ["C"] },
    sync: {
      status: { state: "idle", pending: 0, rejected: 0 },
      items: [],
      reasonOf: () => "",
      onCopy: () => Promise.resolve(),
      onDismiss: noop,
    },
    links: {
      issues: link(),
      calendar: link(),
      planSprint: link(),
      inbox: link(),
      notes: link(),
      docs: link(),
      thisWeek: link(),
    },
    lists: { today: [], assigned: [], created: [] },
    unassigned: { items: [], total: 0 },
    updated: { items: [], total: 0 },
    sprint: null,
    inboxItems: [],
    privateItems: [],
    pinnedItems: [],
    docs: [],
    onNewDoc: vi.fn(),
    onNewIssue: vi.fn(),
    onOpenIssue: vi.fn(),
    onOpenInboxItem: vi.fn(),
    onOpenPrivateItem: vi.fn(),
    onOpenStagedChanges: vi.fn(),
    onOpenPinned: vi.fn(),
    onUnpinPinned: vi.fn(),
    onOpenDoc: vi.fn(),
    onQuickNote: vi.fn(),
    ...extra,
  };
}

describe("HomeScreenView", () => {
  it("draws the header with greeting, date, sync, setup and the two new buttons", () => {
    const props = baseProps({ setup: { label: "Setup 3/7", onClick: vi.fn() } });
    render(<HomeScreenView {...props} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Good evening, Cris" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Thu 31 Dec")).toBeInTheDocument();
    expect(screen.getByText("Synced")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Setup 3/7" }));
    expect(props.setup!.onClick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(props.onNewDoc).toHaveBeenCalledTimes(1);
    const newIssue = screen.getByRole("button", { name: /New issue/ });
    expect(newIssue).toHaveTextContent("C");
    fireEvent.click(newIssue);
    expect(props.onNewIssue).toHaveBeenCalledTimes(1);
  });

  it("renders every empty state and switches lists with the arrow keys", () => {
    render(<HomeScreenView {...baseProps()} />);
    expect(
      screen.getByText("Nothing assigned to you. Take one of these, or press C."),
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing waiting on you")).toBeInTheDocument();
    expect(screen.getByText("Your notes and drafts show up here.")).toBeInTheDocument();
    expect(screen.getByText("No sprint is running.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Plan a sprint/ })).toBeInTheDocument();

    const today = screen.getByRole("tab", { name: /Today/ });
    const assigned = screen.getByRole("tab", { name: /Assigned/ });
    const created = screen.getByRole("tab", { name: /Created/ });
    today.focus();
    fireEvent.keyDown(today, { key: "ArrowRight" });
    expect(assigned).toHaveAttribute("aria-selected", "true");
    expect(assigned).toHaveFocus();
    fireEvent.keyDown(assigned, { key: "ArrowRight" });
    expect(created).toHaveAttribute("aria-selected", "true");
    expect(created).toHaveFocus();
    expect(screen.getByText("You have not created any issues.")).toBeInTheDocument();
    fireEvent.keyDown(created, { key: "ArrowLeft" });
    expect(assigned).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("tab", { name: /Pinned/ }));
    expect(screen.getByText("Pin a view to keep it here.")).toBeInTheDocument();
    const pinnedTab = screen.getByRole("tab", { name: /Pinned/ });
    expect(pinnedTab).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(pinnedTab, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: /Private/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("tab", { name: /Private/ }), { key: "End" });
    expect(screen.getByRole("tab", { name: /Pinned/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Pinned/ })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: /Pinned/ }), { key: "Home" });
    expect(screen.getByRole("tab", { name: /Private/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: /Private/ })).toHaveFocus();
  });

  it("shows Start here instead of the issue lists when the app passes it", () => {
    const onStartHere = vi.fn();
    const startHere = [
      {
        id: "issue",
        title: "Create the first issue",
        description: "Something to do",
        keyHint: "C",
      },
      { id: "doc", title: "Write a doc", description: "A plan or a spec" },
      { id: "sprint", title: "Plan a sprint", description: "Two weeks is a good start" },
      { id: "invite", title: "Invite someone", description: "Send a link" },
    ];
    render(<HomeScreenView {...baseProps({ startHere, onStartHere })} />);
    expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
    expect(screen.queryByRole("tablist", { name: "My issues" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Create the first issue/ }));
    expect(onStartHere).toHaveBeenCalledWith(startHere[0]);
    expect(
      within(screen.getByRole("button", { name: /Create the first issue/ })).getByText("C"),
    ).toBeInTheDocument();
  });

  it("draws issue rows, Unassigned and Updated, and opens each row", () => {
    const props = baseProps({
      lists: {
        today: [issue("11", { title: "Tiered sync", dueLabel: "Today", dueToday: true })],
        assigned: [],
        created: [],
      },
      unassigned: {
        items: [
          issue("16", { title: "Changeset diff", take: { state: "ready" } }),
          issue("19", { title: "Unsubscribe", take: { state: "ready" } }),
        ],
        total: 6,
      },
      updated: {
        items: [
          issue("27", { title: "Auto-zoom", updatedByName: "Ana Ruiz" }),
          issue("12", { title: "Presence cursors", updatedByName: "Mika" }),
        ],
        total: 8,
      },
    });
    render(<HomeScreenView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Tiered sync" }));
    expect(props.onOpenIssue).toHaveBeenCalledWith(props.lists.today[0]);
    expect(screen.getAllByText("Today").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("heading", { level: 2, name: "Unassigned" })).toBeInTheDocument();
    expect(screen.getByText("6")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Updated in your teams" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Auto-zoom" }));
    expect(props.onOpenIssue).toHaveBeenCalledWith(props.updated.items[0]);
  });

  it("shows the Take states: ready, pending, offline with reason and lost", () => {
    box = { width: 900, height: 900 };
    const onTakeIssue = vi.fn();
    const ready = issue("1", { title: "Ready one", take: { state: "ready" } });
    const pending = issue("2", { title: "Pending one", take: { state: "pending" } });
    const offline = issue("3", {
      title: "Offline one",
      take: { state: "offline", reason: "You are offline" },
    });
    const lost = issue("4", { title: "Lost one", take: { state: "lost", holderName: "Ana" } });
    render(
      <HomeScreenView
        {...baseProps({
          unassigned: { items: [ready, pending, offline, lost], total: 4 },
          onTakeIssue,
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Take RMK-1" }));
    expect(onTakeIssue).toHaveBeenCalledWith(ready);
    const pendingButton = screen.getByRole("button", { name: "Take RMK-2" });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");
    expect(pendingButton).toHaveTextContent("Taking…");
    const offlineButton = screen.getByRole("button", { name: "Take RMK-3" });
    expect(offlineButton).toBeDisabled();
    expect(offlineButton).toHaveTextContent("Take");
    expect(offlineButton).toHaveAttribute("title", "You are offline");
    expect(screen.getByText("You are offline")).toBeInTheDocument();
    expect(screen.getByText("Ana has it")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Take RMK-4" })).toBeNull();
    expect(screen.getByText("Ready one")).toBeInTheDocument();
    expect(screen.getByText("Lost one")).toBeInTheDocument();
  });

  it("expands N more over the left column, has This week on Today, and returns with Escape", () => {
    box = { width: 900, height: 600 };
    const today = Array.from({ length: 22 }, (_, index) =>
      issue(String(index + 1), { title: `Issue number ${index + 1}` }),
    );
    render(<HomeScreenView {...baseProps({ lists: { today, assigned: [], created: [] } })} />);
    const more = screen.getByRole("button", { name: /\d+ more/ });
    expect(screen.getByText("Issue number 1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Issue number 22" })).toBeNull();
    fireEvent.click(more);
    const panel = screen.getByRole("region", { name: "Today" });
    expect(panel).toHaveFocus();
    expect(within(panel).getByRole("button", { name: "Show less" })).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: /This week/ })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Issue number 22" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    const moreAgain = screen.getByRole("button", { name: /\d+ more/ });
    expect(moreAgain).toHaveFocus();
    fireEvent.click(moreAgain);
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    expect(screen.getByRole("button", { name: /\d+ more/ })).toHaveFocus();
  });

  it("makes the covered list inert and closes the overlay before collapsing N more", () => {
    const onOverlayClose = vi.fn();
    box = { width: 900, height: 600 };
    const today = Array.from({ length: 22 }, (_, index) =>
      issue(String(index + 1), { title: `Issue number ${index + 1}` }),
    );
    const { rerender } = render(
      <HomeScreenView
        {...baseProps({
          lists: { today, assigned: [], created: [] },
          overlay: <div>Peek content</div>,
          onOverlayClose,
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /\d+ more/ }));
    expect(screen.getByRole("region", { name: "Today" })).toHaveFocus();
    expect(screen.getByRole("tablist", { name: "My issues" }).closest("[inert]")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
    rerender(
      <HomeScreenView
        {...baseProps({ lists: { today, assigned: [], created: [] }, onOverlayClose })}
      />,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    expect(screen.queryByRole("tablist", { name: "My issues" })?.closest("[inert]")).toBeNull();
  });

  it("collapses N more without focus on the body when the overflow disappears", () => {
    box = { width: 900, height: 600 };
    const today = Array.from({ length: 22 }, (_, index) =>
      issue(String(index + 1), { title: `Issue number ${index + 1}` }),
    );
    const { rerender } = render(
      <HomeScreenView {...baseProps({ lists: { today, assigned: [], created: [] } })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /\d+ more/ }));
    expect(screen.getByRole("button", { name: "Show less" })).toBeInTheDocument();
    rerender(
      <HomeScreenView
        {...baseProps({ lists: { today: today.slice(0, 3), assigned: [], created: [] } })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole("tab", { name: /Today/ })).toHaveFocus();
  });

  it("collapses N more without focus on the body when Start here appears", () => {
    box = { width: 900, height: 600 };
    const today = Array.from({ length: 22 }, (_, index) =>
      issue(String(index + 1), { title: `Issue number ${index + 1}` }),
    );
    const { rerender } = render(
      <HomeScreenView {...baseProps({ lists: { today, assigned: [], created: [] } })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /\d+ more/ }));
    rerender(
      <HomeScreenView
        {...baseProps({
          lists: { today, assigned: [], created: [] },
          startHere: [{ id: "issue", title: "Create the first issue", description: "Start" }],
        })}
      />,
    );
    expect(screen.getByRole("heading", { name: "Start here" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show less" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole("button", { name: /Create the first issue/ })).toHaveFocus();
  });

  it("does not draw staged changes when the Private tab has no rows to show", () => {
    const fit = fitHome({
      width: 900,
      height: 600,
      counts: { list: 0, unassigned: 0, updated: 0, private: 0, inbox: 0, docs: 0, agents: 0 },
    });
    expect(fit.private.shown).toBe(0);
    render(
      <HomePrivate
        fit={fit}
        copy={HOME_SCREEN_COPY}
        tab="private"
        onTabChange={noop}
        stagedChanges={{ id: "staged", title: "Staged changes", summary: "2 changes" }}
        privateItems={[]}
        pinnedItems={[]}
        docs={[]}
        nowMs={NOW}
        formatAgo={() => "6m"}
        onOpenPrivateItem={noop}
        onOpenPinned={noop}
        onUnpinPinned={noop}
        onOpenDoc={noop}
        borderTop
      />,
    );
    expect(screen.queryByText("Staged changes")).toBeNull();
  });

  it("draws a single Unassigned issue in fitted and stacked layouts", () => {
    const lone = issue("1", { title: "Lone unassigned", take: { state: "ready" } });
    box = { width: 900, height: 600 };
    const { unmount } = render(
      <HomeScreenView
        {...baseProps({ unassigned: { items: [lone], total: 1 }, onTakeIssue: vi.fn() })}
      />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Unassigned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lone unassigned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Take RMK-1" })).toBeInTheDocument();
    unmount();
    box = { width: 390, height: 800 };
    render(<HomeScreenView {...baseProps({ unassigned: { items: [lone], total: 1 } })} />);
    expect(screen.getByRole("heading", { level: 2, name: "Unassigned" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Lone unassigned" })).toBeInTheDocument();
  });

  it("draws the sprint strip with its bar, other sprints and empty state", () => {
    const onCalendar = vi.fn();
    const onPlanSprint = vi.fn();
    const sprint = {
      id: "sp1",
      label: "Sprint 12",
      done: 9,
      inProgress: 3,
      total: 14,
      endsLabel: "Wed 6",
      otherRunning: 2,
    };
    const { rerender } = render(
      <HomeScreenView
        {...baseProps({
          sprint,
          links: { calendar: link(onCalendar), planSprint: link(onPlanSprint) },
        })}
      />,
    );
    expect(screen.getByText("Sprint 12")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "9 done, 3 in progress, 2 to do" })).toBeInTheDocument();
    expect(screen.getByText("9 of 14 done, ends Wed 6")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Calendar" }));
    expect(onCalendar).toHaveBeenCalledTimes(1);
    rerender(
      <HomeScreenView
        {...baseProps({
          sprint: null,
          links: { calendar: link(onCalendar), planSprint: link(onPlanSprint) },
        })}
      />,
    );
    expect(screen.getByText("No sprint is running.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: /Plan a sprint/ }));
    expect(onPlanSprint).toHaveBeenCalledTimes(1);
    expect(onCalendar).toHaveBeenCalledTimes(1);
  });

  it("draws Inbox, See all when cut, Agents, Private with staged changes, Pinned and docs", () => {
    box = { width: 1440, height: 900 };
    const inboxItems = Array.from({ length: 20 }, (_, index) => ({
      id: `m${index}`,
      actorLabel: "LU",
      title: `Lucía mentioned you ${index}`,
      subtitle: `DOC-${index} Tiered sync`,
      ageLabel: "2h",
      unread: index === 0,
    }));
    const agentItems = [
      {
        id: "a1",
        actorLabel: "AI",
        agent: true,
        title: "Claude is working",
        subtitle: "RMK-14",
        ageLabel: "4m",
      },
    ];
    const props = baseProps({
      inboxItems,
      agentItems,
      stagedChanges: { id: "staged", title: "Staged changes", summary: "2 changes" },
      privateItems: [
        { id: "n1", kind: "note", title: "Sprint notes", updatedAt: NOW - 1000 },
        { id: "d1", kind: "draft", title: "", updatedAt: NOW - 2000 },
      ],
      pinnedItems: [{ id: "p1", title: "Bugs this sprint", kind: "view" }],
      docs: [
        { id: "doc1", title: "Tiered sync", updatedAt: NOW - 1000 },
        { id: "doc2", title: "Release checklist", updatedAt: NOW - 2000 },
      ],
    });
    render(<HomeScreenView {...props} />);
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.getByText("20")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /See all/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Agents" })).toBeInTheDocument();
    expect(screen.getByText("Claude is working")).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Notes and docs" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Unread, Lucía mentioned you 0, DOC-0 Tiered sync, 2h",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Read, Lucía mentioned you 1, DOC-1 Tiered sync, 2h",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Staged changes")).toBeInTheDocument();
    expect(screen.getByText("Sprint notes")).toBeInTheDocument();
    expect(screen.getByText("Untitled")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Recent docs" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Agents" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Sprint notes/ }));
    expect(props.onOpenPrivateItem).toHaveBeenCalledWith(props.privateItems[0]);
    fireEvent.click(screen.getByRole("button", { name: /Untitled/ }));
    expect(props.onOpenPrivateItem).toHaveBeenCalledWith(props.privateItems[1]);
    fireEvent.click(screen.getByRole("button", { name: /Staged changes/ }));
    expect(props.onOpenStagedChanges).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: /Pinned/ }));
    expect(screen.getByRole("button", { name: "Bugs this sprint" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unpin Bugs this sprint" }));
    expect(props.onUnpinPinned).toHaveBeenCalledWith(props.pinnedItems[0]);

    fireEvent.click(screen.getByRole("button", { name: /^Tiered sync/ }));
    expect(props.onOpenDoc).toHaveBeenCalledWith(props.docs[0]);
  });

  it("disables New issue when the app has no team to create it in", () => {
    render(<HomeScreenView {...baseProps({ newIssueDisabled: true })} />);
    expect(screen.getByRole("button", { name: /New issue/ })).toBeDisabled();
  });

  it("keeps the quick note text when saving fails and clears it once saving resolves", async () => {
    box = { width: 900, height: 600 };
    let rejectSave!: (error: unknown) => void;
    let resolveSave!: () => void;
    const onQuickNote = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<void>((_, reject) => {
          rejectSave = reject;
        }),
      )
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
      );
    render(<HomeScreenView {...baseProps({ onQuickNote })} />);
    const input = screen.getByRole("textbox", { name: "Quick note, only you can see it" });
    fireEvent.change(input, { target: { value: "Lost thought" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onQuickNote).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue("Lost thought");
    await act(async () => {
      rejectSave(new Error("refused"));
    });
    expect(input).toHaveValue("Lost thought");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("Lost thought");
    await act(async () => {
      resolveSave();
    });
    expect(input).toHaveValue("");
  });

  it("handles the quick note: Enter saves, Shift+Enter is a new line when tall, IME never submits", () => {
    box = { width: 1440, height: 900 };
    const onQuickNote = vi.fn();
    render(<HomeScreenView {...baseProps({ onQuickNote })} />);
    const textarea = screen.getByRole("textbox", {
      name: "Quick note, only you can see it",
    });
    expect(textarea.tagName).toBe("TEXTAREA");
    fireEvent.change(textarea, { target: { value: "Remember the tray icon" } });
    fireEvent.compositionStart(textarea);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onQuickNote).not.toHaveBeenCalled();
    fireEvent.compositionEnd(textarea);
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onQuickNote).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onQuickNote).toHaveBeenCalledWith("Remember the tray icon");
    expect(textarea).toHaveValue("");
  });

  it("resets the IME composing flag when the quick note swaps input and textarea", () => {
    box = { width: 900, height: 600 };
    const onQuickNote = vi.fn();
    render(<HomeScreenView {...baseProps({ onQuickNote })} />);
    const input = screen.getByRole("textbox", { name: "Quick note, only you can see it" });
    expect(input.tagName).toBe("INPUT");
    fireEvent.change(input, { target: { value: "After swap" } });
    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onQuickNote).not.toHaveBeenCalled();
    act(() => {
      resize({ width: 1280, height: 800 });
    });
    const textarea = screen.getByRole("textbox", { name: "Quick note, only you can see it" });
    expect(textarea.tagName).toBe("TEXTAREA");
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onQuickNote).toHaveBeenCalledWith("After swap");
    fireEvent.change(textarea, { target: { value: "Back to input" } });
    fireEvent.compositionStart(textarea);
    act(() => {
      resize({ width: 900, height: 600 });
    });
    const inputAgain = screen.getByRole("textbox", { name: "Quick note, only you can see it" });
    expect(inputAgain.tagName).toBe("INPUT");
    fireEvent.keyDown(inputAgain, { key: "Enter" });
    expect(onQuickNote).toHaveBeenLastCalledWith("Back to input");
  });

  it("shows the small quick note without a mic unless onRecord is given", () => {
    box = { width: 900, height: 600 };
    const onQuickNote = vi.fn();
    const { rerender } = render(<HomeScreenView {...baseProps({ onQuickNote })} />);
    const input = screen.getByRole("textbox", { name: "Quick note, only you can see it" });
    expect(input.tagName).toBe("INPUT");
    expect(screen.queryByRole("button", { name: "Record a note" })).toBeNull();
    fireEvent.change(input, { target: { value: "Idea" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onQuickNote).toHaveBeenCalledWith("Idea");
    expect(input).toHaveValue("");

    const onRecord = vi.fn();
    rerender(<HomeScreenView {...baseProps({ onRecord })} />);
    fireEvent.click(screen.getByRole("button", { name: "Record a note" }));
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it("opens the rejected drawer from the sync status when changes were rejected", () => {
    render(
      <HomeScreenView
        {...baseProps({
          sync: {
            status: { state: "idle", pending: 0, rejected: 1 },
            items: [
              {
                operationId: "op1",
                fn: "issues:updateIssue",
                args: { title: "Tiered sync" },
                code: "CONFLICT",
                message: "Changed on the server",
                issueKeys: ["RMK-11"],
              },
            ],
            reasonOf: () => "Changed on the server",
            onCopy: () => Promise.resolve(),
            onDismiss: noop,
          },
        })}
      />,
    );
    const status = screen.getByRole("button", { name: /1 change needs attention/ });
    fireEvent.click(status);
    expect(screen.getByRole("dialog", { name: "Changes that need attention" })).toBeInTheDocument();
    expect(screen.getByText("Changed on the server")).toBeInTheDocument();
    expect(screen.getByText("RMK-11")).toBeInTheDocument();
  });

  it("leaves Escape to a menu or dialog drawn outside Home while the overlay is open", () => {
    const onOverlayClose = vi.fn();
    render(
      <HomeScreenView
        {...baseProps({ overlay: <button type="button">Inside peek</button>, onOverlayClose })}
      />,
    );
    const popup = document.body.appendChild(document.createElement("button"));
    fireEvent.keyDown(popup, { key: "Escape" });
    expect(onOverlayClose).not.toHaveBeenCalled();
    popup.remove();
    fireEvent.keyDown(screen.getByRole("button", { name: "Inside peek" }), { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the list clickable under the overlay and closes the overlay with Escape", () => {
    const onOpenIssue = vi.fn();
    const onOverlayClose = vi.fn();
    const props = baseProps({
      lists: {
        today: [issue("11", { title: "Tiered sync" })],
        assigned: [],
        created: [],
      },
      onOpenIssue,
      overlay: <div>Peek content</div>,
      onOverlayClose,
    });
    render(<HomeScreenView {...props} />);
    const aside = screen.getByRole("complementary", { name: "Issue" });
    expect(within(aside).getByText("Peek content")).toBeInTheDocument();
    expect(aside).toHaveStyle({ width: "400px" });
    fireEvent.click(screen.getByRole("button", { name: "Tiered sync" }));
    expect(onOpenIssue).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onOverlayClose).toHaveBeenCalledTimes(1);
  });

  it("tabs through the header, the active tab and the first issue in order", async () => {
    const user = userEvent.setup();
    render(
      <HomeScreenView
        {...baseProps({
          setup: { label: "Setup 3/7", onClick: noop },
          lists: {
            today: [issue("11", { title: "Tiered sync" })],
            assigned: [],
            created: [],
          },
        })}
      />,
    );
    await user.tab();
    expect(screen.getByRole("button", { name: "Setup 3/7" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "New doc" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: /New issue/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("tab", { name: /Today/ })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Tiered sync" })).toHaveFocus();
  });

  it("uses copies for Spanish and defaults the copy object", () => {
    render(
      <HomeScreenView
        {...baseProps({
          copy: {
            ...HOME_SCREEN_COPY,
            newDoc: "Nuevo doc",
            newIssue: "Nueva incidencia",
            noSprint: "No hay ningún sprint en curso.",
            planSprint: "Planear un sprint",
          },
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Nuevo doc" })).toBeInTheDocument();
    expect(screen.getByText("No hay ningún sprint en curso.")).toBeInTheDocument();
  });
});

describe("HomeScreenView with a long expanded list", () => {
  const COUNT = 2000;
  const ROW = 32;
  const VIEW = 480;
  const assigned = Array.from({ length: COUNT }, (_, index) =>
    issue(String(index), { title: `Long issue ${index}` }),
  );
  let scrollTop = 0;

  beforeEach(() => {
    scrollTop = 0;
    const styleOf = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) =>
      element.hasAttribute("data-home-list-scroll")
        ? ({ overflowY: "auto" } as CSSStyleDeclaration)
        : styleOf(element, pseudo),
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      const top = this.hasAttribute("data-home-list-scroll") ? 0 : -scrollTop;
      return { top, bottom: top + VIEW } as DOMRect;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const panel = () => screen.getByRole("region", { name: "Assigned" });
  const scroller = () => panel().querySelector<HTMLElement>("[data-home-list-scroll]")!;
  const titles = () => within(panel()).queryAllByRole("button", { name: /^Long issue/ });
  const title = (index: number) =>
    within(panel()).queryByRole("button", { name: `Long issue ${index}` });
  const emptyHeight = () =>
    [...scroller().querySelectorAll<HTMLElement>("div[aria-hidden]:empty[style*=height]")].reduce(
      (sum, gap) => sum + parseFloat(gap.style.height),
      0,
    );
  const fullHeight = () => emptyHeight() + titles().length * ROW;
  const wrapperHeights = () => [
    ...new Set(
      [...scroller().querySelectorAll<HTMLElement>("[data-issue-row]")].map(
        (row) => row.style.minHeight,
      ),
    ),
  ];
  const scrollToRow = (index: number) => {
    scrollTop = index * ROW;
    act(() => void fireEvent.scroll(scroller()));
  };

  function expand(extra: Partial<HomeScreenViewProps> = {}) {
    const props = baseProps({
      initialTab: "assigned",
      lists: { today: [], assigned, created: [] },
      ...extra,
    });
    const view = render(<HomeScreenView {...props} />);
    fireEvent.click(screen.getByRole("button", { name: /\d+ more/ }));
    return { ...view, props };
  }

  it("mounts only the rows near the screen and keeps the full height", () => {
    expand();
    expect(titles().length).toBeGreaterThan(VIEW / ROW);
    expect(titles().length).toBeLessThan(100);
    expect(fullHeight()).toBe(COUNT * ROW);
    expect(wrapperHeights()).toEqual([`${ROW}px`]);
    scrollToRow(1000);
    expect(title(1000)).toBeInTheDocument();
    expect(titles().length).toBeLessThan(100);
    expect(fullHeight()).toBe(COUNT * ROW);
  });

  it("draws the rows at the height Home uses when the root font is larger", () => {
    const style = document.documentElement.style;
    const before = style.fontSize;
    style.fontSize = "20px";
    box = { width: 1125, height: 750 };
    try {
      expand();
      const row = ROW * 1.25;
      expect(emptyHeight() + titles().length * row).toBe(COUNT * row);
      expect(wrapperHeights()).toEqual([`${row}px`]);
    } finally {
      style.fontSize = before;
    }
  });

  it("tabs past the rows it first mounted, and enters from either end", async () => {
    const user = userEvent.setup();
    expand();
    const first = titles().length;
    scroller().addEventListener("focusin", (event) => {
      const name = (event.target as HTMLElement).textContent ?? "";
      const index = Number(name.replace("Long issue ", ""));
      if (Number.isNaN(index)) return;
      if (index * ROW < scrollTop) scrollToRow(index);
      else if ((index + 1) * ROW > scrollTop + VIEW) scrollToRow(index + 1 - VIEW / ROW);
    });
    await user.tab();
    expect(within(panel()).getByRole("button", { name: "Show less" })).toHaveFocus();
    for (let index = 0; index <= first + 30; index += 1) {
      await user.tab();
      expect(title(index)).toHaveFocus();
    }
    expect(titles().length).toBeLessThan(100);

    scrollToRow(1000);
    within(panel()).getByRole("button", { name: "Show less" }).focus();
    await user.tab();
    expect(title(0)).toHaveFocus();
    expect(title(COUNT - 1)).toBeInTheDocument();
  });

  it("keeps the focused row mounted when the list scrolls away, and opens it", () => {
    const { props } = expand();
    act(() => title(5)!.focus());
    const row = title(5);
    scrollToRow(1000);
    expect(title(5)).toBe(row);
    expect(title(5)).toHaveFocus();
    expect(title(6)).toBeInTheDocument();
    fireEvent.click(title(5)!);
    expect(props.onOpenIssue).toHaveBeenCalledWith(assigned[5]);
  });

  it("keeps a pressed row mounted where a press does not focus it", () => {
    expand();
    fireEvent.pointerDown(title(7)!);
    const row = title(7);
    scrollToRow(1000);
    expect(title(7)).toBe(row);
  });
});
