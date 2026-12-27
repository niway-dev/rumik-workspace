import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UiCopyProvider } from "../../lib/copy/context";
import { UI_COPY } from "../../lib/copy/ui-copy";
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

async function pickSubmenu(
  user: ReturnType<typeof userEvent.setup>,
  submenu: string,
  item: string,
) {
  const trigger = await screen.findByRole("menuitem", { name: submenu });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("IssueActionsMenu", () => {
  it("archives from the menu", async () => {
    const user = userEvent.setup();
    const { onArchive } = setup();
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive issue" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
  });

  it("names the property submenus in the app's language and saves labels from the opening set", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const spanish = {
      ...UI_COPY,
      issues: { ...UI_COPY.issues, peek: { ...UI_COPY.issues.peek, labels: "Etiquetas" } },
    };
    render(
      <UiCopyProvider copy={spanish} locale="es">
        <IssueActionsMenu
          moveTargets={[]}
          onArchive={vi.fn()}
          onMove={vi.fn()}
          properties={{
            labels: { options: [{ value: "l1", label: "Bug" }], value: ["gone"], onChange },
          }}
        />
      </UiCopyProvider>,
    );
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    (await screen.findByRole("menuitem", { name: "Etiquetas" })).focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Bug" }));
    expect(onChange).toHaveBeenCalledWith("l1", true, expect.any(Array), ["gone"]);
  });

  it("moves to the chosen team through Move to team", async () => {
    const user = userEvent.setup();
    const { onMove } = setup();
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await pickSubmenu(user, "Move to team", "Platform (PLT)");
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
    const move = screen.getByRole("menuitem", { name: "Move to team" });
    expect(move).toHaveAttribute("aria-disabled", "true");
    expect(move).toHaveAccessibleDescription("You are offline");
    await user.click(archive);
    expect(onArchive).not.toHaveBeenCalled();
    await pickSubmenu(user, "Copy", "Copy link");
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

  it("lists Copy and Move to team as submenus, then Archive", async () => {
    const user = userEvent.setup();
    setup({ onCopyLink: vi.fn(), onCopyId: vi.fn(), onCopyBranch: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    await screen.findByRole("menuitem", { name: "Copy" });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Copy",
      "Move to team",
      "Archive issueKeep, hidden from lists",
    ]);
    await pickSubmenu(user, "Copy", "Copy branch name");
  });

  it("puts the three copy rows in one Copy submenu, in order", async () => {
    const user = userEvent.setup();
    setup({ onCopyLink: vi.fn(), onCopyId: vi.fn(), onCopyBranch: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const trigger = await screen.findByRole("menuitem", { name: "Copy" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("menuitem", { name: "Copy link" });
    expect(
      screen
        .getAllByRole("menuitem")
        .slice(-3)
        .map((item) => item.textContent),
    ).toEqual(["Copy link", "Copy ID", "Copy branch name"]);
  });

  it("runs the copy handlers", async () => {
    const user = userEvent.setup();
    const onCopyLink = vi.fn();
    const onCopyId = vi.fn();
    const onCopyBranch = vi.fn();
    setup({ onCopyLink, onCopyId, onCopyBranch });
    const pick = async (item: string) => {
      await user.click(screen.getByRole("button", { name: "Issue actions" }));
      await pickSubmenu(user, "Copy", item);
    };
    await pick("Copy link");
    await pick("Copy ID");
    await pick("Copy branch name");
    expect(onCopyLink).toHaveBeenCalledTimes(1);
    expect(onCopyId).toHaveBeenCalledTimes(1);
    expect(onCopyBranch).toHaveBeenCalledTimes(1);
  });

  it("turns Copy branch name off for an issue without a number", async () => {
    const user = userEvent.setup();
    const onCopyBranch = vi.fn();
    setup({ onCopyBranch, copyBranchDisabled: true });
    await user.click(screen.getByRole("button", { name: "Issue actions" }));
    const trigger = await screen.findByRole("menuitem", { name: "Copy" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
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
    const trigger = await screen.findByRole("menuitem", { name: "Copy" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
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
    setup({
      labels: {
        menu: "Acciones",
        archive: "Archivar",
        moveToTeam: "Mover a un equipo",
        moveTo: (n) => `Mover a ${n}`,
      },
    });
    await user.click(screen.getByRole("button", { name: "Acciones" }));
    expect(await screen.findByRole("menuitem", { name: "Archivar" })).toBeInTheDocument();
    await pickSubmenu(user, "Mover a un equipo", "Mover a Platform");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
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
    const copy = screen.getByRole("menuitem", { name: "Copy" });
    copy.focus();
    await userEvent.setup().keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitem", { name: "Copy ID" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    for (const name of ["Archive issue", "Delete issue"]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("menuitem", { name })).toHaveAccessibleDescription(readOnly);
    }
    const move = screen.getByRole("menuitem", { name: "Move to team" });
    expect(move).toHaveAttribute("aria-disabled", "true");
    expect(move).toHaveAccessibleDescription(readOnly);
    expect(within(move).getByText(readOnly)).toBeVisible();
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
