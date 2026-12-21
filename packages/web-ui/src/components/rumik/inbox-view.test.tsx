import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InboxView, type InboxViewItem } from "../../index";

const item = (id: string, extra: Partial<InboxViewItem> = {}): InboxViewItem => ({
  id,
  actorName: "Bob",
  kind: "assigned",
  bucket: "waiting",
  issueId: `issue-${id}`,
  issueKey: "RMK-7",
  issueTitle: `Issue ${id}`,
  preview: null,
  readAt: null,
  createdAt: 100,
  ...extra,
});

const base = (extra: Partial<React.ComponentProps<typeof InboxView>> = {}) => ({
  loading: false,
  items: [item("a")],
  unreadCount: 1,
  nowMs: 1000,
  formatAgo: () => "6m",
  onOpenIssue: vi.fn(),
  onMarkRead: vi.fn(),
  onMarkUnread: vi.fn(),
  onMarkAllRead: vi.fn(),
  onArchive: vi.fn(),
  ...extra,
});

describe("InboxView", () => {
  it("shows a loading skeleton while loading and no empty state", () => {
    render(<InboxView {...base({ loading: true, items: [] })} />);
    expect(screen.getByLabelText("Loading Inbox")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText(/You're all caught up/)).toBeNull();
    expect(screen.getByRole("button", { name: "Mark all read" })).toBeDisabled();
  });

  it("draws a row with unread dot, actor, kind, key, title, preview, time and actions", () => {
    const props = base({
      items: [item("a", { preview: "Please take a look" })],
    });
    render(<InboxView {...props} />);
    expect(screen.getAllByRole("img", { name: "Unread" })).toHaveLength(1);
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(screen.getByText("assigned you")).toBeInTheDocument();
    expect(screen.getByText("RMK-7")).toBeInTheDocument();
    expect(screen.getByText("Issue a")).toBeInTheDocument();
    expect(screen.getByText("Please take a look")).toBeInTheDocument();
    expect(screen.getByText("6m")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Issue a" }));
    expect(props.onOpenIssue).toHaveBeenCalledWith(props.items[0]);
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    expect(props.onMarkRead).toHaveBeenCalledWith(props.items[0]);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(props.onArchive).toHaveBeenCalledWith(props.items[0]);
    fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
    expect(props.onMarkAllRead).toHaveBeenCalledTimes(1);
  });

  it("marks a read row unread and shows no unread dot", () => {
    const props = base({ items: [item("a", { readAt: 200 })], unreadCount: 0 });
    render(<InboxView {...props} />);
    expect(screen.queryByRole("img", { name: "Unread" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mark unread" }));
    expect(props.onMarkUnread).toHaveBeenCalledWith(props.items[0]);
    expect(screen.getByRole("button", { name: "Mark all read" })).toBeDisabled();
  });

  it("filters by All, Unread, Waiting on you and Subscribed", () => {
    const items = [
      item("wait", { bucket: "waiting", createdAt: 300 }),
      item("sub", { bucket: "subscribed", kind: "commented", createdAt: 200 }),
      item("read", { bucket: "subscribed", kind: "status_changed", readAt: 50, createdAt: 100 }),
    ];
    render(<InboxView {...base({ items, unreadCount: 2 })} />);
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    fireEvent.click(screen.getByRole("tab", { name: "Unread" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(screen.getByRole("tab", { name: "Waiting on you" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Issue wait")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Subscribed" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getAllByText("Subscribed").length).toBeGreaterThan(0);
  });

  it("shows a clear empty state per filter", () => {
    const { rerender } = render(<InboxView {...base({ items: [] })} />);
    expect(screen.getByText(/You're all caught up/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Waiting on you" }));
    expect(screen.getByText(/Nothing is waiting on you/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Subscribed" }));
    expect(screen.getByText(/You're not subscribed to any updates/)).toBeInTheDocument();
    rerender(<InboxView {...base({ items: [item("a", { readAt: 5 })], unreadCount: 0 })} />);
    fireEvent.click(screen.getByRole("tab", { name: "Unread" }));
    expect(screen.getByText(/No unread notifications/)).toBeInTheDocument();
  });

  it("navigates with J/K and acts with E and U on the selected row", () => {
    const items = [item("a", { createdAt: 300 }), item("b", { createdAt: 200 })];
    const props = base({ items, unreadCount: 2 });
    render(<InboxView {...props} />);
    const rowOf = (id: string) =>
      screen.getByRole("button", { name: `Open Issue ${id}` }).closest("li")!;

    fireEvent.keyDown(window, { key: "j" });
    expect(rowOf("a")).toHaveAttribute("data-selected", "true");
    fireEvent.keyDown(window, { key: "j" });
    expect(rowOf("b")).toHaveAttribute("data-selected", "true");
    fireEvent.keyDown(window, { key: "k" });
    expect(rowOf("a")).toHaveAttribute("data-selected", "true");

    fireEvent.keyDown(window, { key: "u" });
    expect(props.onMarkRead).toHaveBeenCalledWith(items[0]);
    fireEvent.keyDown(window, { key: "e" });
    expect(props.onArchive).toHaveBeenCalledWith(items[0]);
  });

  it("does not fire its keys while typing in a field", () => {
    const props = base({ items: [item("a")] });
    render(<InboxView {...props} />);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    fireEvent.keyDown(input, { key: "e" });
    expect(props.onArchive).not.toHaveBeenCalled();
    input.remove();
  });

  it("uses the copy given by an app", () => {
    render(
      <InboxView
        {...base({
          copy: {
            title: "Bandeja",
            filters: {
              all: "Todo",
              unread: "No leído",
              waiting: "Esperando",
              subscribed: "Suscrito",
            },
            markAllRead: "Marcar todo leído",
            kinds: {
              assigned: "te asignó",
              mentioned: "te mencionó",
              commented: "comentó",
              status_changed: "cambió el estado",
              agent_lease: "actualizó un lease de agente",
            },
          },
        })}
      />,
    );
    const header = screen.getByRole("banner");
    expect(within(header).getByText("Bandeja")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Marcar todo leído" })).toBeInTheDocument();
    expect(screen.getByText("te asignó")).toBeInTheDocument();
  });
});
