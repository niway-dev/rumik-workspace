import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { useMemo } from "react";
import { CommandMenu, type MenuCommand, type MenuResultGroup } from "./command-menu";

function setup() {
  const newIssue = vi.fn();
  const openSettings = vi.fn();
  const onOpenChange = vi.fn();
  const commands: MenuCommand[] = [
    { id: "new-issue", label: "Create new issue", keys: ["C"], run: newIssue },
    { id: "open-settings", label: "Open settings", run: openSettings },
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
  return { newIssue, openSettings, onOpenChange, user: userEvent.setup() };
}

describe("CommandMenu", () => {
  it("focuses the search and lists the actions in order", () => {
    setup();
    expect(screen.getByRole("combobox", { name: "Search or jump to…" })).toHaveFocus();
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toMatch(/^Create new issue/);
    expect(options[1]).toMatch(/^Open settings/);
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

  it("shows a disabled action but never runs it", async () => {
    const run = vi.fn();
    const { user } = setup();
    cleanup();
    render(
      <CommandMenu
        open
        onOpenChange={() => {}}
        commands={[
          {
            id: "new-issue",
            label: "Create new issue",
            disabled: true,
            path: "Create a team first",
            run,
          },
        ]}
        shortcuts={[]}
      />,
    );
    const option = screen.getByRole("option", { name: /Create new issue/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveTextContent("Create a team first");
    await user.keyboard("{Enter}");
    expect(run).not.toHaveBeenCalled();
  });

  it("filters by typing and runs the match", async () => {
    const { user, openSettings, newIssue } = setup();
    await user.keyboard("settings");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(1));
    await user.keyboard("{Enter}");
    expect(openSettings).toHaveBeenCalledTimes(1);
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
    const { user, openSettings } = setup();
    await user.click(screen.getByRole("option", { name: /Open settings/ }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });
});

describe("CommandMenu Enter after arrows", () => {
  it("runs the row the arrows moved to", async () => {
    const { user, openSettings, newIssue } = setup();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(newIssue).not.toHaveBeenCalled();
  });

  it("runs the first row after going down and back up", async () => {
    const { user, openSettings, newIssue } = setup();
    await user.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(newIssue).toHaveBeenCalledTimes(1);
    expect(openSettings).not.toHaveBeenCalled();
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

const names = () => screen.queryAllByRole("option").map((option) => option.textContent);
const selected = () => screen.queryByRole("option", { selected: true });
const search = () => screen.getByRole("combobox", { name: "Search or jump to…" });

type PaletteCase = {
  groups?: (text: string) => MenuResultGroup[];
  online?: boolean;
};

function setupPalette({ groups = () => [], online = true }: PaletteCase = {}) {
  const create = vi.fn();
  const newDoc = vi.fn();
  const onOpenChange = vi.fn();
  const useResults = (text: string) => useMemo(() => groups(text), [text]);
  render(
    <CommandMenu
      open
      onOpenChange={onOpenChange}
      commands={[{ id: "new-doc", label: "Create new doc", run: newDoc }]}
      shortcuts={[{ label: "Command menu", keys: ["⌘", "K"] }]}
      useResults={useResults}
      onCreatePrivateDoc={create}
      online={online}
    />,
  );
  return { create, newDoc, onOpenChange, user: userEvent.setup() };
}

const docGroup = (rows: MenuResultGroup["rows"], label = "Docs"): MenuResultGroup => ({
  id: "docs",
  label,
  rows,
});

const row = (label: string, extra: Partial<MenuResultGroup["rows"][number]> = {}) => ({
  id: label,
  label,
  run: vi.fn(),
  ...extra,
});

describe("CommandMenu on an empty query", () => {
  it("lists the groups the app answers with, above the actions, the first row highlighted", () => {
    setupPalette({ groups: () => [docGroup([row("Tiered sync")], "Recent docs")] });
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual([
      "Recent docs",
      "Actions",
    ]);
    expect(selected()).toHaveTextContent("Tiered sync");
    expect(names()).toEqual(["Tiered sync", "Create new doc"]);
  });

  it("offers no create row and says nothing about results", () => {
    setupPalette();
    expect(screen.queryByText(/as a new private doc/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the key hints under the list, typed or not", async () => {
    const { user } = setupPalette();
    const hints = () => screen.getByRole("contentinfo", { name: "Keys" });
    expect(hints()).toHaveTextContent("↑↓ move↵ openesc close");
    await user.keyboard("zz");
    expect(hints()).toHaveTextContent("↑↓ move↵ openesc close");
  });
});

describe("CommandMenu rows", () => {
  const groups = () => [
    docGroup([
      row("Sync engine sync", { path: "Engineering / Specs" }),
      row("Roadmap", { code: "DOC-3", path: "Private", private: true }),
    ]),
  ];

  it("marks the first match in a title, whatever its case, and none when it has no match", async () => {
    const { user } = setupPalette({ groups });
    await user.keyboard("SYNC");
    const [first, second] = screen.getAllByRole("option");
    expect([...first!.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["Sync"]);
    expect(second!.querySelector("mark")).toBeNull();
  });

  it("shows the key, the title and the path", () => {
    setupPalette({ groups });
    const roadmap = screen.getByRole("option", { name: /Roadmap/ });
    expect(roadmap.textContent).toBe("DOC-3RoadmapPrivate");
  });

  it("paints the icon of a private doc", () => {
    setupPalette({
      groups: () => [
        docGroup([row("Mine", { private: true, icon: "i" }), row("Ours", { icon: "i" })]),
      ],
    });
    expect(
      screen.getByRole("option", { name: /Mine/ }).querySelector("[data-private]"),
    ).not.toBeNull();
    expect(screen.getByRole("option", { name: /Ours/ }).querySelector("[data-private]")).toBeNull();
  });
});

describe("CommandMenu create row", () => {
  const found = (text: string) => (text === "" ? [] : [docGroup([row("Sync notes")])]);

  it("is the last action, carries the typed text and is not highlighted by default", async () => {
    const { user } = setupPalette({ groups: found });
    await user.keyboard("  sync  ");
    const actions = screen.getByRole("group", { name: "Actions" });
    const create = within(actions).getAllByRole("option").at(-1)!;
    expect(create).toHaveTextContent("Create “sync” as a new private doc");
    expect(create).toHaveTextContent(/⌘↵|Ctrl\+↵/);
    expect(create.querySelector("mark")).toBeNull();
    expect(selected()).toHaveTextContent("Sync notes");
  });

  it("is created by Ctrl+Enter or Meta+Enter whatever row is highlighted, closing first", async () => {
    for (const chord of ["{Control>}{Enter}{/Control}", "{Meta>}{Enter}{/Meta}"]) {
      const { user, create, onOpenChange } = setupPalette({ groups: found });
      await user.keyboard("sync");
      await user.keyboard(chord);
      expect(create).toHaveBeenCalledExactlyOnceWith("sync");
      expect(onOpenChange).toHaveBeenCalledWith(false);
      cleanup();
    }
  });

  it("ignores the chord while composing and on a held key's repeats", async () => {
    const { user, create } = setupPalette({ groups: found });
    await user.keyboard("sync");
    fireEvent.keyDown(search(), { key: "Enter", ctrlKey: true, isComposing: true });
    fireEvent.keyDown(search(), { key: "Enter", ctrlKey: true, repeat: true });
    expect(create).not.toHaveBeenCalled();
  });

  it("is the highlighted row when it is the only one, under the no-results line", async () => {
    const { user, create } = setupPalette();
    await user.keyboard("zzz");
    expect(screen.getByRole("status")).toHaveTextContent(
      "No doc, issue or action is called “zzz”.",
    );
    expect(selected()).toHaveTextContent("Create “zzz” as a new private doc");
    await user.keyboard("{Enter}");
    expect(create).toHaveBeenCalledExactlyOnceWith("zzz");
  });

  it("waits for a search still running: no highlight, no no-results line, Enter does nothing", async () => {
    const { user, create } = setupPalette({
      groups: () => [{ id: "docs", label: "Docs", rows: [], pending: true }],
    });
    await user.keyboard("zzz{Enter}");
    expect(screen.queryByRole("status")).toBeNull();
    expect(selected()).toBeNull();
    expect(create).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(create).toHaveBeenCalledExactlyOnceWith("zzz");
  });

  it("shows why it is unavailable and then does nothing", async () => {
    const { user, create, onOpenChange } = setupPalette({ online: false });
    await user.keyboard("zzz");
    const option = screen.getByRole("option", { name: /as a new private doc/ });
    expect(option).toHaveTextContent("Creating a doc needs a connection.");
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(selected()).toBeNull();
    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.click(option);
    expect(create).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("CommandMenu pointer and Escape", () => {
  it("highlights the row under the pointer and names it to the field", async () => {
    const { user, openSettings } = setup();
    const option = screen.getByRole("option", { name: /Open settings/ });
    await user.hover(option);
    expect(option).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-activedescendant", option.id);
    await user.keyboard("{Enter}");
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape", async () => {
    const { user, onOpenChange } = setup();
    await user.keyboard("{Escape}");
    // Base UI adds its event details as a second argument.
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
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
    expect(screen.queryByRole("status")).toBeNull();

    groups = answered;
    view.rerender(menu());
    expect(screen.getByRole("status")).toHaveTextContent(
      "No doc, issue or action is called “zzz”.",
    );
  });
});

describe("CommandMenu while a group above is still being read", () => {
  const openIssue = vi.fn();
  const issue = row("Sync engine retries", { run: openIssue });
  // Docs first and not answered yet, as on the web in Docs; the issue index answers at once.
  const groups = (): MenuResultGroup[] => [
    { id: "docs", label: "Docs", rows: [], pending: true },
    { id: "issues", label: "Issues", rows: [issue] },
  ];

  it("highlights no row under it, so a fast Enter runs nothing until arrows choose", async () => {
    openIssue.mockClear();
    const { user, newDoc, create } = setupPalette({ groups });
    await user.keyboard("new{Enter}");
    expect(selected()).toBeNull();
    expect(openIssue).not.toHaveBeenCalled();
    expect(newDoc).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(openIssue).toHaveBeenCalledTimes(1);
  });

  it("leaves an action unchosen too, and runs it once the pointer chooses it", async () => {
    const { user, newDoc } = setupPalette({ groups: () => groups().slice(0, 1) });
    await user.keyboard("new{Enter}");
    expect(newDoc).not.toHaveBeenCalled();
    await user.hover(screen.getByRole("option", { name: /Create new doc/ }));
    await user.keyboard("{Enter}");
    expect(newDoc).toHaveBeenCalledTimes(1);
  });

  it("keeps the rows above it runnable by a plain Enter", async () => {
    openIssue.mockClear();
    const { user } = setupPalette({ groups: () => [...groups()].reverse() });
    await user.keyboard("sync");
    expect(selected()).toHaveTextContent("Sync engine retries");
    await user.keyboard("{Enter}");
    expect(openIssue).toHaveBeenCalledTimes(1);
  });
});
