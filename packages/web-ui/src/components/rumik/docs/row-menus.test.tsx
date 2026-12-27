import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { docPlaceIn, type DocsRowActions } from "./doc-menus";
import { DocsExplorerSidebar, type DocsExplorerSectionView } from "./docs-explorer-sidebar";
import { KnowledgeBankTable } from "./knowledge-bank-table";

const doc = (id: string, label: string, key: string) => ({
  kind: "doc" as const,
  id,
  label,
  key,
  status: "draft",
});

const sections: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    nodes: [
      { kind: "folder", id: "f1", label: "Handbook", children: [doc("d1", "Onboarding", "DOC-1")] },
      { kind: "folder", id: "f2", label: "Empty", children: [] },
      doc("d2", "Pricing", "DOC-2"),
    ],
  },
  {
    kind: "shared",
    title: "SHARED WITH WEB",
    scopeKey: "team:T",
    nodes: [
      {
        kind: "shared",
        id: "d9",
        label: "Ops policy",
        key: "DOC-9",
        status: "published",
        role: "view",
        sourceLabel: "Ops",
      },
    ],
  },
];

function rowActions(overrides: Partial<DocsRowActions> = {}) {
  return {
    writeBlock: null,
    onRenameDoc: vi.fn(async () => undefined),
    onMoveDoc: vi.fn(),
    onDeleteDoc: vi.fn(),
    onRenameFolder: vi.fn(async () => undefined),
    onMoveFolder: vi.fn(),
    onDeleteFolder: vi.fn(),
    ...overrides,
  } satisfies DocsRowActions;
}

function sidebar(actions: DocsRowActions = rowActions()) {
  const onSelectDoc = vi.fn();
  const onNewDoc = vi.fn();
  render(
    <DocsExplorerSidebar
      sections={sections}
      compact={false}
      canCompact={false}
      onCompactChange={vi.fn()}
      sort="name"
      onSortChange={vi.fn()}
      onSelectDoc={onSelectDoc}
      onNewDoc={onNewDoc}
      onCreateFolder={vi.fn()}
      rowActions={actions}
    />,
  );
  return { actions, onSelectDoc, onNewDoc };
}

const row = (name: RegExp) => screen.getByRole("button", { name });
const items = () =>
  screen
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("aria-label") ?? item.textContent);
const item = (name: string) => screen.getByRole("menuitem", { name });

const DOC_ITEMS = ["Open", "Rename", "Move to folder", "Delete"];
const FOLDER_ITEMS = ["New doc", "New folder", "Rename", "Move to folder", "Delete empty folder"];

describe("doc row menu", () => {
  it("lists the same actions on right-click and on its … button", async () => {
    const user = userEvent.setup();
    sidebar();
    fireEvent.contextMenu(row(/^DOC-2/));
    await screen.findByRole("menu");
    expect(items()).toEqual(DOC_ITEMS);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Actions for Pricing" }));
    await screen.findByRole("menu");
    expect(items()).toEqual(DOC_ITEMS);
  });

  it.each(["{Shift>}{F10}{/Shift}", "{ContextMenu}"])(
    "opens on the focused row with %s",
    async (keys) => {
      const user = userEvent.setup();
      sidebar();
      act(() => row(/^DOC-2/).focus());
      await user.keyboard(keys);
      expect(await screen.findByRole("menu", { name: "Actions for Pricing" })).toBeInTheDocument();
    },
  );

  it("adds Open in new tab where the host has tabs, and moves and deletes by id", async () => {
    const user = userEvent.setup();
    const onOpenDocInNewTab = vi.fn();
    const { actions } = sidebar(rowActions({ onOpenDocInNewTab }));
    fireEvent.contextMenu(row(/^DOC-2/));
    await user.click(await screen.findByRole("menuitem", { name: "Open in new tab" }));
    expect(onOpenDocInNewTab).toHaveBeenCalledWith("d2");

    fireEvent.contextMenu(row(/^DOC-2/));
    act(() => item("Move to folder").focus());
    await user.keyboard("{ArrowRight}");
    const folder = await screen.findByRole("menuitem", { name: "Handbook" });
    act(() => folder.focus());
    await user.keyboard("{Enter}");
    expect(actions.onMoveDoc).toHaveBeenCalledWith("d2", "f1");

    fireEvent.contextMenu(row(/^DOC-2/));
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await vi.waitFor(() => expect(actions.onDeleteDoc).toHaveBeenCalledWith("d2"));
  });

  it.each([
    ["offline", { writeBlock: "You are offline." }, /^DOC-2/, "You are offline."],
    [
      "shared with the member",
      {},
      /^DOC-9/,
      "Shared with you. Only the owning team can change it.",
    ],
  ])("keeps writes off with the reason when %s", async (_, overrides, name, reason) => {
    sidebar(rowActions(overrides));
    fireEvent.contextMenu(row(name));
    await screen.findByRole("menu");
    expect(item("Open")).not.toHaveAttribute("aria-disabled", "true");
    for (const label of ["Rename", "Move to folder", "Delete"]) {
      expect(item(label)).toHaveAttribute("aria-disabled", "true");
      expect(item(label)).toHaveAccessibleDescription(reason);
    }
  });

  it("keeps only Delete off for a doc with an unsaved draft", async () => {
    sidebar(rowActions({ deleteDocBlock: () => "It has a draft that is not saved." }));
    fireEvent.contextMenu(row(/^DOC-2/));
    await screen.findByRole("menu");
    expect(item("Rename")).not.toHaveAttribute("aria-disabled", "true");
    expect(item("Delete")).toHaveAccessibleDescription("It has a draft that is not saved.");
  });
});

describe("folder row menu", () => {
  it("keeps Delete off while the folder holds something", async () => {
    sidebar();
    fireEvent.contextMenu(row(/^Handbook/));
    await screen.findByRole("menu");
    expect(items()).toEqual(FOLDER_ITEMS);
    expect(item("Delete empty folder")).toHaveAttribute("aria-disabled", "true");
    expect(item("Delete empty folder")).toHaveAccessibleDescription("Folder is not empty");
  });

  it("deletes an empty folder, from the … button too", async () => {
    const user = userEvent.setup();
    const { actions } = sidebar();
    await user.click(screen.getByRole("button", { name: "Actions for Empty" }));
    await screen.findByRole("menu");
    expect(items()).toEqual(FOLDER_ITEMS);
    await user.click(item("Delete empty folder"));
    expect(actions.onDeleteFolder).toHaveBeenCalledWith("f2");
  });

  it("leaves only New doc to a member who cannot change the scope's folders", async () => {
    sidebar(rowActions({ folderBlock: () => "Only an admin can change these folders." }));
    fireEvent.contextMenu(row(/^Empty/));
    await screen.findByRole("menu");
    expect(item("New doc")).not.toHaveAttribute("aria-disabled", "true");
    for (const label of ["New folder", "Rename", "Move to folder", "Delete empty folder"]) {
      expect(item(label)).toHaveAccessibleDescription("Only an admin can change these folders.");
    }
  });

  it("keeps every write off with the reason when offline, New doc included", async () => {
    sidebar(rowActions({ writeBlock: "You are offline." }));
    fireEvent.contextMenu(row(/^Empty/));
    await screen.findByRole("menu");
    for (const label of FOLDER_ITEMS) {
      const entry = item(label);
      expect(entry).toHaveAttribute("aria-disabled", "true");
      expect(entry).toHaveAccessibleDescription("You are offline.");
      expect(within(entry).getByText("You are offline.")).toBeInTheDocument();
    }
  });

  it("stacks a long reason under the label, also in Spanish", async () => {
    const reason = "Solo un administrador puede cambiar las carpetas del espacio de trabajo.";
    sidebar(rowActions({ folderBlock: () => reason }));
    fireEvent.contextMenu(row(/^Empty/));
    await screen.findByRole("menu");
    for (const label of ["New folder", "Rename", "Move to folder", "Delete empty folder"]) {
      const entry = item(label);
      expect(entry).toHaveAccessibleDescription(reason);
      const hint = within(entry).getByText(reason);
      const labelEl = within(entry).getByText(label);
      expect(hint.parentElement).toBe(labelEl.parentElement);
      expect(hint.parentElement).not.toBe(entry);
    }
  });

  it("opens with the keyboard", async () => {
    const user = userEvent.setup();
    sidebar();
    act(() => row(/^Handbook/).focus());
    await user.keyboard("{ContextMenu}");
    expect(await screen.findByRole("menu", { name: "Actions for Handbook" })).toBeInTheDocument();
  });
});

describe("rename in place", () => {
  async function rename(name: RegExp, actions = rowActions()) {
    const user = userEvent.setup();
    sidebar(actions);
    fireEvent.contextMenu(row(name));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: /^New name for / });
    await vi.waitFor(() => expect(field).toHaveFocus());
    return { user, field, actions };
  }

  it("saves a doc title on Enter and gives the row the keyboard back", async () => {
    const { user, actions } = await rename(/^DOC-2/);
    await user.keyboard("Price list{Enter}");
    expect(actions.onRenameDoc).toHaveBeenCalledWith("d2", "Price list");
    await vi.waitFor(() => expect(row(/^DOC-2/)).toHaveFocus());
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("saves a folder name on Enter", async () => {
    const { user, actions } = await rename(/^Handbook/);
    await user.keyboard("Guides{Enter}");
    expect(actions.onRenameFolder).toHaveBeenCalledWith("f1", "Guides");
  });

  it("cancels on Escape", async () => {
    const { user, actions } = await rename(/^DOC-2/);
    await user.keyboard("Price list{Escape}");
    expect(actions.onRenameDoc).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("saves when the field loses focus", async () => {
    const { user, actions } = await rename(/^DOC-2/);
    await user.keyboard("Price list");
    await user.tab();
    expect(actions.onRenameDoc).toHaveBeenCalledWith("d2", "Price list");
  });

  it("refuses an empty name", async () => {
    const { user, actions } = await rename(/^DOC-2/);
    await user.keyboard("{Backspace}{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("A name is required.");
    expect(actions.onRenameDoc).not.toHaveBeenCalled();
    await user.tab();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(actions.onRenameDoc).not.toHaveBeenCalled();
  });

  it("shows the server's refusal next to the field, and leaving it gives the name up", async () => {
    const onRenameFolder = vi.fn(async () => {
      throw new Error("A folder with this name already exists here.");
    });
    const { user, field } = await rename(/^Handbook/, rowActions({ onRenameFolder }));
    await user.keyboard("Empty{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A folder with this name already exists here.");
    expect(field).toHaveAccessibleDescription("A folder with this name already exists here.");
    await user.tab();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(onRenameFolder).toHaveBeenCalledTimes(1);
  });

  it("leaves the platform's own menu on the field, for paste and spelling", async () => {
    sidebar();
    fireEvent.contextMenu(row(/^DOC-2/));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "New name for Pricing" });

    const native = fireEvent.contextMenu(field);

    expect(native).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("Knowledge bank row menu", () => {
  function table(actions = rowActions()) {
    const onOpen = vi.fn();
    render(
      <KnowledgeBankTable
        rows={[
          {
            id: "d2",
            key: "DOC-2",
            title: "Pricing",
            status: "draft",
            scopeLabel: "Workspace",
            ownerName: "Ana",
            tags: [],
          },
        ]}
        query=""
        onQueryChange={vi.fn()}
        statusFilter=""
        onStatusFilterChange={vi.fn()}
        onOpen={onOpen}
        rowActions={actions}
        sections={sections}
      />,
    );
    return { actions, onOpen };
  }

  it("has the doc actions on right-click, by keyboard and on the … button", async () => {
    const user = userEvent.setup();
    table();
    const tableRow = screen.getByRole("row", { name: /DOC-2/ });
    fireEvent.contextMenu(within(tableRow).getByText("DOC-2"));
    await screen.findByRole("menu");
    expect(items()).toEqual(DOC_ITEMS);
    await user.keyboard("{Escape}");
    act(() => screen.getByRole("button", { name: "Pricing" }).focus());
    await user.keyboard("{Shift>}{F10}{/Shift}");
    await screen.findByRole("menu", { name: "Actions for Pricing" });
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Actions for Pricing" }));
    await screen.findByRole("menu");
    expect(items()).toEqual(DOC_ITEMS);
  });

  it("renames in place", async () => {
    const user = userEvent.setup();
    const { actions } = table();
    await user.click(screen.getByRole("button", { name: "Actions for Pricing" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = await screen.findByRole("textbox", { name: "New name for Pricing" });
    await vi.waitFor(() => expect(field).toHaveFocus());
    await user.keyboard("Price list{Enter}");
    expect(actions.onRenameDoc).toHaveBeenCalledWith("d2", "Price list");
  });
});

describe("docPlaceIn", () => {
  it("offers every folder of a joined a/b row", () => {
    const joined: DocsExplorerSectionView[] = [
      {
        kind: "workspace",
        title: "WORKSPACE",
        scopeKey: "ws",
        nodes: [
          {
            kind: "folder",
            id: "b",
            label: "a/b",
            chain: [
              { id: "a", name: "a" },
              { id: "b", name: "b" },
            ],
            children: [doc("d", "D", "DOC-4")],
          },
        ],
      },
    ];
    expect(docPlaceIn(joined, "d")).toEqual({
      shared: false,
      folderId: "b",
      folders: [
        { id: "a", label: "a" },
        { id: "b", label: "a / b" },
      ],
    });
    expect(docPlaceIn(joined, "missing")).toBeNull();
  });
});

describe("folder move menu", () => {
  const nestedFolders = [
    { id: "runbooks", name: "Runbooks" },
    { id: "releases", name: "Releases", parentFolderId: "runbooks" },
    { id: "archive", name: "Archive", parentFolderId: "releases" },
    { id: "design", name: "Design" },
  ];
  const folder = (id: string, label: string, children: DocsExplorerSectionView["nodes"] = []) => ({
    kind: "folder" as const,
    id,
    label,
    children,
  });
  const nested: DocsExplorerSectionView[] = [
    {
      kind: "workspace",
      title: "WORKSPACE",
      scopeKey: "ws",
      folders: nestedFolders,
      nodes: [
        folder("runbooks", "Runbooks", [
          folder("releases", "Releases", [folder("archive", "Archive")]),
        ]),
        folder("design", "Design"),
      ],
    },
  ];

  function renderSidebar(sections: DocsExplorerSectionView[], actions = rowActions()) {
    const onSelectDoc = vi.fn();
    render(
      <DocsExplorerSidebar
        sections={sections}
        compact={false}
        canCompact={false}
        onCompactChange={vi.fn()}
        sort="name"
        onSortChange={vi.fn()}
        onSelectDoc={onSelectDoc}
        onNewDoc={vi.fn()}
        onCreateFolder={vi.fn()}
        rowActions={actions}
      />,
    );
    return actions;
  }

  async function openMove(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
    fireEvent.contextMenu(row(name));
    await screen.findByRole("menu");
    act(() => item("Move to folder").focus());
    await user.keyboard("{ArrowRight}");
    await screen.findAllByRole("menu");
  }

  it("offers paths, excludes the folder and descendants, and keeps the current parent Here now", async () => {
    const user = userEvent.setup();
    renderSidebar(nested);
    await openMove(user, /^Archive/);
    expect(item("No folder")).toBeInTheDocument();
    expect(item("Runbooks")).toBeInTheDocument();
    expect(item("Design")).toBeInTheDocument();
    expect(item("Runbooks / Releases")).toHaveAttribute("aria-disabled", "true");
    expect(item("Runbooks / Releases")).toHaveAccessibleDescription("Here now");
    expect(screen.queryByRole("menuitem", { name: "Archive" })).not.toBeInTheDocument();
  });

  it("leaves out the whole subtree of the folder that moves", async () => {
    const user = userEvent.setup();
    renderSidebar(nested);
    await openMove(user, /^Runbooks/);
    expect(item("No folder")).toHaveAttribute("aria-disabled", "true");
    expect(item("No folder")).toHaveAccessibleDescription("Here now");
    expect(item("Design")).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Runbooks / Releases" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Runbooks / Releases / Archive" }),
    ).not.toBeInTheDocument();
  });

  it("moves a folder to the scope root with null", async () => {
    const user = userEvent.setup();
    const actions = renderSidebar(nested);
    await openMove(user, /^Archive/);
    await user.click(item("No folder"));
    expect(actions.onMoveFolder).toHaveBeenCalledWith("archive", null);
  });

  it("acts on the last folder of a compact chain and disables its real parent", async () => {
    const user = userEvent.setup();
    const compact: DocsExplorerSectionView[] = [
      {
        kind: "workspace",
        title: "WORKSPACE",
        scopeKey: "ws",
        folders: nestedFolders,
        nodes: [
          {
            ...folder("releases", "Runbooks/Releases", [folder("archive", "Archive")]),
            chain: [
              { id: "runbooks", name: "Runbooks" },
              { id: "releases", name: "Releases" },
            ],
          },
          folder("design", "Design"),
        ],
      },
    ];
    const actions = renderSidebar(compact);
    await openMove(user, /^Runbooks\/Releases/);
    expect(item("Runbooks")).toHaveAttribute("aria-disabled", "true");
    expect(item("Runbooks")).toHaveAccessibleDescription("Here now");
    expect(screen.queryByRole("menuitem", { name: /Archive/ })).not.toBeInTheDocument();
    await user.click(item("Design"));
    expect(actions.onMoveFolder).toHaveBeenCalledWith("releases", "design");
  });

  it("disables a target where the moved subtree would pass 8 levels", async () => {
    const user = userEvent.setup();
    const chainFolders = Array.from({ length: 8 }, (_, index) => ({
      id: `l${index}`,
      name: `L${index}`,
      ...(index === 0 ? {} : { parentFolderId: `l${index - 1}` }),
    }));
    const chainNode = (index: number): DocsExplorerSectionView["nodes"][number] =>
      folder(`l${index}`, `L${index}`, index < 7 ? [chainNode(index + 1)] : []);
    renderSidebar([
      {
        kind: "workspace",
        title: "WORKSPACE",
        scopeKey: "ws",
        folders: [...chainFolders, { id: "other", name: "Other" }],
        nodes: [chainNode(0), folder("other", "Other")],
      },
    ]);
    await openMove(user, /^L0/);
    const other = item("Other");
    expect(other).toHaveAttribute("aria-disabled", "true");
    expect(within(other).getByText("Folders nest at most 8 levels")).toBeInTheDocument();
    expect(other).toHaveAccessibleDescription("Folders nest at most 8 levels");
  });

  it("disables Move to folder with the reason when no target can be picked", async () => {
    renderSidebar([
      {
        kind: "workspace",
        title: "WORKSPACE",
        scopeKey: "ws",
        folders: [{ id: "solo", name: "Solo" }],
        nodes: [folder("solo", "Solo")],
      },
    ]);
    fireEvent.contextMenu(row(/^Solo/));
    await screen.findByRole("menu");
    const move = item("Move to folder");
    expect(move).toHaveAttribute("aria-disabled", "true");
    expect(move).toHaveAccessibleDescription("There are no folders here yet");
    expect(within(move).getByText("There are no folders here yet")).toBeInTheDocument();
  });

  it("does not overflow the stack when the raw folder rows hold a cycle", async () => {
    renderSidebar([
      {
        kind: "workspace",
        title: "WORKSPACE",
        scopeKey: "ws",
        folders: [
          { id: "alpha", name: "Alpha", parentFolderId: "beta" },
          { id: "beta", name: "Beta", parentFolderId: "alpha" },
        ],
        nodes: [folder("alpha", "Alpha")],
      },
    ]);
    fireEvent.contextMenu(row(/^Alpha/));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(item("Move to folder")).toBeInTheDocument();
  });

  it("draws icons on doc and folder menu rows", async () => {
    renderSidebar(sections);
    fireEvent.contextMenu(row(/^DOC-2/));
    await screen.findByRole("menu");
    for (const label of ["Open", "Rename", "Move to folder", "Delete"]) {
      expect(item(label).querySelector("svg")).not.toBeNull();
    }
    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(row(/^Empty/));
    await screen.findByRole("menu");
    for (const label of ["New doc", "New folder", "Rename", "Move to folder"]) {
      expect(item(label).querySelector("svg")).not.toBeNull();
    }
  });
});
