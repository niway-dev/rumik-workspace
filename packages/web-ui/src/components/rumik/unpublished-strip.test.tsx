import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DocDraftBanner,
  HomeView,
  NavShell,
  UnpublishedStrip,
  clearHiddenUnpublishedReminder,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  shouldShowUnpublishedStrip,
  type HomeCopy,
  type UnpublishedReminderItem,
} from "../../index";
import { buildAreaPanel } from "../../lib/navigation/area-panel";

const item = (
  docId: string,
  over: Partial<UnpublishedReminderItem> = {},
): UnpublishedReminderItem => ({
  docId,
  title: `Doc ${docId}`,
  origin: "file",
  origins: ["file"],
  originLabel: "Edited in a file",
  savedAt: 1_000,
  state: "ready",
  canOpen: true,
  discardConfirmMessage: "Discard this draft? The Markdown file on your computer keeps your text.",
  discardConfirmLabel: "Discard draft",
  ...over,
});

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
    sprints: "Nothing in sprint. Press {key}.",
    assigned: "Nothing assigned.",
    created: "Nothing created.",
  },
  privateTitle: "Private",
  privateEmpty: "No private drafts.",
  sprintTitle: "Current sprint",
  myDay: "My day",
  docs: "Docs",
  quickNoteTitle: "Quick note",
  quickNoteBody: "Jot something down.",
  quickNoteAction: "New note",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  untitledNote: "Untitled note",
  docOrigin: { workspace: "workspace", draft: "private" },
  sprintProgress: (done, total) => `${done} of ${total} done`,
  sprintDaysLeft: (days) => (days === 1 ? "Last day" : `${days} days left`),
  loading: (title) => `${title} (loading)`,
  waitingTitle: "Waiting on you",
  waitingEmpty: "Nothing waiting.",
  subscribedTitle: "Subscribed",
  subscribedEmpty: "Nothing subscribed.",
  inbox: "Inbox",
  unknownActor: "Someone",
  notificationKinds: {
    assigned: "assigned you",
    mentioned: "mentioned you",
    commented: "commented",
    status_changed: "changed the status",
    agent_lease: "updated an agent lease",
  },
  unpublishedTitle: "Don't forget to publish",
};

beforeEach(() => {
  window.localStorage.clear();
});

describe("Hide for today (injected clock, per device and per workspace)", () => {
  it("hides until local midnight and comes back when a new document joins", () => {
    const beforeMidnight = new Date(2026, 11, 23, 23, 59, 0);
    const sameDayLater = new Date(2026, 11, 23, 23, 59, 59);
    const nextLocalDay = new Date(2026, 11, 24, 0, 0, 1);

    hideUnpublishedReminderForToday(window.localStorage, "ws-1", ["d1", "d2"], beforeMidnight);
    const savedWs1 = readHiddenUnpublishedReminder(window.localStorage, "ws-1");
    const savedWs2 = readHiddenUnpublishedReminder(window.localStorage, "ws-2");

    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2"], sameDayLater)).toBe(true);
    expect(isUnpublishedReminderHidden(savedWs1, ["d1"], sameDayLater)).toBe(true);
    // Different workspace is unaffected.
    expect(isUnpublishedReminderHidden(savedWs2, ["d1", "d2"], sameDayLater)).toBe(false);
    // A new document joining the list brings it back immediately.
    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2", "d3"], sameDayLater)).toBe(false);
    // Crossing local midnight brings it back.
    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2"], nextLocalDay)).toBe(false);

    clearHiddenUnpublishedReminder(window.localStorage, "ws-1");
    expect(readHiddenUnpublishedReminder(window.localStorage, "ws-1")).toBeNull();
  });
});

describe("Strip hiding rules", () => {
  it("hides when empty, on Home, in merge screen, in onboarding, and in the sole document it is about", () => {
    const one = [item("d1")];
    const two = [item("d1"), item("d2")];

    expect(
      shouldShowUnpublishedStrip({
        items: [],
        onHome: false,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: true,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: true,
        inOnboarding: false,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        inOnboarding: true,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: "d1",
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: null,
        hiddenForToday: true,
      }),
    ).toBe(false);

    // Shown on another doc, or when viewing one of two unpublished docs.
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: "d99",
        hiddenForToday: false,
      }),
    ).toBe(true);
    expect(
      shouldShowUnpublishedStrip({
        items: two,
        onHome: false,
        inMergeScreen: false,
        inOnboarding: false,
        activeDocId: "d1",
        hiddenForToday: false,
      }),
    ).toBe(true);
  });
});

describe("UnpublishedStrip", () => {
  it("names a single doc with Publish, Review and Hide for today, and announces politely once", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn();
    const onReview = vi.fn();
    const onHide = vi.fn();
    const { rerender } = render(
      <UnpublishedStrip
        items={[item("d1", { title: "Launch plan" })]}
        online
        nowMs={61_000}
        formatAgo={() => "1m"}
        onOpen={vi.fn()}
        onReview={onReview}
        onPublish={onPublish}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={onHide}
      />,
    );

    const status = screen.getByRole("status");
    const firstAnnouncement = status.textContent;
    expect(firstAnnouncement).toContain("Launch plan");
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Hide for today" })).toBeEnabled();

    // Changing visible text while still shown does NOT update the live region announcement.
    rerender(
      <UnpublishedStrip
        items={[item("d1", { title: "Launch plan renamed" })]}
        online
        nowMs={121_000}
        formatAgo={() => "2m"}
        onOpen={vi.fn()}
        onReview={onReview}
        onPublish={onPublish}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={onHide}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(firstAnnouncement);

    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(onPublish).toHaveBeenCalledWith("d1");
    await user.click(screen.getByRole("button", { name: "Hide for today" }));
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it("shows count and newest title for multiple docs, opens tray on Review and closes on Escape", async () => {
    const user = userEvent.setup();
    render(
      <UnpublishedStrip
        items={[
          item("d1", { title: "Support guide" }),
          item("d2", { title: "Plan Q1", origin: "offline", originLabel: "Edited offline" }),
          item("d3", { title: "API spec", origin: "agent", originLabel: "Proposed by an agent" }),
        ]}
        online
        nowMs={120_000}
        formatAgo={() => "2m"}
        onOpen={vi.fn()}
        onReview={vi.fn()}
        onPublish={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={vi.fn()}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "You have 3 documents with unpublished changes",
    );
    expect(screen.getByText(/Support guide/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Review" }));
    const tray = screen.getByRole("region", { name: "Documents with unpublished changes" });
    expect(within(tray).getByText("Plan Q1")).toBeInTheDocument();
    expect(within(tray).getByText("API spec")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Documents with unpublished changes" })).toBeNull();
  });

  it("disables Publish offline and omits Publish for noAccess docs", () => {
    const { rerender } = render(
      <UnpublishedStrip
        items={[item("d1", { title: "Launch plan" })]}
        online={false}
        nowMs={60_000}
        formatAgo={() => "1m"}
        onOpen={vi.fn()}
        onReview={vi.fn()}
        onPublish={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Publish" })).toBeDisabled();
    expect(screen.getByText(/offline/i)).toBeInTheDocument();

    rerender(
      <UnpublishedStrip
        items={[
          item("d-gone", {
            title: "Unavailable document",
            state: "noAccess",
            canOpen: false,
          }),
        ]}
        online
        nowMs={60_000}
        formatAgo={() => "1m"}
        onOpen={vi.fn()}
        onReview={vi.fn()}
        onPublish={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy text" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
  });
});

describe("NavShell footer, Rail badge, HomeView section and unified DocDraftBanner", () => {
  it("renders NavShell footer after <main>, not inside it", () => {
    render(
      <NavShell
        rail={{
          app: "web",
          area: "issues",
          resolve: () => ({}),
          badges: { docs: 3 },
          badgeLabel: (area, count) =>
            area === "docs" ? `${count} documents with unpublished changes` : `${count} unread`,
        }}
        panel={{
          model: buildAreaPanel({ area: "issues", app: "web", teams: [], current: null }),
          resolve: () => ({}),
        }}
        footer={<div data-testid="shell-footer">Strip</div>}
      >
        <p>Main content</p>
      </NavShell>,
    );

    const main = screen.getByRole("main");
    const footer = screen.getByTestId("shell-footer");
    expect(main.contains(footer)).toBe(false);
    expect(main.nextElementSibling).toBe(footer);
    expect(
      screen.getByRole("button", { name: "Docs (3 documents with unpublished changes)" }),
    ).toBeInTheDocument();
  });

  it("renders HomeView 'Don't forget to publish' only when non-empty", () => {
    const baseProps = {
      title: "Acme",
      loading: false,
      intro: { dateLabel: "Wednesday", greeting: "Good morning", summary: "0 issues." },
      nowMs: 120_000,
      formatAgo: () => "2m",
      filter: "sprints" as const,
      issues: [],
      issueCount: 0,
      drafts: [],
      sprints: [],
      copy: HOME_COPY,
      keys: { createIssue: ["C"], search: ["Ctrl", "K"] },
      runUrlMode: "link" as const,
      onSearch: vi.fn(),
      onOpenIssue: vi.fn(),
      onOpenDoc: vi.fn(),
      onOpenSprint: vi.fn(),
    };
    const { rerender } = render(<HomeView {...baseProps} />);
    expect(screen.queryByRole("region", { name: "Don't forget to publish" })).toBeNull();

    rerender(
      <HomeView
        {...baseProps}
        unpublished={{
          items: [
            item("d1", { title: "Plan Q1", origin: "file", originLabel: "Edited in a file" }),
            item("d2", { title: "Contract", origin: "offline", originLabel: "Edited offline" }),
          ],
          online: true,
          onOpen: vi.fn(),
          onReview: vi.fn(),
          onPublish: vi.fn(),
          onDiscard: vi.fn(),
          onConfirmDiscard: vi.fn(),
          onCancelDiscard: vi.fn(),
          onCopyText: vi.fn(),
        }}
      />,
    );
    const region = screen.getByRole("region", { name: "Don't forget to publish" });
    expect(within(region).getByText("Plan Q1")).toBeInTheDocument();
    expect(within(region).getByText(/Edited in a file/)).toBeInTheDocument();
    expect(within(region).getByText("Contract")).toBeInTheDocument();
    expect(within(region).getByText(/Edited offline/)).toBeInTheDocument();
  });

  it("extends DocDraftBanner to offline and agent origins with See changes and retry", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <DocDraftBanner
        origin="agent"
        state="ready"
        online
        detail="An agent proposed changes to this doc (docs push: DOC-1)."
        error="Could not open the proposal yet."
        canRetry
        onRetry={onRetry}
        onPublish={vi.fn()}
        onReview={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
      />,
    );
    expect(screen.getByText("You have unpublished changes in this document")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See changes" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not open the proposal yet.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
