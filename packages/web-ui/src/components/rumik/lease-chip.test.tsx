import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueCard } from "./issue-card";
import { IssueRow } from "./issue-row";
import { LeaseChip, formatLeaseTimeLeft, isSafeRunUrl } from "./lease-chip";

const NOW = 1_700_000_000_000;
const MIN = 60_000;

afterEach(() => vi.restoreAllMocks());

describe("isSafeRunUrl", () => {
  it.each(["https://ci.example.com/run/42", "http://localhost:3000/run", "http://127.0.0.1/run"])(
    "accepts %s",
    (url) => expect(isSafeRunUrl(url)).toBe(true),
  );

  it.each([
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "tauri://localhost/x",
    "http://example.com/run",
    "/relative/run",
    "not a url",
    "",
    `https://example.com/${"a".repeat(2048)}`,
    "https://ci.example.com@evil.example/run",
    "https://user:secret@ci.example.com/run",
  ])("refuses %s", (url) => expect(isSafeRunUrl(url)).toBe(false));

  it("refuses an absent URL", () => expect(isSafeRunUrl(undefined)).toBe(false));
});

describe("formatLeaseTimeLeft", () => {
  it("rounds up to whole minutes and says hours past 60", () => {
    expect(formatLeaseTimeLeft(NOW + 12 * MIN - 1, NOW)).toBe("12m left");
    expect(formatLeaseTimeLeft(NOW + 30_000, NOW)).toBe("<1m left");
    expect(formatLeaseTimeLeft(NOW + 60 * MIN, NOW)).toBe("1h left");
    expect(formatLeaseTimeLeft(NOW + 65 * MIN, NOW)).toBe("1h 5m left");
  });

  it("is null once the lease has ended", () => {
    expect(formatLeaseTimeLeft(NOW, NOW)).toBeNull();
    expect(formatLeaseTimeLeft(NOW - 1, NOW)).toBeNull();
  });
});

describe("LeaseChip", () => {
  const base = { agentName: "Claude", expiresAt: NOW + 12 * MIN, now: NOW };

  it("shows the agent and the time left", () => {
    render(<LeaseChip {...base} runUrlMode="link" />);
    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(screen.getByText("12m left")).toBeInTheDocument();
  });

  it("renders nothing once the lease has expired on this clock", () => {
    const { container } = render(<LeaseChip {...base} expiresAt={NOW - 1} runUrlMode="link" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("links a safe run URL on the web and opens it without an opener", () => {
    render(<LeaseChip {...base} runUrl="https://ci.example.com/run/42" runUrlMode="link" />);
    const link = screen.getByRole("link", { name: "run" });
    expect(link).toHaveAttribute("href", "https://ci.example.com/run/42");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveAttribute("target", "_blank");
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "tauri://x"])(
    "never links %s, even though the server should have refused it",
    (runUrl) => {
      render(<LeaseChip {...base} runUrl={runUrl} runUrlMode="link" expanded />);
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.queryByText(runUrl)).not.toBeInTheDocument();
    },
  );

  it("shows no copy button for an unsafe run URL on the desktop", () => {
    render(<LeaseChip {...base} runUrl="javascript:alert(1)" runUrlMode="text" expanded />);
    expect(screen.queryByRole("button", { name: "Copy run URL" })).not.toBeInTheDocument();
    expect(screen.queryByText("javascript:alert(1)")).not.toBeInTheDocument();
  });

  it("shows the desktop run URL as copyable text, never as a link", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <LeaseChip {...base} runUrl="https://ci.example.com/run/42" runUrlMode="text" expanded />,
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByText("https://ci.example.com/run/42")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy run URL" }));
    expect(writeText).toHaveBeenCalledWith("https://ci.example.com/run/42");
  });
});

describe("the lease on a card and a row", () => {
  const item = {
    issueKey: "RMK-1",
    title: "Ship it",
    statusCategory: "started" as const,
    statusName: "In Progress",
    priority: 2 as const,
    labels: [],
    assigneeName: null,
    onOpen: () => {},
  };
  const lease = {
    agentName: "Claude",
    expiresAt: NOW + 5 * MIN,
    runUrlMode: "link" as const,
    now: NOW,
  };

  it("draws the chip from the same component on both", () => {
    const card = render(<IssueCard {...item} lease={lease} />);
    expect(screen.getByText("Claude")).toBeInTheDocument();
    card.unmount();
    render(<IssueRow {...item} lease={lease} />);
    expect(screen.getByText("Claude")).toBeInTheDocument();
  });

  it("draws nothing without a lease, and a run link does not open the row", () => {
    const onOpen = vi.fn();
    const none = render(<IssueRow {...item} onOpen={onOpen} lease={null} />);
    expect(screen.queryByText("Claude")).not.toBeInTheDocument();
    none.unmount();
    render(
      <IssueRow
        {...item}
        onOpen={onOpen}
        lease={{ ...lease, runUrl: "https://ci.example.com/run/1" }}
      />,
    );
    fireEvent.click(screen.getByRole("link", { name: "run" }));
    expect(onOpen).not.toHaveBeenCalled();
  });
});
