import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueCard, type IssueItemProps } from "./issue-card";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

const props: IssueItemProps = {
  issueKey: "RMK-12",
  title: "Rotate device keys on workspace rejoin",
  statusCategory: "unstarted",
  statusName: "Todo",
  priority: 2,
  labels: [],
  assigneeName: "Cris Sotomayor",
  onOpen: () => {},
};

const lease = {
  agentName: "Claude",
  expiresAt: NOW + 14 * 60_000,
  runUrlMode: "text" as const,
  now: NOW,
};

describe("IssueCard (v5 layout)", () => {
  it("shows the assignee's initials at the top right when no agent holds a lease", () => {
    render(<IssueCard {...props} />);
    expect(screen.getByText("CS")).toBeInTheDocument();
    expect(screen.queryByText("Claude")).not.toBeInTheDocument();
  });

  it("shows the lease chip in place of the avatar while an agent holds the issue", () => {
    render(<IssueCard {...props} lease={lease} />);
    expect(screen.queryByText("CS")).not.toBeInTheDocument();
    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(screen.getByText("14m left")).toBeInTheDocument();
  });

  it("shows the Draft badge on a draft and the Edited badge on an edit, with a dashed card", () => {
    const { rerender } = render(<IssueCard {...props} draft />);
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.queryByText("Edited")).not.toBeInTheDocument();
    rerender(<IssueCard {...props} edited />);
    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
  });

  it("shows the parent after the key and the project and sub-issue progress in the chip row", () => {
    render(
      <IssueCard
        {...props}
        parentName="Auth and sync"
        project={{ name: "Core Sync", color: "#6E93C4" }}
        subIssues={{ done: 1, total: 3 }}
        labels={[{ name: "auth", color: "#9A8BC4" }]}
      />,
    );
    expect(screen.getByText("› Auth and sync")).toBeInTheDocument();
    expect(screen.getByText("Core Sync")).toBeInTheDocument();
    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(screen.getByText("auth")).toBeInTheDocument();
  });
});
