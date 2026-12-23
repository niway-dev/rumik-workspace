import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IssueItemProps } from "./issue-card";

const counts = vi.hoisted(() => ({ rows: 0 }));

vi.mock("../ui/motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui/motion")>();
  return {
    ...actual,
    useEnterOnMount: () => {
      counts.rows += 1;
      return false;
    },
  };
});

import { IssueRow } from "./issue-row";

const baseProps: IssueItemProps = {
  issueKey: "RMK-3",
  title: "Rotate device keys",
  statusCategory: "unstarted",
  statusName: "Todo",
  priority: 1,
  labels: [{ name: "auth", color: "#9A8BC4" }],
  assigneeName: "Cris Sotomayor",
  onOpen: () => {},
};

describe("IssueRow memoization", () => {
  it("does not re-render for a parent render with identical props, and does for a changed title", () => {
    let bump = () => {};
    let update = (_title: string) => {};
    function Parent() {
      const [n, setN] = useState(0);
      const [title, setTitle] = useState(baseProps.title);
      bump = () => setN(n + 1);
      update = setTitle;
      return (
        <div data-n={n}>
          <IssueRow {...baseProps} title={title} onOpen={baseProps.onOpen} />
        </div>
      );
    }
    counts.rows = 0;
    render(<Parent />);
    expect(counts.rows).toBe(1);

    act(() => bump());
    expect(counts.rows).toBe(1);

    act(() => update("Rotate device keys again"));
    expect(counts.rows).toBe(2);
    expect(screen.getByRole("button", { name: "Rotate device keys again" })).toBeInTheDocument();
  });
});
