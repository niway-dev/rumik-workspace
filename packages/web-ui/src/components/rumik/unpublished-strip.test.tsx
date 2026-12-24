import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DocDraftBanner,
  HomeView,
  NavShell,
  UnpublishedStrip,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  shouldShowUnpublishedStrip,
  syncHiddenUnpublishedReminder,
  useHiddenUnpublishedReminder,
  type HomeCopy,
} from "../../index";
import { buildAreaPanel } from "../../lib/navigation/area-panel";
import {
  clearHiddenUnpublishedReminder,
  unpublishedActionState,
  type UnpublishedActionStateInput,
  type UnpublishedReminderItem,
} from "./unpublished-reminder";
import { UnpublishedDocRows } from "./unpublished-strip";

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
  unpublishedTitle: "Don't forget to publish",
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
};

beforeEach(() => {
  window.localStorage.clear();
});

describe("unpublishedActionState table", () => {
  const cases: Array<{
    name: string;
    input: UnpublishedActionStateInput;
    expected: {
      blocked: boolean;
      syncing: boolean;
      publishDisabled: boolean;
      reviewDisabled: boolean;
      discardDisabled: boolean;
      statusNote: string | null;
    };
  }> = [
    {
      name: "file ready online",
      input: { origin: "file", state: "ready", online: true },
      expected: {
        blocked: false,
        syncing: false,
        publishDisabled: false,
        reviewDisabled: false,
        discardDisabled: false,
        statusNote: null,
      },
    },
    {
      name: "file ready offline",
      input: { origin: "file", state: "ready", online: false },
      expected: {
        blocked: false,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: true,
        statusNote: "Offline — reconnect to publish",
      },
    },
    {
      name: "offline draft ready offline allows discard only",
      input: { origin: "offline", state: "ready", online: false },
      expected: {
        blocked: false,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: false,
        statusNote: "Offline — reconnect to publish",
      },
    },
    {
      name: "offline draft merging disables publish, review and discard",
      input: { origin: "offline", state: "ready", online: true, merging: true },
      expected: {
        blocked: false,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: true,
        statusNote: "Merging…",
      },
    },
    {
      name: "syncing disables publish, review and discard",
      input: { origin: "file", state: "syncing", online: true },
      expected: {
        blocked: false,
        syncing: true,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: true,
        statusNote: "Still syncing",
      },
    },
    {
      name: "busy disables publish, review and discard",
      input: { origin: "app", state: "ready", online: true, busy: true },
      expected: {
        blocked: false,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: true,
        statusNote: null,
      },
    },
    {
      name: "noAccess online blocks publish/review but allows discard",
      input: { origin: "file", state: "noAccess", online: true },
      expected: {
        blocked: true,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: false,
        statusNote: "Can't be published",
      },
    },
    {
      name: "noAccess offline blocks discard for a file draft",
      input: { origin: "file", state: "noAccess", online: false },
      expected: {
        blocked: true,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: true,
        statusNote: "Can't be published",
      },
    },
    {
      name: "noAccess offline allows discard for an offline draft",
      input: { origin: "offline", state: "noAccess", online: false },
      expected: {
        blocked: true,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: false,
        statusNote: "Can't be published",
      },
    },
    {
      name: "archived treats item as blocked",
      input: { origin: "agent", state: "ready", archived: true, online: true },
      expected: {
        blocked: true,
        syncing: false,
        publishDisabled: true,
        reviewDisabled: true,
        discardDisabled: false,
        statusNote: "Can't be published",
      },
    },
  ];

  for (const { name, input, expected } of cases) {
    it(name, () => {
      expect(unpublishedActionState(input)).toMatchObject(expected);
    });
  }
});

describe("Hide for today (injected clock, per device and per workspace)", () => {
  it("hides until local midnight, prunes removed docs, and comes back when a new document joins", () => {
    const beforeMidnight = new Date(2026, 11, 23, 23, 59, 0);
    const sameDayLater = new Date(2026, 11, 23, 23, 59, 59);
    const nextLocalDay = new Date(2026, 11, 24, 0, 0, 1);

    hideUnpublishedReminderForToday(window.localStorage, "ws-1", ["d1", "d2"], beforeMidnight);
    const savedWs1 = readHiddenUnpublishedReminder(window.localStorage, "ws-1");
    const savedWs2 = readHiddenUnpublishedReminder(window.localStorage, "ws-2");

    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2"], sameDayLater)).toBe(true);
    expect(isUnpublishedReminderHidden(savedWs1, ["d1"], sameDayLater)).toBe(true);
    expect(isUnpublishedReminderHidden(savedWs2, ["d1", "d2"], sameDayLater)).toBe(false);
    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2", "d3"], sameDayLater)).toBe(false);
    expect(isUnpublishedReminderHidden(savedWs1, ["d1", "d2"], nextLocalDay)).toBe(false);

    const pruned = syncHiddenUnpublishedReminder(
      window.localStorage,
      "ws-1",
      savedWs1,
      ["d1"],
      sameDayLater,
    );
    expect(pruned?.docIds).toEqual(["d1"]);
    expect(readHiddenUnpublishedReminder(window.localStorage, "ws-1")?.docIds).toEqual(["d1"]);
    expect(isUnpublishedReminderHidden(pruned, ["d1", "d2"], sameDayLater)).toBe(false);

    clearHiddenUnpublishedReminder(window.localStorage, "ws-1");
    expect(readHiddenUnpublishedReminder(window.localStorage, "ws-1")).toBeNull();
  });
});

describe("useHiddenUnpublishedReminder", () => {
  beforeEach(() => window.localStorage.clear());
  const now = new Date(2026, 11, 24, 10).getTime();
  const setup = (workspaceId: string, docIds: string[]) =>
    renderHook((props) => useHiddenUnpublishedReminder(props), {
      initialProps: { workspaceId, docIds, loaded: true, nowMs: now },
    });

  it("hides for today and shows again when a new document joins", () => {
    const { result, rerender } = setup("w1", ["d1"]);
    expect(result.current.hiddenForToday).toBe(false);
    act(() => result.current.hideForToday());
    expect(result.current.hiddenForToday).toBe(true);
    rerender({ workspaceId: "w1", docIds: ["d1", "d2"], loaded: true, nowMs: now });
    expect(result.current.hiddenForToday).toBe(false);
  });

  it("keeps what another workspace hid when the workspace changes without a remount", () => {
    hideUnpublishedReminderForToday(window.localStorage, "w2", ["e1"], new Date(now));
    const { result, rerender } = setup("w1", ["d1"]);
    act(() => result.current.hideForToday());
    rerender({ workspaceId: "w2", docIds: ["e1"], loaded: true, nowMs: now });
    expect(result.current.hiddenForToday).toBe(true);
    expect(readHiddenUnpublishedReminder(window.localStorage, "w2")?.docIds).toEqual(["e1"]);
  });
});

describe("Strip hiding rules", () => {
  it("hides when empty, on Home, in merge screen, hidden for today, and in the sole document it is about", () => {
    const one = [item("d1")];
    const two = [item("d1"), item("d2")];

    expect(
      shouldShowUnpublishedStrip({
        items: [],
        onHome: false,
        inMergeScreen: false,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: true,
        inMergeScreen: false,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: true,
        activeDocId: null,
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        activeDocId: "d1",
        hiddenForToday: false,
      }),
    ).toBe(false);
    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        activeDocId: null,
        hiddenForToday: true,
      }),
    ).toBe(false);

    expect(
      shouldShowUnpublishedStrip({
        items: one,
        onHome: false,
        inMergeScreen: false,
        activeDocId: "d99",
        hiddenForToday: false,
      }),
    ).toBe(true);
    expect(
      shouldShowUnpublishedStrip({
        items: two,
        onHome: false,
        inMergeScreen: false,
        activeDocId: "d1",
        hiddenForToday: false,
      }),
    ).toBe(true);
  });
});

describe("UnpublishedStrip", () => {
  it("mounts the live region empty while hidden, announces on appearance, stays quiet on updates, and clears when hidden", async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn();
    const onReview = vi.fn();
    const onHide = vi.fn();
    const baseProps = {
      items: [item("d1", { title: "Launch plan" })],
      online: true,
      nowMs: 61_000,
      formatAgo: () => "1m",
      onOpen: vi.fn(),
      onReview,
      onPublish,
      onDiscard: vi.fn(),
      onConfirmDiscard: vi.fn(),
      onCancelDiscard: vi.fn(),
      onCopyText: vi.fn(),
      onHideForToday: onHide,
    };

    const { container, rerender } = render(<UnpublishedStrip {...baseProps} hidden />);
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    const live = () => container.querySelector('[aria-live="polite"]');
    expect(live()).toHaveTextContent("");

    rerender(<UnpublishedStrip {...baseProps} hidden={false} />);
    const firstAnnouncement = live()?.textContent;
    expect(firstAnnouncement).toContain("Launch plan");
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Review" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Hide for today" })).toBeEnabled();

    rerender(
      <UnpublishedStrip
        {...baseProps}
        hidden={false}
        items={[item("d1", { title: "Launch plan renamed" })]}
        nowMs={121_000}
        formatAgo={() => "2m"}
      />,
    );
    expect(live()?.textContent).toBe(firstAnnouncement);

    await user.click(screen.getByRole("button", { name: "Publish" }));
    expect(onPublish).toHaveBeenCalledWith("d1");
    await user.click(screen.getByRole("button", { name: "Hide for today" }));
    expect(onHide).toHaveBeenCalledTimes(1);

    rerender(<UnpublishedStrip {...baseProps} hidden />);
    expect(screen.queryByRole("complementary", { name: "Unpublished changes" })).toBeNull();
    expect(live()).toHaveTextContent("");
  });

  it("excludes activeDocId from both summary and tray, handles Escape only inside the strip, and returns focus to Review", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <div>
        <button type="button">Outside dialog</button>
        <UnpublishedStrip
          items={[
            item("d1", { title: "Open doc" }),
            item("d2", { title: "Plan Q1", origin: "offline", originLabel: "Edited offline" }),
            item("d3", { title: "API spec", origin: "agent", originLabel: "Proposed by an agent" }),
          ]}
          activeDocId="d1"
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
        />
      </div>,
    );

    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent(
      "You have 2 other documents with unpublished changes",
    );
    const reviewBtn = screen.getByRole("button", { name: "Review" });
    await user.click(reviewBtn);

    const tray = screen.getByRole("region", { name: "Documents with unpublished changes" });
    expect(within(tray).queryByText("Open doc")).toBeNull();
    expect(within(tray).getByText("Plan Q1")).toBeInTheDocument();
    expect(within(tray).getByText("API spec")).toBeInTheDocument();

    const outside = screen.getByRole("button", { name: "Outside dialog" });
    outside.focus();
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(
      screen.getByRole("region", { name: "Documents with unpublished changes" }),
    ).toBeInTheDocument();

    const planBtn = within(tray).getByRole("button", { name: "Plan Q1" });
    planBtn.focus();
    fireEvent.keyDown(planBtn, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Documents with unpublished changes" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Review" }));
  });

  it("cancels a pending confirmation with the first Escape and closes the tray with the second", () => {
    const onCancelDiscard = vi.fn();
    const strip = (confirmingDocId: string | null) => (
      <UnpublishedStrip
        items={[item("d1", { title: "Plan Q1" }), item("d2", { title: "API spec" })]}
        online
        nowMs={120_000}
        formatAgo={() => "2m"}
        confirmingDocId={confirmingDocId}
        onOpen={vi.fn()}
        onReview={vi.fn()}
        onPublish={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={onCancelDiscard}
        onCopyText={vi.fn()}
        onHideForToday={vi.fn()}
      />
    );
    const { rerender } = render(strip(null));
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    rerender(strip("d1"));
    const tray = screen.getByRole("region", { name: "Documents with unpublished changes" });
    fireEvent.keyDown(within(tray).getByRole("button", { name: "Cancel" }), { key: "Escape" });
    expect(onCancelDiscard).toHaveBeenCalledTimes(1);
    expect(tray).toBeInTheDocument();

    rerender(strip(null));
    fireEvent.keyDown(tray, { key: "Escape" });
    expect(tray).not.toBeInTheDocument();
  });

  it("moves focus into confirmation on Discard and back to Discard on Cancel in rows and single-doc strip", async () => {
    const user = userEvent.setup();

    function SingleStripHarness() {
      const [confirming, setConfirming] = useState<string | null>(null);
      return (
        <UnpublishedStrip
          items={[item("d-gone", { title: "Locked doc", state: "noAccess", canOpen: false })]}
          online
          nowMs={60_000}
          formatAgo={() => "1m"}
          confirmingDocId={confirming}
          onOpen={vi.fn()}
          onReview={vi.fn()}
          onPublish={vi.fn()}
          onDiscard={setConfirming}
          onConfirmDiscard={vi.fn()}
          onCancelDiscard={() => setConfirming(null)}
          onCopyText={vi.fn()}
          onHideForToday={vi.fn()}
        />
      );
    }

    const { unmount } = render(<SingleStripHarness />);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Discard" }));
    unmount();

    function RowsHarness() {
      const [confirming, setConfirming] = useState<string | null>(null);
      return (
        <UnpublishedDocRows
          items={[item("d1", { title: "Plan Q1" })]}
          online
          nowMs={60_000}
          formatAgo={() => "1m"}
          confirmingDocId={confirming}
          onOpen={vi.fn()}
          onReview={vi.fn()}
          onPublish={vi.fn()}
          onDiscard={setConfirming}
          onConfirmDiscard={vi.fn()}
          onCancelDiscard={() => setConfirming(null)}
          onCopyText={vi.fn()}
        />
      );
    }

    render(<RowsHarness />);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Discard" }));
  });

  it("moves focus to the row that takes the place of one published or discarded", async () => {
    const user = userEvent.setup();

    function Harness() {
      const [ids, setIds] = useState(["d1", "d2", "d3"]);
      const [confirming, setConfirming] = useState<string | null>(null);
      const drop = (docId: string) => setIds((all) => all.filter((id) => id !== docId));
      return (
        <UnpublishedStrip
          items={ids.map((id) => item(id))}
          online
          nowMs={60_000}
          formatAgo={() => "1m"}
          confirmingDocId={confirming}
          onOpen={vi.fn()}
          onReview={vi.fn()}
          onPublish={drop}
          onDiscard={setConfirming}
          onConfirmDiscard={() => {
            // The row leaves a moment after its confirmation closes, as it does with the replica.
            const docId = confirming!;
            setConfirming(null);
            setTimeout(() => drop(docId), 0);
          }}
          onCancelDiscard={() => setConfirming(null)}
          onCopyText={vi.fn()}
          onHideForToday={vi.fn()}
        />
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Review" }));
    await user.click(screen.getAllByRole("button", { name: "Discard" })[0]!);
    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    await waitFor(() => expect(screen.queryByText("Doc d1")).toBeNull());
    expect(screen.getByRole("button", { name: "Doc d2" })).toHaveFocus();

    // One document left: the tray closes and the bar takes the focus.
    await user.click(screen.getAllByRole("button", { name: "Publish" })[1]!);
    await waitFor(() => expect(screen.queryByText("Doc d3")).toBeNull());
    expect(screen.getByRole("button", { name: "Review" })).toHaveFocus();
  });

  describe("a document that leaves the list without the member's action", () => {
    const strip = (ids: string[], error?: string) => (
      <UnpublishedStrip
        items={ids.map((id) => item(id))}
        online
        nowMs={60_000}
        formatAgo={() => "1m"}
        errorFor={(docId) => (docId === "d2" ? error : undefined)}
        onOpen={vi.fn()}
        onReview={vi.fn()}
        onPublish={vi.fn()}
        onDiscard={vi.fn()}
        onConfirmDiscard={vi.fn()}
        onCancelDiscard={vi.fn()}
        onCopyText={vi.fn()}
        onHideForToday={vi.fn()}
      />
    );
    const dropFocus = () => act(() => (document.activeElement as HTMLElement | null)?.blur());

    it("does not take the focus after a Publish that failed", async () => {
      const user = userEvent.setup();
      const { rerender } = render(strip(["d1", "d2", "d3"]));
      await user.click(screen.getByRole("button", { name: "Review" }));
      await user.click(screen.getAllByRole("button", { name: "Publish" })[1]!);
      rerender(strip(["d1", "d2", "d3"], "Could not publish"));
      dropFocus();
      rerender(strip(["d1", "d3"]));
      expect(document.body).toHaveFocus();
    });

    it("does not take the focus once the member clicked somewhere else", async () => {
      const user = userEvent.setup();
      const { rerender } = render(strip(["d1", "d2", "d3"]));
      await user.click(screen.getByRole("button", { name: "Review" }));
      await user.click(screen.getAllByRole("button", { name: "Publish" })[1]!);
      await user.click(document.body);
      rerender(strip(["d1", "d3"]));
      expect(document.body).toHaveFocus();
    });

    it("does not take the focus when the tray closes by itself", async () => {
      const user = userEvent.setup();
      const { rerender } = render(strip(["d1", "d2"]));
      await user.click(screen.getByRole("button", { name: "Review" }));
      dropFocus();
      rerender(strip(["d1"]));
      expect(screen.queryByRole("region")).toBeNull();
      expect(document.body).toHaveFocus();
    });
  });

  it("disables Publish offline with a reason outside the narrow-hidden metadata span and omits Publish for noAccess docs", () => {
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
    const reasonEl = screen.getByText(/Offline — reconnect to publish/i);
    const metaEl = screen.getByText(/Edited in a file/i);
    expect(reasonEl).not.toBe(metaEl);
    expect(metaEl.contains(reasonEl)).toBe(false);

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
        confirmMessage="Reject this proposal? The agent's changes will be discarded."
        confirmLabel="Reject proposal"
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
