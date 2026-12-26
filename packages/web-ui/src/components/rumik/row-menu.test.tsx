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

  it("draws item icons, right-side checks and display-only shortcuts", async () => {
    const user = userEvent.setup();
    menu([
      {
        kind: "item",
        id: "rename",
        label: "Rename",
        icon: <svg data-testid="rename-icon" />,
        shortcut: "F2",
        onSelect: vi.fn(),
      },
      { kind: "item", id: "delete", label: "Delete", onSelect: vi.fn() },
    ]);
    await user.click(screen.getByRole("button", { name: "Actions" }));
    const rename = await screen.findByRole("menuitem", { name: "Rename" });
    expect(within(rename).getByTestId("rename-icon")).toBeInTheDocument();
    expect(within(rename).getByText("F2")).toBeInTheDocument();
    const del = screen.getByRole("menuitem", { name: "Delete" });
    expect(within(del).queryByTestId("rename-icon")).not.toBeInTheDocument();
  });
});
