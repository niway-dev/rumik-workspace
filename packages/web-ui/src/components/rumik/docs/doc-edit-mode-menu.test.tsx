import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocsHeaderBar, type DocsHeaderBarProps } from "./docs-header-bar";

const header = (extra: Partial<DocsHeaderBarProps>) =>
  render(
    <DocsHeaderBar
      breadcrumb={["Workspace", "Docs"]}
      tab="editor"
      onTabChange={() => {}}
      inspectorOpen={false}
      onToggleInspector={() => {}}
      {...extra}
    />,
  );

const open = async (user: ReturnType<typeof userEvent.setup>) => {
  screen.getByRole("button", { name: "Document options" }).focus();
  await user.keyboard("{Enter}");
  await screen.findByRole("menu");
};

describe("How edits are shared", () => {
  it("offers both modes from the keyboard and turns publish mode on after confirming", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    header({ editMode: { mode: "live", onChange } });
    await open(user);
    expect(screen.getByText("How edits are shared")).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: /^Live/ })).toBeChecked();
    expect(screen.getByText("Everyone sees changes as you type")).toBeInTheDocument();
    expect(screen.getByText("Your edits stay private until you publish them")).toBeInTheDocument();

    await user.click(screen.getByRole("menuitemradio", { name: /^Publish when ready/ }));
    expect(onChange).not.toHaveBeenCalled();
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "People editing now stop seeing each other type",
    );
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(onChange).toHaveBeenCalledWith("publish");
  });

  it("says what switching back to Live does, and does nothing on Cancel", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    header({ editMode: { mode: "publish", onChange } });
    await open(user);
    await user.click(screen.getByRole("menuitemradio", { name: /^Live/ }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "drafts stay private until their authors publish them",
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is disabled with its reason for someone who cannot change it", async () => {
    const user = userEvent.setup();
    header({
      editMode: {
        mode: "live",
        onChange: vi.fn(),
        disabledReason: "Changing this needs a connection.",
      },
    });
    await open(user);
    expect(screen.getByText("Changing this needs a connection.")).toBeInTheDocument();
    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(item).toHaveAttribute("aria-disabled", "true");
    }
  });

  it("has no menu when the doc has no edit mode", () => {
    header({});
    expect(screen.queryByRole("button", { name: "Document options" })).not.toBeInTheDocument();
  });

  it("shows the publish mode chip and where the text is", () => {
    header({
      editMode: { mode: "publish", onChange: vi.fn() },
      draftStatus: "saved",
    });
    expect(screen.getByText("Publish when ready")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Saved in your draft");
    expect(screen.queryByText(/^Saved$/)).not.toBeInTheDocument();
  });
});

describe("Undo publish", () => {
  const until = new Date(2027, 0, 1, 15, 40).getTime();

  it("says until when it is offered, and runs it", async () => {
    const onUndo = vi.fn();
    const user = userEvent.setup();
    header({ undoPublish: { onUndo, until }, remove: { onDelete: vi.fn() } });
    await open(user);
    const item = screen.getByRole("menuitem", { name: /^Undo publish/ });
    expect(item).toHaveTextContent(/Back to your private drafts. Available until Fri.* 3:40/);
    await user.click(item);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("is disabled with its reason", async () => {
    const user = userEvent.setup();
    const disabledReason = "Undoing a publish needs a connection.";
    header({ undoPublish: { onUndo: vi.fn(), until, disabledReason } });
    await open(user);
    const item = screen.getByRole("menuitem", { name: /^Undo publish/ });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveTextContent(disabledReason);
  });
});

describe("Delete document", () => {
  it("comes last, says where the doc goes and runs without a second question", async () => {
    const onDelete = vi.fn();
    const user = userEvent.setup();
    header({ split: { onSplit: vi.fn() }, remove: { onDelete } });
    await open(user);
    const remove = screen.getByRole("menuitem", { name: "Delete document" });
    expect(screen.getAllByRole("menuitem").at(-1)).toBe(remove);
    expect(remove).toHaveAttribute("data-variant", "destructive");
    expect(remove).toHaveAccessibleDescription("Trash for 30 days");
    await user.click(remove);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("opens the menu on its own, and is off with its reason", async () => {
    const onDelete = vi.fn();
    const user = userEvent.setup();
    header({ remove: { onDelete, disabledReason: "Deleting a doc needs a connection." } });
    await open(user);
    const remove = screen.getByRole("menuitem", { name: "Delete document" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription("Deleting a doc needs a connection.");
    await user.click(remove);
    expect(onDelete).not.toHaveBeenCalled();
  });
});
