import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CommandMenu, type MenuCommand } from "./command-menu";

function setup() {
  const newIssue = vi.fn();
  const searchDocs = vi.fn();
  const onOpenChange = vi.fn();
  const commands: MenuCommand[] = [
    { id: "new-issue", label: "Create new issue", keys: ["C"], run: newIssue },
    { id: "search-docs", label: "Search documents", run: searchDocs },
  ];
  render(
    <CommandMenu
      open
      onOpenChange={onOpenChange}
      commands={commands}
      shortcuts={[
        { label: "New issue", keys: ["C"] },
        { label: "Command menu", keys: ["⌘", "K"] },
      ]}
    />,
  );
  return { newIssue, searchDocs, onOpenChange, user: userEvent.setup() };
}

describe("CommandMenu", () => {
  it("focuses the search and lists the actions in order", () => {
    setup();
    expect(screen.getByRole("combobox", { name: "Command" })).toHaveFocus();
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toMatch(/^Create new issue/);
    expect(options[1]).toMatch(/^Search documents/);
  });

  it("runs the first action on Enter and closes first", async () => {
    const { user, newIssue, onOpenChange } = setup();
    await user.keyboard("{Enter}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(newIssue).toHaveBeenCalledTimes(1);
    expect(onOpenChange.mock.invocationCallOrder[0]!).toBeLessThan(
      newIssue.mock.invocationCallOrder[0]!,
    );
  });

  it("filters by typing and runs the match", async () => {
    const { user, searchDocs, newIssue } = setup();
    await user.keyboard("search");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    await user.keyboard("{Enter}");
    expect(searchDocs).toHaveBeenCalledTimes(1);
    expect(newIssue).not.toHaveBeenCalled();
  });

  it("lists the shortcuts only while the search is empty", async () => {
    const { user } = setup();
    const list = screen.getByRole("region", { name: "Keyboard shortcuts" });
    expect(list).toHaveTextContent("New issue");
    expect(list).toHaveTextContent("Command menu");
    await user.keyboard("new");
    expect(screen.queryByRole("region", { name: "Keyboard shortcuts" })).not.toBeInTheDocument();
  });

  it("runs an action on click", async () => {
    const { user, searchDocs } = setup();
    await user.click(screen.getByRole("option", { name: /Search documents/ }));
    expect(searchDocs).toHaveBeenCalledTimes(1);
  });
});
