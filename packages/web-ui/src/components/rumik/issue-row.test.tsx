import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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

const manyLabels = [
  { name: "claude", color: "#9A8BC4" },
  { name: "Chore", color: "#8B8B88" },
  { name: "needs-human-merge", color: "#E0AE5B" },
  { name: "perf", color: "#E07A7A" },
];

describe("IssueRow (v5 list row)", () => {
  it("keeps the avatar at the far right even while an agent holds the issue", () => {
    const { container } = render(
      <IssueRow
        {...props}
        labels={manyLabels}
        project={{ icon: "cube", name: "Kaipu", color: "#6E93C4" }}
        lease={{ agentName: "Claude", expiresAt: NOW + 14 * 60_000, runUrlMode: "text", now: NOW }}
      />,
    );
    expect(screen.getByText("Claude")).toBeInTheDocument();
    const avatar = screen.getByText("CS");
    expect(avatar).toBeInTheDocument();
    const row = container.firstElementChild;
    expect(row?.lastElementChild?.contains(avatar)).toBe(true);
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
    const project = screen.getByText("Core Sync");
    expect(project).toBeInTheDocument();
    expect(project).toHaveAttribute("title", "Core Sync");
  });

  it("shows the Edited badge for an edit", () => {
    render(<IssueRow {...props} edited />);
    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText("Draft")).not.toBeInTheDocument();
  });

  it("collapses more than two labels into a +N pill and expands all labels on hover", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <IssueRow
        {...props}
        labels={manyLabels}
        project={{ icon: "cube", name: "Kaipu", color: "#6E93C4" }}
        subIssues={{ done: 0, total: 5 }}
        onOpen={onOpen}
      />,
    );

    expect(screen.getByText("claude")).toBeInTheDocument();
    expect(screen.getByText("Chore")).toBeInTheDocument();
    expect(screen.queryByText("needs-human-merge")).not.toBeInTheDocument();
    expect(screen.queryByText("perf")).not.toBeInTheDocument();
    const overflow = screen.getByLabelText("+2: needs-human-merge, perf");
    expect(overflow).toHaveTextContent("+2");

    const labelsGroup = container.querySelector("[data-row-labels]");
    expect(labelsGroup).not.toBeNull();
    fireEvent.mouseEnter(labelsGroup!);

    expect(container.querySelector('[data-labels-expanded="true"]')).not.toBeNull();
    expect(screen.getByText("needs-human-merge")).toBeInTheDocument();
    expect(screen.getByText("perf")).toBeInTheDocument();
    expect(screen.queryByText("+2")).not.toBeInTheDocument();

    // Clicking an expanded label still opens the row.
    fireEvent.click(screen.getByText("needs-human-merge"));
    expect(onOpen).toHaveBeenCalledTimes(1);

    // Leaving the row collapses the labels back to the resting compact state.
    fireEvent.mouseLeave(container.firstElementChild!);
    expect(container.querySelector('[data-labels-expanded="true"]')).toBeNull();
    expect(screen.queryByText("needs-human-merge")).not.toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  it("does not expand the overlay when a single short label fits without clipping", () => {
    const { container } = render(
      <IssueRow {...props} labels={[{ name: "Bug", color: "#E07A7A" }]} />,
    );
    const labelsGroup = container.querySelector("[data-row-labels]");
    expect(labelsGroup).not.toBeNull();
    fireEvent.mouseEnter(labelsGroup!);
    expect(container.querySelector('[data-labels-expanded="true"]')).toBeNull();
  });

  it("expands on hover when a resting label text exceeds the fade threshold", () => {
    const { container } = render(
      <IssueRow
        {...props}
        labels={[
          { name: "claude", color: "#9A8BC4" },
          { name: "Chore", color: "#8B8B88" },
        ]}
      />,
    );
    const labelText = container.querySelector<HTMLElement>("[data-row-label-text]");
    expect(labelText).not.toBeNull();
    Object.defineProperty(labelText!, "scrollWidth", { configurable: true, value: 42 });
    Object.defineProperty(labelText!, "clientWidth", { configurable: true, value: 39 });

    const labelsGroup = container.querySelector("[data-row-labels]");
    fireEvent.mouseEnter(labelsGroup!);
    expect(container.querySelector('[data-labels-expanded="true"]')).not.toBeNull();
  });
});
