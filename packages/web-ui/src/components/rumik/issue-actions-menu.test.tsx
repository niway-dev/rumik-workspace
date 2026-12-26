import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  IssueActionsMenu,
  IssueContextMenu,
  type IssueActionsMenuProps,
} from "./issue-actions-menu";

function setup(props: Partial<IssueActionsMenuProps> = {}) {
  const onArchive = vi.fn();
  const onMove = vi.fn();
  render(
    <IssueActionsMenu
      moveTargets={[{ id: "t2", name: "Platform", key: "PLT" }]}
      onArchive={onArchive}
      onMove={onMove}
      {...props}
    />,
  );
  return { onArchive, onMove };
}

describe("IssueActionsMenu", () => {
  it("archives from the menu", async () => {
    const user = userEvent.setup();
    const { onArchive } = setup();
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("moves to the chosen team by id", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Move to Platform (PLT)" }));
    expect(onMove).toHaveBeenCalledWith("t2");
  });

  it("does not open when disabled and shows the reason as title", async () => {
    const user = userEvent.setup();
    setup({ disabled: true, disabledReason: "You are offline" });
    const trigger = screen.getByRole("button", { name: "Issue actions" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("title", "You are offline");
    await user.click(trigger);
    expect(screen.queryByRole("menuitem")).not.toBeInTheDocument();
  });

  it("with copy rows, a disabled menu still opens and only Archive and Move are off", async () => {
    const user = userEvent.setup();
    const onCopyLink = vi.fn();
    const onArchive = vi.fn();
    setup({
      disabled: true,
      disabledReason: "You are offline",
      onCopyLink,
      onArchive,
    });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const archive = await screen.findByRole("menuitem", { name: "Archive issue" });
    expect(archive).toHaveAttribute("aria-disabled", "true");
    expect(archive).toHaveAccessibleDescription("You are offline");
    expect(archive).toHaveTextContent("You are offline");
    expect(archive).not.toHaveTextContent("Keep, hidden from lists");
    await user.click(archive);
    expect(onArchive).not.toHaveBeenCalled();
    await user.click(screen.getByRole("menuitem", { name: "Copy link" }));
    expect(onCopyLink).toHaveBeenCalledTimes(1);
  });

  it("hides Move to team when there is no other team", async () => {
    const user = userEvent.setup();
    setup({ moveTargets: [] });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Move to/ })).not.toBeInTheDocument();
    expect(screen.queryByText("No other team to move to")).not.toBeInTheDocument();
  });

  it("lists the copy rows in order, then Move, then Archive", async () => {
    const user = userEvent.setup();
    setup({ onCopyLink: vi.fn(), onCopyId: vi.fn(), onCopyBranch: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await screen.findByRole("menuitem", { name: "Copy link" });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Copy link",
      "Copy ID",
      "Copy branch name",
      "Move to Platform (PLT)",
      "Archive issueKeep, hidden from lists",
    ]);
  });

  it("runs the copy handlers", async () => {
    const user = userEvent.setup();
    const onCopyLink = vi.fn();
    const onCopyId = vi.fn();
    const onCopyBranch = vi.fn();
    setup({ onCopyLink, onCopyId, onCopyBranch });
    const open = async () => user.click(screen.getByRole("button", { name: "Issue actions" }));
    await open();
    await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));
    await open();
    await user.click(await screen.findByRole("menuitem", { name: "Copy ID" }));
    await open();
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));
    expect(onCopyLink).toHaveBeenCalledTimes(1);
    expect(onCopyId).toHaveBeenCalledTimes(1);
    expect(onCopyBranch).toHaveBeenCalledTimes(1);
  });

  it("turns Copy branch name off for an issue without a number", async () => {
    const user = userEvent.setup();
    const onCopyBranch = vi.fn();
    setup({ onCopyBranch, copyBranchDisabled: true });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const item = await screen.findByRole("menuitem", { name: "Copy branch name" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    await user.click(item);
    expect(onCopyBranch).not.toHaveBeenCalled();
  });

  it("turns Copy ID off for an issue without a number", async () => {
    const user = userEvent.setup();
    const onCopyId = vi.fn();
    setup({ onCopyId, copyIdDisabled: true });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const item = await screen.findByRole("menuitem", { name: "Copy ID" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    await user.click(item);
    expect(onCopyId).not.toHaveBeenCalled();
  });

  it("shows only Archive without copy rows or teams", async () => {
    const user = userEvent.setup();
    setup({ moveTargets: [] });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await screen.findByRole("menuitem", { name: "Archive issue" });
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  });

  it("takes label overrides", async () => {
    const user = userEvent.setup();
    setup({ labels: { menu: "Acciones", archive: "Archivar", moveTo: (n) => `Mover a ${n}` } });
    await user.click(screen.getByRole("button", { name: "Acciones" }));
    expect(await screen.findByRole("menuitem", { name: "Archivar" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Mover a Platform" })).toBeInTheDocument();
  });

  it("adds Delete last, after a separator, and says how it differs from Archive", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    setup({ onDelete });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const remove = await screen.findByRole("menuitem", { name: "Delete issue" });
    expect(screen.getAllByRole("menuitem").at(-1)).toBe(remove);
    expect(remove.previousElementSibling).toHaveAttribute("role", "separator");
    expect(remove).toHaveAttribute("data-variant", "destructive");
    expect(remove).toHaveAccessibleDescription("Trash for 30 days");
    expect(screen.getByRole("menuitem", { name: "Archive issue" })).toHaveAccessibleDescription(
      "Keep, hidden from lists",
    );
    await user.click(remove);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("turns Delete off and shows its own reason instead of the helper text", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    setup({ onDelete, deleteDisabled: true, deleteDisabledReason: "Still syncing" });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const remove = await screen.findByRole("menuitem", { name: "Delete issue" });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveAccessibleDescription("Still syncing");
    expect(screen.getByText("Still syncing")).toBeVisible();
    expect(screen.queryByText("Trash for 30 days")).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Archive issue" })).toHaveAccessibleDescription(
      "Keep, hidden from lists",
    );
    await user.click(remove);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("still opens for Delete when Archive and Move are off", async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    setup({ disabled: true, disabledReason: "You are offline", onDelete });
    const trigger = screen.getByRole("button", { name: "Issue actions" });
    expect(trigger).toBeEnabled();
    await user.click(trigger);
    expect(await screen.findByRole("menuitem", { name: "Archive issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Delete issue" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("does not open when Delete is off too", () => {
    setup({
      disabled: true,
      disabledReason: "Draft mode",
      onDelete: vi.fn(),
      deleteDisabled: true,
      deleteDisabledReason: "Draft mode",
    });
    const trigger = screen.getByRole("button", { name: "Issue actions" });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAttribute("title", "Draft mode");
  });
});

describe("IssueContextMenu", () => {
  const readOnly = "You can only view this team.";
  const actions = vi.fn<() => IssueActionsMenuProps>(() => ({
    moveTargets: [{ id: "t2", name: "Platform", key: "PLT" }],
    onCopyId: vi.fn(),
    onArchive: vi.fn(),
    onMove: vi.fn(),
    onDelete: vi.fn(),
    disabled: true,
    disabledReason: readOnly,
    deleteDisabled: true,
    deleteDisabledReason: readOnly,
  }));
  const row = () =>
    render(
      <IssueContextMenu actions={actions}>
        <button type="button">RUM-1</button>
      </IssueContextMenu>,
    );

  it("asks for the actions only when it opens, and keeps a viewer's writes off with the reason", async () => {
    actions.mockClear();
    row();
    expect(actions).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByRole("button", { name: "RUM-1" }));
    await screen.findByRole("menu", { name: "Issue actions" });
    expect(screen.getByRole("menuitem", { name: "Copy ID" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    for (const name of ["Archive issue", "Delete issue"]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("menuitem", { name })).toHaveAccessibleDescription(readOnly);
    }
    expect(screen.getByRole("menuitem", { name: "Move to Platform (PLT)" })).toHaveAttribute(
      "title",
      readOnly,
    );
  });

  it.each(["{Shift>}{F10}{/Shift}", "{ContextMenu}"])(
    "opens on the focused row with %s",
    async (keys) => {
      const user = userEvent.setup();
      row();
      act(() => screen.getByRole("button", { name: "RUM-1" }).focus());
      await user.keyboard(keys);
      expect(await screen.findByRole("menu", { name: "Issue actions" })).toBeInTheDocument();
    },
  );
});
