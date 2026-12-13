import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { IssueActionsMenu, type IssueActionsMenuProps } from "./issue-actions-menu";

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

  it("shows a disabled message when there is no other team", async () => {
    const user = userEvent.setup();
    setup({ moveTargets: [] });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const item = await screen.findByRole("menuitem", { name: "No other team to move to" });
    expect(item).toHaveAttribute("aria-disabled", "true");
  });

  it("takes label overrides", async () => {
    const user = userEvent.setup();
    setup({ labels: { menu: "Acciones", archive: "Archivar", moveTo: (n) => `Mover a ${n}` } });
    await user.click(screen.getByRole("button", { name: "Acciones" }));
    expect(await screen.findByRole("menuitem", { name: "Archivar" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Mover a Platform" })).toBeInTheDocument();
  });
});
