import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RowMenuButton, type MenuEntry } from "./row-menu";

function menu(entries: MenuEntry[]) {
  render(<RowMenuButton label="Actions" entries={() => entries} />);
}

async function openSubmenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "Actions" }));
  const trigger = await screen.findByRole("menuitem", { name });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
  await screen.findAllByRole("menu");
}

describe("row menu parts", () => {
  it("marks the current choice, calls the pick, and closes the menu", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    menu([
      {
        kind: "choice",
        id: "priority",
        label: "Priority",
        value: "high",
        options: [
          { value: "urgent", label: "Urgent" },
          { value: "high", label: "High" },
        ],
        onPick,
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const trigger = await screen.findByRole("menuitem", { name: "Priority" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("menuitemradio", { name: "Urgent" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("menuitemradio", { name: "High" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await user.click(screen.getByRole("menuitemradio", { name: "Urgent" }));
    expect(onPick).toHaveBeenCalledWith("urgent");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("marks no option when the choice is mixed", async () => {
    const user = userEvent.setup();
    menu([
      {
        kind: "choice",
        id: "project",
        label: "Project",
        value: null,
        options: [
          { value: "a", label: "Alpha" },
          { value: "b", label: "Beta" },
        ],
        onPick: vi.fn(),
      },
    ]);
    await openSubmenu(user, "Project");
    for (const name of ["Alpha", "Beta"]) {
      expect(screen.getByRole("menuitemradio", { name })).toHaveAttribute("aria-checked", "false");
    }
  });

  it("keeps checks open, accumulates quick toggles, and turns a mixed row on", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    menu([
      {
        kind: "checks",
        id: "labels",
        label: "Labels",
        options: [
          { value: "bug", label: "Bug", state: "on" },
          { value: "desktop", label: "Desktop", state: "mixed" },
          { value: "docs", label: "Docs", state: "off" },
        ],
        onToggle,
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const trigger = await screen.findByRole("menuitem", { name: "Labels" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    const bug = await screen.findByRole("menuitemcheckbox", { name: "Bug" });
    const desktop = screen.getByRole("menuitemcheckbox", { name: "Desktop" });
    const docs = screen.getByRole("menuitemcheckbox", { name: "Docs" });
    expect(bug).toHaveAttribute("aria-checked", "true");
    expect(desktop).toHaveAttribute("aria-checked", "mixed");
    expect(docs).toHaveAttribute("aria-checked", "false");
    expect(desktop.querySelector("svg.lucide-minus")).not.toBeNull();

    await user.click(docs);
    expect(screen.getByRole("menuitemcheckbox", { name: "Docs" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getAllByRole("menu").length).toBeGreaterThan(0);
    expect(onToggle).toHaveBeenLastCalledWith("docs", true, ["bug", "docs"]);

    await user.click(desktop);
    expect(onToggle).toHaveBeenLastCalledWith("desktop", true, ["bug", "desktop", "docs"]);
    expect(screen.getByRole("menuitemcheckbox", { name: "Desktop" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    await user.click(bug);
    expect(onToggle).toHaveBeenLastCalledWith("bug", false, ["desktop", "docs"]);
    expect(screen.getAllByRole("menu").length).toBeGreaterThan(0);
  });

  it("shows options added or changed while the menu is open and includes them in next", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const entries =
      (options: Array<{ value: string; label: string; state: "on" | "off" }>) => () => [
        { kind: "checks" as const, id: "labels", label: "Labels", options, onToggle },
      ];
    const view = render(
      <RowMenuButton
        label="Actions"
        entries={entries([
          { value: "bug", label: "Bug", state: "on" },
          { value: "docs", label: "Docs", state: "off" },
        ])}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const trigger = await screen.findByRole("menuitem", { name: "Labels" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("menuitemcheckbox", { name: "Docs" });
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Docs" }));
    expect(onToggle).toHaveBeenLastCalledWith("docs", true, ["bug", "docs"]);

    view.rerender(
      <RowMenuButton
        label="Actions"
        entries={entries([
          { value: "bug", label: "Bug", state: "off" },
          { value: "docs", label: "Docs", state: "off" },
          { value: "urgent", label: "Urgent", state: "on" },
        ])}
      />,
    );
    expect(screen.getByRole("menuitemcheckbox", { name: "Bug" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("menuitemcheckbox", { name: "Urgent" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Urgent" }));
    expect(onToggle).toHaveBeenLastCalledWith("urgent", false, ["docs"]);
  });

  it("stacks a hint under the label and keeps a trailing hint on the right", async () => {
    const user = userEvent.setup();
    const reason = "Only an admin can change workspace folders.";
    menu([
      {
        kind: "item",
        id: "rename",
        label: "Rename",
        icon: <svg data-testid="rename-icon" />,
        hint: reason,
        onSelect: vi.fn(),
      },
      {
        kind: "item",
        id: "current",
        label: "Current",
        icon: <svg data-testid="current-icon" />,
        trailing: "Here now",
        disabled: true,
        onSelect: vi.fn(),
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const rename = await screen.findByRole("menuitem", { name: "Rename" });
    const hint = within(rename).getByText(reason);
    const label = within(rename).getByText("Rename");
    expect(hint.parentElement).toBe(label.parentElement);
    expect(hint.parentElement).not.toBe(rename);
    expect(rename).toHaveAccessibleDescription(reason);

    const current = screen.getByRole("menuitem", { name: "Current" });
    const trailing = within(current).getByText("Here now");
    expect(trailing.parentElement).toBe(current);
    expect(trailing.parentElement).not.toBe(label.parentElement);
    expect(current).toHaveAccessibleDescription("Here now");
  });

  it("draws both a hint and a shortcut on a row without icons", async () => {
    const user = userEvent.setup();
    menu([
      {
        kind: "item",
        id: "delete",
        label: "Delete",
        hint: "Trash for 30 days",
        shortcut: "Del",
        onSelect: vi.fn(),
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const del = await screen.findByRole("menuitem", { name: "Delete" });
    expect(within(del).getByText("Trash for 30 days")).toBeInTheDocument();
    expect(within(del).getByText("Del")).toBeInTheDocument();
    expect(del).toHaveAccessibleDescription("Trash for 30 days");
  });

  it("gives a disabled choice or checks row its accessible name and description", async () => {
    const user = userEvent.setup();
    const reason = "Only an admin can change workspace folders.";
    menu([
      {
        kind: "choice",
        id: "priority",
        label: "Priority",
        disabled: true,
        hint: reason,
        value: "a",
        options: [{ value: "a", label: "Alpha" }],
        onPick: vi.fn(),
      },
      {
        kind: "checks",
        id: "labels",
        label: "Labels",
        disabled: true,
        hint: reason,
        options: [{ value: "bug", label: "Bug", state: "on" }],
        onToggle: vi.fn(),
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    for (const label of ["Priority", "Labels"]) {
      const row = await screen.findByRole("menuitem", { name: label });
      expect(row).toHaveAttribute("aria-disabled", "true");
      expect(row).toHaveAccessibleDescription(reason);
      expect(within(row).getByText(reason)).toBeInTheDocument();
    }
  });

  it("gives a disabled choice option its accessible name and description", async () => {
    const user = userEvent.setup();
    const reason = "You are offline.";
    menu([
      {
        kind: "choice",
        id: "priority",
        label: "Priority",
        value: "a",
        options: [
          { value: "a", label: "Alpha", disabled: true, hint: reason },
          { value: "b", label: "Beta" },
        ],
        onPick: vi.fn(),
      },
    ]);
    await openSubmenu(user, "Priority");
    const alpha = await screen.findByRole("menuitemradio", { name: "Alpha" });
    expect(alpha).toHaveAttribute("aria-disabled", "true");
    expect(alpha).toHaveAccessibleDescription(reason);
    expect(alpha.querySelector('[data-indicator-side="end"]')).not.toBeNull();
  });

  it("draws item icons, right-side checks and display-only shortcuts", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    menu([
      {
        kind: "item",
        id: "rename",
        label: "Rename",
        icon: <svg data-testid="rename-icon" />,
        shortcut: "F2",
        onSelect,
      },
      { kind: "item", id: "delete", label: "Delete", onSelect: vi.fn() },
      {
        kind: "checks",
        id: "labels",
        label: "Labels",
        options: [{ value: "bug", label: "Bug", state: "on" }],
        onToggle: vi.fn(),
      },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const rename = await screen.findByRole("menuitem", { name: "Rename" });
    expect(within(rename).getByTestId("rename-icon")).toBeInTheDocument();
    expect(within(rename).getByText("F2")).toBeInTheDocument();
    await user.keyboard("{F2}");
    expect(onSelect).not.toHaveBeenCalled();
    const del = screen.getByRole("menuitem", { name: "Delete" });
    expect(within(del).queryByTestId("rename-icon")).not.toBeInTheDocument();

    const trigger = screen.getByRole("menuitem", { name: "Labels" });
    trigger.focus();
    await user.keyboard("{ArrowRight}");
    const bug = await screen.findByRole("menuitemcheckbox", { name: "Bug" });
    expect(bug.querySelector('[data-indicator-side="end"]')).not.toBeNull();
  });
});
