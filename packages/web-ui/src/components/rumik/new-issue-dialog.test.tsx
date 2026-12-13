import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NewIssueDialog, type NewIssueDialogProps } from "./new-issue-dialog";

function setup(props: Partial<NewIssueDialogProps> = {}) {
  let n = 0;
  const onSubmit = vi.fn<NewIssueDialogProps["onSubmit"]>(async () => {});
  const onOpenChange = vi.fn();
  render(
    <NewIssueDialog
      open
      onOpenChange={onOpenChange}
      teamName="Core"
      statuses={[{ id: "s1", name: "Todo" }]}
      initialStatusId="s1"
      labels={[]}
      members={[]}
      newId={() => `id-${++n}`}
      onSubmit={onSubmit}
      {...props}
    />,
  );
  return { onSubmit, onOpenChange };
}

describe("NewIssueDialog project select", () => {
  it("shows the Project select only when projects are given", () => {
    setup();
    expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
  });

  it("hides the Project select for an empty list", () => {
    setup({ projects: [] });
    expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
  });

  it("offers No project first, then the projects", () => {
    setup({ projects: [{ id: "p1", name: "Launch" }] });
    const select = screen.getByLabelText("Project");
    const options = Array.from(select.querySelectorAll("option")).map((o) => o.textContent);
    expect(options).toEqual(["No project", "Launch"]);
  });

  it("submits projectId null by default, also without projects", async () => {
    const user = userEvent.setup();
    const { onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ title: "A title", projectId: null });
  });

  it("submits the chosen projectId", async () => {
    const user = userEvent.setup();
    const { onSubmit } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.selectOptions(screen.getByLabelText("Project"), "p1");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ projectId: "p1" });
  });

  it("submits null when the project is switched back to No project", async () => {
    const user = userEvent.setup();
    const { onSubmit } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.selectOptions(screen.getByLabelText("Project"), "p1");
    await user.selectOptions(screen.getByLabelText("Project"), "");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ projectId: null });
  });
});
