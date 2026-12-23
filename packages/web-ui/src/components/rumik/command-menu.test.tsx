import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { useMemo } from "react";
import { CommandMenu, type MenuCommand, type MenuResultGroup } from "./command-menu";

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

describe("CommandMenu Enter after arrows", () => {
  it("runs the row the arrows moved to", async () => {
    const { user, searchDocs, newIssue } = setup();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(searchDocs).toHaveBeenCalledTimes(1);
    expect(newIssue).not.toHaveBeenCalled();
  });

  it("runs the first row after going down and back up", async () => {
    const { user, searchDocs, newIssue } = setup();
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(newIssue).toHaveBeenCalledTimes(1);
    expect(searchDocs).not.toHaveBeenCalled();
  });
});

describe("CommandMenu search results", () => {
  function setupResults() {
    const openIssue = vi.fn();
    const openDoc = vi.fn();
    const newIssue = vi.fn();
    const onOpenChange = vi.fn();
    const issues: MenuResultGroup = {
      id: "issues",
      label: "Issues",
      rows: [
        {
          id: "i1",
          label: "Sync engine retries",
          code: "RMK-12",
          meta: "Core Sync",
          run: openIssue,
        },
      ],
    };
    const docs: MenuResultGroup = {
      id: "docs",
      label: "Docs",
      rows: [{ id: "d1", label: "Tiered sync", code: "DOC-11", run: openDoc }],
    };
    // The app owns the search: it answers the typed text with groups, as the web and desktop do.
    const useResults = (text: string) => useMemo(() => (text === "" ? [] : [issues, docs]), [text]);
    render(
      <CommandMenu
        open
        onOpenChange={onOpenChange}
        commands={[{ id: "new-issue", label: "Create new issue", run: newIssue }]}
        shortcuts={[{ label: "Command menu", keys: ["⌘", "K"] }]}
        useResults={useResults}
      />,
    );
    return { openIssue, openDoc, newIssue, onOpenChange, user: userEvent.setup() };
  }

  it("lists Issues, then Docs, then Actions once something is typed", async () => {
    const { user } = setupResults();
    expect(screen.queryByRole("group", { name: "Issues" })).not.toBeInTheDocument();
    await user.keyboard("sync");
    const groups = await screen.findAllByRole("group");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Issues", "Docs"]);
    const issue = screen.getByRole("option", { name: /Sync engine retries/ });
    expect(issue).toHaveTextContent("RMK-12");
    expect(issue).toHaveTextContent("Core Sync");
  });

  it("runs an issue result on Enter, then a doc result after arrows", async () => {
    const { user, openIssue, openDoc, onOpenChange } = setupResults();
    await user.keyboard("sync");
    await screen.findByRole("group", { name: "Issues" });
    await user.keyboard("{Enter}");
    expect(openIssue).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await user.keyboard("{ArrowDown}{Enter}");
    expect(openDoc).toHaveBeenCalledTimes(1);
  });

  it("keeps the Actions group for a typed text that matches an action", async () => {
    const { user, newIssue } = setupResults();
    await user.keyboard("new iss");
    await screen.findByRole("group", { name: "Issues" });
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(newIssue).toHaveBeenCalledTimes(1);
  });

  it("runs a doc result on click", async () => {
    const { user, openDoc } = setupResults();
    await user.keyboard("sync");
    await user.click(await screen.findByRole("option", { name: /Tiered sync/ }));
    expect(openDoc).toHaveBeenCalledTimes(1);
  });
});

describe("CommandMenu while a search is being read", () => {
  it("does not say there are no results until every group has answered", async () => {
    const pending: MenuResultGroup[] = [{ id: "docs", label: "Docs", rows: [], pending: true }];
    const answered: MenuResultGroup[] = [{ id: "docs", label: "Docs", rows: [] }];
    let groups = pending;
    const useResults = () => groups;
    const menu = () => (
      <CommandMenu
        open
        onOpenChange={() => {}}
        commands={[]}
        shortcuts={[]}
        useResults={useResults}
      />
    );
    const view = render(menu());
    await userEvent.setup().keyboard("zzz");
    expect(screen.queryByText("No results")).toBeNull();

    groups = answered;
    view.rerender(menu());
    expect(screen.getByText("No results")).toBeInTheDocument();
  });
});
