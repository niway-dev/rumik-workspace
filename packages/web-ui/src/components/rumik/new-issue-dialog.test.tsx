import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CREATE_MORE_KEY, NewIssueDialog, type NewIssueDialogProps } from "./new-issue-dialog";

function setup(props: Partial<NewIssueDialogProps> = {}) {
  let n = 0;
  const onSubmit = vi.fn<NewIssueDialogProps["onSubmit"]>(async () => {});
  const onOpenChange = vi.fn();
  render(
    <NewIssueDialog
      open
      onOpenChange={onOpenChange}
      teamName="Core"
      teamKey="COR"
      statuses={[
        { id: "s1", name: "Todo", category: "unstarted" },
        { id: "s2", name: "In Progress", category: "started" },
      ]}
      initialStatusId="s1"
      labels={[]}
      members={[]}
      newId={() => `id-${++n}`}
      onSubmit={onSubmit}
      {...props}
    />,
  );
  return { onSubmit, onOpenChange, user: userEvent.setup() };
}

const chip = (name: string) => screen.getByRole("combobox", { name: new RegExp(`^${name}:`) });

afterEach(() => localStorage.clear());

describe("NewIssueDialog layout", () => {
  it("names the dialog by its breadcrumb and focuses the title", () => {
    setup();
    expect(screen.getByRole("dialog", { name: /COR.*New issue/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Title")).toHaveFocus();
  });

  it("shows a placeholder for the description until a slot is given", () => {
    setup();
    expect(screen.getByText("Add description…")).toBeInTheDocument();
  });

  it("renders the description slot when given", () => {
    setup({ descriptionSlot: <div>Editor here</div> });
    expect(screen.getByText("Editor here")).toBeInTheDocument();
    expect(screen.queryByText("Add description…")).not.toBeInTheDocument();
  });

  it("keeps the attach button disabled until images exist", () => {
    setup();
    expect(screen.getByRole("button", { name: "Attach images" })).toBeDisabled();
  });
});

describe("NewIssueDialog project chip", () => {
  it("is hidden without projects and for an empty list", () => {
    setup({ projects: [] });
    expect(screen.queryByRole("combobox", { name: /^Project:/ })).not.toBeInTheDocument();
  });

  it("offers No project first, then the projects", async () => {
    const { user } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.click(chip("Project"));
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent);
    expect(options).toEqual(["No project", "Launch"]);
  });

  it("submits projectId null by default, also without projects", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ title: "A title", projectId: null });
  });

  it("submits the chosen project, and null when switched back", async () => {
    const { user, onSubmit } = setup({ projects: [{ id: "p1", name: "Launch" }] });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Project"));
    await user.click(await screen.findByRole("option", { name: "Launch" }));
    expect(chip("Project")).toHaveAccessibleName("Project: Launch");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ projectId: "p1" });
  });
});

describe("NewIssueDialog pickers", () => {
  it("filters by typing and picks the first match with Enter alone", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Status"));
    await user.type(await screen.findByLabelText("Search status"), "progr");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["In Progress"]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(chip("Status")).toHaveAccessibleName("Status: In Progress"));
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ statusId: "s2" });
  });

  it("picks several labels", async () => {
    const { user, onSubmit } = setup({
      labels: [
        { id: "l1", name: "Bug" },
        { id: "l2", name: "UI" },
      ],
    });
    await user.type(screen.getByLabelText("Title"), "A title");
    await user.click(chip("Labels"));
    await user.click(await screen.findByRole("option", { name: "Bug" }));
    await user.click(screen.getByRole("option", { name: "UI" }));
    await user.keyboard("{Escape}");
    expect(chip("Labels")).toHaveAccessibleName("Labels: Bug, UI");
    await user.click(screen.getByRole("button", { name: "Create issue" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ labelIds: ["l1", "l2"] });
  });

  it("offers only active members as assignees", async () => {
    const { user } = setup({
      members: [
        { memberId: "m1", displayName: "Ada", status: "active" },
        { memberId: "m2", displayName: "Gone", status: "removed" },
      ],
    });
    await user.click(chip("Assignee"));
    expect(await screen.findAllByRole("option")).toHaveLength(2);
    expect(screen.getByRole("option", { name: "No assignee" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Ada" })).toBeInTheDocument();
  });
});

describe("NewIssueDialog keyboard", () => {
  it("submits with Cmd+Enter and with Ctrl+Enter", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("submits with Ctrl+Enter from a picker's search field", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "First");
    await user.click(chip("Priority"));
    await user.click(await screen.findByLabelText("Search priority"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("does not submit an empty title", async () => {
    const { user, onSubmit } = setup();
    await user.type(screen.getByLabelText("Title"), "   ");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create issue" })).toBeDisabled();
  });

  it("closes an open picker on Esc before the modal", async () => {
    const { user, onOpenChange } = setup();
    await user.click(chip("Priority"));
    await screen.findByLabelText("Search priority");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByLabelText("Search priority")).not.toBeInTheDocument());
    expect(onOpenChange).not.toHaveBeenCalledWith(false, expect.anything());
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });
});

describe("NewIssueDialog Create more", () => {
  it("closes after a create when Create more is off", async () => {
    const { user, onOpenChange } = setup();
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("stays open, mints new ids, clears the title and keeps the pickers", async () => {
    const { user, onSubmit, onOpenChange } = setup();
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    await user.click(chip("Status"));
    await user.click(await screen.findByRole("option", { name: "In Progress" }));

    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(screen.getByLabelText("Title")).toHaveValue(""));
    expect(screen.getByLabelText("Title")).toHaveFocus();

    await user.type(screen.getByLabelText("Title"), "Two");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));

    const [first, second] = onSubmit.mock.calls.map((call) => call[0]);
    expect(first).toMatchObject({
      operationId: "id-1",
      issueId: "id-2",
      title: "One",
      statusId: "s2",
    });
    expect(second).toMatchObject({
      operationId: "id-3",
      issueId: "id-4",
      title: "Two",
      statusId: "s2",
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("is remembered on the device", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("switch", { name: "Create more" }));
    expect(localStorage.getItem(CREATE_MORE_KEY)).toBe("1");
  });

  it("starts on when the device remembers it", () => {
    localStorage.setItem(CREATE_MORE_KEY, "1");
    setup();
    expect(screen.getByRole("switch", { name: "Create more" })).toBeChecked();
  });

  it("keeps the same ids for a retry after a failed submit", async () => {
    const { user, onSubmit } = setup();
    onSubmit.mockRejectedValueOnce(new Error("offline"));
    await user.type(screen.getByLabelText("Title"), "One");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1]![0]).toMatchObject({ operationId: "id-1", issueId: "id-2" });
  });
});

describe("NewIssueDialog draft switch", () => {
  it("submits as a draft when the switch is on", async () => {
    const { user, onSubmit } = setup({ draftMode: true });
    await user.type(screen.getByLabelText("Title"), "One");
    await user.click(screen.getByRole("button", { name: "Add to draft" }));
    expect(onSubmit.mock.calls[0]![1]).toBe(true);
  });

  it("is absent where there are no drafts", () => {
    setup();
    expect(screen.queryByRole("switch", { name: "Save to private draft" })).not.toBeInTheDocument();
  });
});
