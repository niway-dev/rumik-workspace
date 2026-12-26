import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssueRow } from "./issue-row";
import type { IssueItemProps } from "./issue-card";

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

const props: IssueItemProps = {
  issueKey: "RMK-3",
  title: "Rotate device keys",
  statusCategory: "unstarted",
  statusName: "Todo",
  priority: 1,
  labels: [{ name: "auth", color: "#9A8BC4" }],
  assigneeName: "Cris Sotomayor",
  onOpen: () => {},
};

describe("IssueRow (v5 list row)", () => {
  it("keeps the avatar at the far right even while an agent holds the issue", () => {
    render(
      <IssueRow
        {...props}
        lease={{ agentName: "Claude", expiresAt: NOW + 14 * 60_000, runUrlMode: "text", now: NOW }}
      />,
    );
    expect(screen.getByText("Claude")).toBeInTheDocument();
    expect(screen.getByText("CS")).toBeInTheDocument();
  });

  it("shows the Draft badge, the sub-issue progress and the project after the title", () => {
    render(
      <IssueRow
        {...props}
        issueKey={null}
        draft
        project={{ name: "Core Sync", icon: "cube", color: "#6E93C4" }}
        subIssues={{ done: 2, total: 3 }}
      />,
    );
    expect(screen.getByText("DRAFT")).toBeInTheDocument();
    expect(screen.getByText("Draft")).toBeInTheDocument();
    expect(screen.getByText("2/3")).toBeInTheDocument();
    expect(screen.getByText("Core Sync")).toBeInTheDocument();
  });

  it("shows the Edited badge for an edit", () => {
    render(<IssueRow {...props} edited />);
    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
  });
});
