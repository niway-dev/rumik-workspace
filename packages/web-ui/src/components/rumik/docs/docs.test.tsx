import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DocInspectorDrawer } from "./doc-inspector-drawer";
import { DocPropertiesStrip } from "./doc-properties-strip";
import { DocSharePopover } from "./doc-share-popover";
import {
  DocsExplorerSidebar,
  folderIdsAbove,
  type DocsExplorerSectionView,
} from "./docs-explorer-sidebar";
import { consumeNewDocFocus, markNewDocFocus } from "./new-doc-focus";
import { DocsHeaderBar } from "./docs-header-bar";
import { IssueSpecDocPicker } from "./issue-spec-doc-picker";
import { KnowledgeBankTable } from "./knowledge-bank-table";
import {
  OfflineConflictView,
  type OfflineConflictHunkView,
  type OfflineConflictViewProps,
} from "./offline-conflict-view";
import { OrphanedDraftsNotice } from "./orphaned-drafts-notice";

const sections: DocsExplorerSectionView[] = [
  {
    kind: "workspace",
    title: "WORKSPACE",
    scopeKey: "ws",
    nodes: [
      {
        kind: "folder",
        id: "f1",
        label: "Handbook",
        children: [
          { kind: "doc", id: "d1", label: "Onboarding", key: "DOC-1", status: "published" },
        ],
      },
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
        sourceLabel: "Ops (shared)",
      },
    ],
  },
  { kind: "drafts", title: "PRIVATE", scopeKey: "user:M", nodes: [] },
];

function sidebar(overrides: Partial<Parameters<typeof DocsExplorerSidebar>[0]> = {}) {
  const props = {
    sections,
    compact: false,
    canCompact: true,
    onCompactChange: vi.fn(),
    sort: "name" as const,
    onSortChange: vi.fn(),
    backHref: "/w/acme",
    onSelectDoc: vi.fn(),
    onNewDoc: vi.fn(),
    onCreateFolder: vi.fn(),
    ...overrides,
  };
  render(<DocsExplorerSidebar {...props} />);
  return props;
}

describe("new doc focus", () => {
  it("is taken once, by the doc it was marked for", () => {
    markNewDocFocus("d-new");
    expect(consumeNewDocFocus("other")).toBe(false);
    expect(consumeNewDocFocus("d-new")).toBe(true);
    expect(consumeNewDocFocus("d-new")).toBe(false);
  });
});

describe("folderIdsAbove", () => {
  it("lists the folders that hold a doc, outermost first", () => {
    const nodes: DocsExplorerSectionView["nodes"] = [
      {
        kind: "folder",
        id: "outer",
        label: "Outer",
        children: [
          {
            kind: "folder",
            id: "inner",
            label: "Inner",
            children: [{ kind: "doc", id: "d", label: "D", key: "DOC-1", status: "draft" }],
          },
        ],
      },
      { kind: "doc", id: "root", label: "Root", key: "DOC-2", status: "draft" },
    ];
    expect(folderIdsAbove(nodes, "d")).toEqual(["outer", "inner"]);
    expect(folderIdsAbove(nodes, "root")).toEqual([]);
    expect(folderIdsAbove(nodes, "missing")).toEqual([]);
  });
});

describe("DocsExplorerSidebar", () => {
  const draftDoc = {
    kind: "doc" as const,
    id: "e",
    label: "Spec me",
    key: "DOC-3",
    status: "draft",
  };
  const team = (nodes: DocsExplorerSectionView["nodes"] = []): DocsExplorerSectionView => ({
    kind: "team",
    title: "WEB",
    teamName: "Web",
    scopeKey: "team:T",
    nodes,
  });
  const withTeam = (nodes?: DocsExplorerSectionView["nodes"]): DocsExplorerSectionView[] => [
    ...sections.slice(0, 1),
    team(nodes),
    ...sections.slice(1),
  ];
  const openNewMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "New" }));
    return screen.findByRole("menu");
  };

  it("labels a doc with no title as a muted Untitled", () => {
    sidebar({
      sections: [
        {
          kind: "drafts",
          title: "PRIVATE",
          scopeKey: "user:m1",
          nodes: [{ ...draftDoc, label: "" }],
        },
      ],
    });
    expect(screen.getByRole("button", { name: /Untitled/ })).toBeInTheDocument();
  });

  it("opens a collapsed folder when the selected doc is inside it", () => {
    const props = {
      sections,
      compact: false,
      canCompact: false,
      onCompactChange: vi.fn(),
      sort: "name" as const,
      onSortChange: vi.fn(),
      onSelectDoc: vi.fn(),
      onNewDoc: vi.fn(),
      onCreateFolder: vi.fn(),
    };
    const view = render(<DocsExplorerSidebar {...props} selectedDocId={null} />);
    fireEvent.click(screen.getByRole("button", { name: /^Handbook/ }));
    expect(screen.queryByRole("button", { name: /Onboarding/ })).not.toBeInTheDocument();
    view.rerender(<DocsExplorerSidebar {...props} selectedDocId="d1" />);
    expect(screen.getByRole("button", { name: /Onboarding/ })).toBeInTheDocument();
  });

  it("has one header: Docs to the home, the view options and New", () => {
    const onGoHome = vi.fn();
    sidebar({ onGoHome });
    const heading = screen.getByRole("heading", { name: "Docs" });
    fireEvent.click(within(heading).getByRole("button", { name: "Docs" }));
    expect(onGoHome).toHaveBeenCalledTimes(1);
    // No scope or count beside the title: each section says its own.
    expect(heading.parentElement).toHaveTextContent(/^DocsNew$/);
    expect(screen.getByRole("button", { name: "Sort and view options" })).toHaveAttribute(
      "title",
      "Sort by updated or name",
    );
    expect(screen.getByRole("button", { name: "New" })).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getByRole("link", { name: "Workspace" })).toHaveAttribute("href", "/w/acme");
  });

  it("drops ← Workspace in the panel and keeps a plain Docs title without a home handler", () => {
    sidebar({ inPanel: true });
    expect(screen.queryByRole("link", { name: "Workspace" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Docs" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
  });

  it("searches from one button that shows the palette's keys: no filter field, no scope pills", () => {
    const onOpenSearch = vi.fn();
    sidebar({ onOpenSearch, searchKeys: "⌘K" });
    const search = screen.getByRole("button", { name: "Search docs" });
    expect(search).toHaveTextContent("Search docs");
    expect(search).toHaveTextContent("⌘K");
    fireEvent.click(search);
    expect(onOpenSearch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("creates a doc from New where the host says, and names that place", async () => {
    const user = userEvent.setup();
    const drafts = sidebar({ newDocScopeKey: "user:M" });
    let menu = await openNewMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Doc private draft" }));
    expect(drafts.onNewDoc).toHaveBeenCalledWith({ scopeKey: "user:M" });
    cleanup();

    const inTeam = sidebar({ sections: withTeam(), newDocScopeKey: "team:T" });
    menu = await openNewMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Doc Web" }));
    expect(inTeam.onNewDoc).toHaveBeenCalledWith({ scopeKey: "team:T" });
    cleanup();

    sidebar({ newDocScopeKey: "ws" });
    menu = await openNewMenu(user);
    expect(within(menu).getByRole("menuitem", { name: "Doc Workspace" })).toBeInTheDocument();
  });

  it("offers no doc from New until the host knows where it goes", async () => {
    const user = userEvent.setup();
    const props = sidebar();
    const menu = await openNewMenu(user);
    const item = within(menu).getByRole("menuitem", { name: "Doc" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    await user.click(item);
    expect(props.onNewDoc).not.toHaveBeenCalled();
  });

  it("offers Import Markdown… in New only when the host handles it", async () => {
    const user = userEvent.setup();
    sidebar();
    let menu = await openNewMenu(user);
    expect(within(menu).queryByRole("menuitem", { name: "Import Markdown…" })).toBeNull();
    cleanup();

    const onImport = vi.fn();
    sidebar({ onImport });
    menu = await openNewMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Import Markdown…" }));
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it("names a folder from New in the open team, else in the drafts", async () => {
    const user = userEvent.setup();
    for (const [given, scopeKey] of [
      [sections, "user:M"],
      [withTeam(), "team:T"],
    ] as const) {
      const props = sidebar({ sections: [...given] });
      const menu = await openNewMenu(user);
      await user.click(within(menu).getByRole("menuitem", { name: "Folder" }));
      fireEvent.change(await screen.findByLabelText("Folder name"), {
        target: { value: "Notes" },
      });
      fireEvent.keyDown(screen.getByLabelText("Folder name"), { key: "Enter" });
      expect(props.onCreateFolder).toHaveBeenCalledWith({ scopeKey }, "Notes");
      cleanup();
    }
  });

  it("sorts by last edit or by name from the options menu", async () => {
    const user = userEvent.setup();
    const props = sidebar();
    await user.click(screen.getByRole("button", { name: "Sort and view options" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitemradio", { name: "Name" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(within(menu).getByRole("menuitemradio", { name: "Last edited" }));
    expect(props.onSortChange).toHaveBeenCalledWith("updated");
  });

  it("joins single-folder paths from the options menu, and says whether it is on", async () => {
    const user = userEvent.setup();
    for (const compact of [false, true]) {
      const props = sidebar({ compact });
      await user.click(screen.getByRole("button", { name: "Sort and view options" }));
      const item = await screen.findByRole("menuitemcheckbox", {
        name: "Join single-folder paths",
      });
      expect(item).toHaveAttribute("aria-checked", String(compact));
      await user.click(item);
      expect(props.onCompactChange).toHaveBeenCalledWith(!compact);
      cleanup();
    }
  });

  it("offers no path joining when the tree has nothing to join", async () => {
    const user = userEvent.setup();
    sidebar({ canCompact: false });
    await user.click(screen.getByRole("button", { name: "Sort and view options" }));
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  });

  it("lists Private, the teams, the Workspace and Shared with me, with their doc counts", () => {
    sidebar({ sections: withTeam([draftDoc]) });
    expect(
      screen.getAllByRole("region").map((region) => region.getAttribute("aria-label")),
    ).toEqual(["Private · only you", "Web", "Workspace", "Shared with me"]);
    const caption = (name: string) =>
      within(screen.getByRole("region", { name })).getByText(name, { selector: "span[title]" });
    expect(caption("Web")).toHaveAttribute("title", "Visible to team Web");
    expect(caption("Workspace")).toHaveAttribute("title", "Visible to everyone in the workspace");
    expect(caption("Private · only you")).toHaveAttribute("title", "Only you");
    expect(caption("Web").nextElementSibling).toHaveTextContent("1");
  });

  it("always shows Private, and says what lands there while it is empty", () => {
    sidebar();
    const drafts = screen.getByRole("region", { name: "Private · only you" });
    expect(
      within(drafts).getByText("Your drafts land here. Nobody else sees them."),
    ).toBeInTheDocument();
  });

  it("folds the empty scopes into one line, with the grammar of its count", () => {
    sidebar({ sections: withTeam() });
    expect(screen.queryByRole("region", { name: "Web" })).toBeNull();
    expect(screen.getByTestId("empty-scopes")).toHaveTextContent(
      "Web is empty. It shows up when it has something.",
    );
    cleanup();

    sidebar({
      sections: [
        { kind: "workspace", title: "WORKSPACE", scopeKey: "ws", nodes: [] },
        team(),
        { kind: "shared", title: "SHARED WITH WEB", scopeKey: "team:T", nodes: [] },
        { kind: "drafts", title: "PRIVATE", scopeKey: "user:M", nodes: [] },
      ],
    });
    expect(screen.getByTestId("empty-scopes")).toHaveTextContent(
      "Web, Workspace and Shared with me are empty. They show up when they have something.",
    );
  });

  it("reveals an empty scope by its name, with its actions, so a doc can be made there", async () => {
    const user = userEvent.setup();
    const props = sidebar({ sections: withTeam(), onExplainScopes: vi.fn() });
    await user.click(screen.getByRole("button", { name: "Show Web" }));
    const region = screen.getByRole("region", { name: "Web" });
    expect(within(region).getByText("No docs yet.")).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "What is Web?" })).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "New folder in Web" })).toBeInTheDocument();
    const add = within(region).getByRole("button", { name: "New doc in Web" });
    expect(add).toHaveFocus();
    await user.click(add);
    expect(props.onNewDoc).toHaveBeenCalledWith({ scopeKey: "team:T" });
    expect(screen.queryByTestId("empty-scopes")).toBeNull();
  });

  it("moves the keyboard to a revealed scope once, never again when its section comes back", async () => {
    const user = userEvent.setup();
    const props = {
      compact: false,
      canCompact: false,
      onCompactChange: vi.fn(),
      sort: "name" as const,
      onSortChange: vi.fn(),
      onSelectDoc: vi.fn(),
      onNewDoc: vi.fn(),
      onCreateFolder: vi.fn(),
      onOpenSearch: vi.fn(),
    };
    const view = render(<DocsExplorerSidebar {...props} sections={withTeam()} />);
    await user.click(screen.getByRole("button", { name: "Show Web" }));
    const add = () => screen.getByRole("button", { name: "New doc in Web" });
    expect(add()).toHaveFocus();

    // The host's trees go away (another team, or still loading) and come back.
    view.rerender(<DocsExplorerSidebar {...props} sections={[]} />);
    const search = screen.getByRole("button", { name: "Search docs" });
    act(() => search.focus());
    view.rerender(<DocsExplorerSidebar {...props} sections={withTeam()} />);

    expect(add()).not.toHaveFocus();
    expect(search).toHaveFocus();
  });

  it("reveals an empty Shared with me without any action to create in it", async () => {
    const user = userEvent.setup();
    sidebar({
      sections: [{ kind: "shared", title: "SHARED WITH WEB", scopeKey: "team:T", nodes: [] }],
    });
    await user.click(screen.getByRole("button", { name: "Show Shared with me" }));
    const region = screen.getByRole("region", { name: "Shared with me" });
    expect(within(region).getByText("Nothing shared.")).toBeInTheDocument();
    expect(within(region).queryByRole("button", { name: /^New/ })).toBeNull();
  });

  it("does not call a scope with only an empty folder empty", () => {
    sidebar({ sections: withTeam([{ kind: "folder", id: "f9", label: "Plans", children: [] }]) });
    expect(screen.getByRole("region", { name: "Web" })).toBeInTheDocument();
    expect(screen.queryByTestId("empty-scopes")).toBeNull();
  });

  it("draws no section and no quiet line while there are no trees yet", () => {
    sidebar({ sections: [] });
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByTestId("empty-scopes")).toBeNull();
  });

  it("opens the docs table from the foot only when the host handles it", () => {
    sidebar();
    expect(screen.queryByRole("button", { name: "All docs as a table" })).toBeNull();
    cleanup();
    const onOpenTable = vi.fn();
    sidebar({ onOpenTable });
    fireEvent.click(screen.getByRole("button", { name: "All docs as a table" }));
    expect(onOpenTable).toHaveBeenCalledTimes(1);
  });

  it("opens a doc, collapses a folder and creates in a section", () => {
    const props = sidebar();
    fireEvent.click(screen.getByRole("button", { name: /Onboarding/ }));
    expect(props.onSelectDoc).toHaveBeenCalledWith("d1");
    fireEvent.click(screen.getByRole("button", { name: /Handbook/, expanded: true }));
    expect(screen.queryByRole("button", { name: /Onboarding/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New doc in Private" }));
    expect(props.onNewDoc).toHaveBeenCalledWith({ scopeKey: "user:M" });
    // A folder is named in an in-app dialog: Enter confirms, Esc cancels, and there is no prompt.
    const prompt = vi.spyOn(window, "prompt");
    fireEvent.click(screen.getByRole("button", { name: "New folder in Workspace" }));
    const name = screen.getByLabelText("Folder name");
    fireEvent.change(name, { target: { value: "  Specs  " } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(props.onCreateFolder).toHaveBeenCalledWith({ scopeKey: "ws" }, "Specs");
    expect(prompt).not.toHaveBeenCalled();
    prompt.mockRestore();
  });

  it("cancels a folder name with Escape and ignores an empty one", async () => {
    const props = sidebar();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "New folder in Workspace" }));
    await user.keyboard("{Enter}");
    expect(props.onCreateFolder).not.toHaveBeenCalled();
    await user.keyboard("Drop me{Escape}");
    expect(screen.queryByLabelText("Folder name")).not.toBeInTheDocument();
    expect(props.onCreateFolder).not.toHaveBeenCalled();
  });

  it("creates a folder inside a folder, and counts the docs under each folder", () => {
    const props = sidebar();
    expect(screen.getByLabelText("1 docs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New folder in Handbook" }));
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Legal" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(props.onCreateFolder).toHaveBeenCalledWith(
      { scopeKey: "ws", parentFolderId: "f1" },
      "Legal",
    );
  });

  it("puts the doc key before the title and marks a draft's icon as Private", () => {
    sidebar({
      sections: [{ kind: "drafts", title: "PRIVATE", scopeKey: "user:m1", nodes: [draftDoc] }],
    });
    const row = screen.getByRole("button", { name: /Spec me/ });
    expect(row.textContent).toMatch(/^DOC-3Spec me/);
    expect(within(row).getByRole("img", { name: "Private" })).toBeInTheDocument();
    // A published doc of a team is not private.
    cleanup();
    sidebar();
    expect(
      within(screen.getByRole("button", { name: /Onboarding/ })).queryByRole("img"),
    ).not.toBeInTheDocument();
  });

  it("draws a (?) on every section only when the host explains scopes, and it opens that page", () => {
    sidebar();
    expect(screen.queryByRole("button", { name: /^What is / })).not.toBeInTheDocument();
    cleanup();

    const onExplainScopes = vi.fn();
    sidebar({ onExplainScopes });
    for (const [title, name] of [
      ["Workspace", "Workspace"],
      ["Shared with me", "Shared with me"],
      ["Private · only you", "Private"],
    ]) {
      const region = screen.getByRole("region", { name: title });
      fireEvent.click(within(region).getByRole("button", { name: `What is ${name}?` }));
    }
    expect(onExplainScopes).toHaveBeenCalledTimes(3);
  });

  it("creates nothing in a shared section and marks the selected doc", () => {
    sidebar({ selectedDocId: "d1" });
    const shared = screen.getByRole("region", { name: "Shared with me" });
    expect(within(shared).queryByRole("button", { name: /New doc/ })).not.toBeInTheDocument();
    expect(within(shared).getByText("Ops (shared) · view")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Onboarding/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("hides zero badges and reports the non-zero ones", () => {
    const onOpenInbox = vi.fn();
    sidebar({ inboxCount: 3, agentsCount: 0, onOpenInbox });
    expect(screen.queryByRole("button", { name: /Agents/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Inbox, 3 unread" }));
    expect(onOpenInbox).toHaveBeenCalled();
  });
});

describe("DocsHeaderBar", () => {
  it("shows the Offline conflict tab only with conflicts, and the revision and sync badges", () => {
    const base = {
      breadcrumb: ["Workspace", "Handbook", "Onboarding"],
      tab: "editor" as const,
      onTabChange: vi.fn(),
      inspectorOpen: false,
      onToggleInspector: vi.fn(),
      revision: 4,
      sync: { label: "Online", live: true },
    };
    const view = render(<DocsHeaderBar {...base} />);
    expect(screen.queryByRole("tab", { name: /Offline conflict/ })).not.toBeInTheDocument();
    expect(screen.getByText("r4")).toBeInTheDocument();
    expect(screen.getByText("Online")).toBeInTheDocument();
    expect(screen.getByText("Workspace")).toBeInTheDocument();
    view.rerender(<DocsHeaderBar {...base} conflictCount={2} />);
    fireEvent.click(screen.getByRole("tab", { name: "Offline conflict 2" }));
    expect(base.onTabChange).toHaveBeenCalledWith("conflicts");
    expect(screen.getByRole("tab", { name: "Editor" })).toHaveAttribute("aria-selected", "true");
    view.rerender(<DocsHeaderBar {...base} conflictCount={0} conflictsLabel="Agent proposal" />);
    expect(screen.getByRole("tab", { name: "Agent proposal" })).toBeInTheDocument();
  });

  it("shows a Private draft pill only when the app marks the doc as a private draft", () => {
    const base = {
      breadcrumb: ["Workspace", "PRIVATE", "DOC-3"],
      tab: "editor" as const,
      onTabChange: vi.fn(),
      inspectorOpen: false,
      onToggleInspector: vi.fn(),
    };
    const view = render(<DocsHeaderBar {...base} />);
    expect(screen.queryByText("Private draft")).not.toBeInTheDocument();
    view.rerender(<DocsHeaderBar {...base} privateDraft />);
    expect(screen.getByText("Private draft")).toBeInTheDocument();
    expect(screen.getByTitle("Only you can see this doc until you publish it")).toBeInTheDocument();
  });

  it("has no New doc button: creating a doc is the rail's New menu", () => {
    render(
      <DocsHeaderBar
        breadcrumb={["Workspace"]}
        tab="editor"
        onTabChange={vi.fn()}
        inspectorOpen={false}
        onToggleInspector={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /^New doc/ })).not.toBeInTheDocument();
  });

  it("shows the edit count and Publish only when the host has them", () => {
    const base = {
      breadcrumb: ["RMK", "Docs", "Specs", "DOC-11"],
      tab: "editor" as const,
      onTabChange: vi.fn(),
      inspectorOpen: true,
      onToggleInspector: vi.fn(),
    };
    const view = render(<DocsHeaderBar {...base} />);
    expect(screen.queryByText(/edit/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
    expect(screen.getByText("DOC-11")).toHaveAttribute("aria-current", "page");
    view.rerender(<DocsHeaderBar {...base} editCount={1} onPublish={vi.fn()} />);
    expect(screen.getByText("1 edit")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish" })).toBeInTheDocument();
    view.rerender(<DocsHeaderBar {...base} editCount={3} />);
    expect(screen.getByText("3 edits")).toBeInTheDocument();
  });

  it("wires Share, Publish and the Inspector toggle", () => {
    const onShare = vi.fn();
    const onPublish = vi.fn();
    const onToggleInspector = vi.fn();
    render(
      <DocsHeaderBar
        breadcrumb={["Workspace", "Doc"]}
        tab="table"
        onTabChange={vi.fn()}
        inspectorOpen
        onToggleInspector={onToggleInspector}
        onShare={onShare}
        onPublish={onPublish}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    fireEvent.click(screen.getByRole("button", { name: "Inspector" }));
    expect(onShare).toHaveBeenCalled();
    expect(onPublish).toHaveBeenCalled();
    expect(onToggleInspector).toHaveBeenCalled();
  });
});

describe("DocPropertiesStrip", () => {
  const strip = (overrides: Partial<Parameters<typeof DocPropertiesStrip>[0]> = {}) => {
    const props = {
      status: "draft",
      onStatusChange: vi.fn(),
      ownerName: "Ana",
      linkedTicket: null,
      scopeLabel: "Workspace",
      tags: ["hr"],
      onTagsChange: vi.fn(),
      ...overrides,
    };
    render(<DocPropertiesStrip {...props} />);
    return props;
  };

  it("edits status through a menu and adds and removes tags as chips", async () => {
    const props = strip();
    const user = userEvent.setup();
    // A web-ui menu, not a native select.
    expect(document.querySelector("select")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Status:/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /review/i }));
    expect(props.onStatusChange).toHaveBeenCalledWith("in_review");
    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.type(screen.getByLabelText("New tag"), "#onboarding, HR, {Enter}");
    // `HR` is the same tag as `hr`, and the `#` is dropped.
    expect(props.onTagsChange).toHaveBeenCalledWith(["hr", "onboarding"]);
    await user.click(screen.getByRole("button", { name: "Remove tag hr" }));
    expect(props.onTagsChange).toHaveBeenLastCalledWith([]);
  });

  it("does not save an empty or repeated tag entry and shows the linked ticket", async () => {
    const props = strip({ linkedTicket: { key: "RMK-7", title: "Spec me" } });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add tag" }));
    await user.type(screen.getByLabelText("New tag"), "HR{Enter}");
    await user.click(screen.getByRole("button", { name: "Add tag" }));
    fireEvent.blur(screen.getByLabelText("New tag"));
    expect(props.onTagsChange).not.toHaveBeenCalled();
    expect(screen.getByText("RMK-7")).toBeInTheDocument();
  });

  it("is read-only for a viewer", () => {
    strip({ readOnly: true });
    expect(screen.getByRole("button", { name: /^Status:/ })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Add tag" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove tag/ })).not.toBeInTheDocument();
  });

  it("shows derived inline tags separately from manual tags and filters on click", () => {
    const onInlineTagClick = vi.fn();
    const props = strip({
      tags: ["hr"],
      inlineTags: ["launch", "HR"],
      onInlineTagClick,
    });
    const derived = screen.getByTestId("derived-inline-tags");
    expect(within(derived).getByText("In text")).toBeInTheDocument();
    const launchBtn = within(derived).getByRole("button", { name: "#launch" });
    expect(launchBtn).toHaveAttribute("title", "#launch (from text)");
    const bothBtn = within(derived).getByRole("button", { name: "#hr" });
    expect(bothBtn).toHaveAttribute("title", "#hr (in properties and text)");
    fireEvent.click(launchBtn);
    expect(onInlineTagClick).toHaveBeenCalledWith("launch");
    expect(props.onTagsChange).not.toHaveBeenCalled();
  });
});

describe("DocInspectorDrawer", () => {
  it("lists the outline, the properties and the linked issues", () => {
    const onOpenIssue = vi.fn();
    render(
      <DocInspectorDrawer
        outline={[
          { level: 1, text: "Intro" },
          { level: 2, text: "Goals" },
        ]}
        revision={4}
        syncLabel="Synced"
        linkedIssues={[{ id: "i1", key: "RMK-7", title: "Spec me" }]}
        onOpenIssue={onOpenIssue}
      />,
    );
    expect(screen.getByText("Intro")).toBeInTheDocument();
    expect(screen.getByText("Goals")).toBeInTheDocument();
    expect(screen.getByText("4")).toBeInTheDocument();
    expect(screen.getByText("Synced")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Status:/ })).not.toBeInTheDocument();
    // No mirror on this host: the section is not drawn.
    expect(screen.queryByText(".md mirror")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open RMK-7: Spec me" }));
    expect(onOpenIssue).toHaveBeenCalledWith("i1");
  });

  it("draws Properties, highlights the current section and copies the mirror path", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(
      <DocInspectorDrawer
        outline={[
          { level: 1, text: "Tiers", index: 0 },
          { level: 1, text: "Lifecycle", index: 1 },
        ]}
        activeHeading={1}
        onSelectHeading={vi.fn()}
        properties={{
          status: { label: "Published", published: true },
          owner: "Cris S.",
          scope: "Dev",
        }}
        revision={12}
        syncLabel="Online"
        presenceLabel="2 editing"
        mirror={{
          label: "Mirrored",
          path: "workspace/DOC-11-tiered-sync.md",
          copyText: "/mirror/workspace/DOC-11-tiered-sync.md",
          active: true,
        }}
        linkedIssues={[{ id: "i1", key: "RMK-7", title: "Spec me", meta: "spec" }]}
      />,
    );
    expect(screen.getByText("Lifecycle").closest("li")).toHaveAttribute("aria-current", "location");
    expect(screen.getByText("Tiers").closest("li")).not.toHaveAttribute("aria-current");
    for (const text of ["Published", "Cris S.", "Dev", "12", "Online", "2 editing"]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.getByText("spec")).toBeInTheDocument();
    expect(screen.getByText("workspace/DOC-11-tiered-sync.md")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("/mirror/workspace/DOC-11-tiered-sync.md");
  });

  it("turns a live heading into a button that reveals it, and keeps a saved one as text", () => {
    const onSelectHeading = vi.fn();
    render(
      <DocInspectorDrawer
        outline={[
          { level: 2, text: "Plan", index: 0 },
          { level: 2, text: "Plan", index: 1 },
          { level: 1, text: "Saved only" },
        ]}
        onSelectHeading={onSelectHeading}
        revision={1}
        syncLabel="Synced"
        linkedIssues={[]}
      />,
    );
    const buttons = screen.getAllByRole("button", { name: "Plan" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]!);
    expect(onSelectHeading).toHaveBeenCalledWith({ level: 2, text: "Plan", index: 1 });
    expect(screen.queryByRole("button", { name: "Saved only" })).toBeNull();
    expect(screen.getByText("Saved only")).toBeInTheDocument();
  });

  it("lists plain text when the host cannot reveal headings", () => {
    render(
      <DocInspectorDrawer
        outline={[{ level: 1, text: "Intro", index: 0 }]}
        revision={1}
        syncLabel="Synced"
        linkedIssues={[]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Intro" })).toBeNull();
  });

  it("says so when there is no outline and no linked issue", () => {
    render(<DocInspectorDrawer outline={[]} revision={0} syncLabel="Offline" linkedIssues={[]} />);
    expect(screen.getByText("No headings yet.")).toBeInTheDocument();
    expect(screen.getByText("No issue uses this doc as its spec.")).toBeInTheDocument();
  });
});

describe("DocSharePopover", () => {
  const popover = (overrides: Partial<Parameters<typeof DocSharePopover>[0]> = {}) => {
    const props = {
      open: true,
      onClose: vi.fn(),
      grants: [{ id: "g1", teamId: "U", teamName: "Api", role: "view" as const }],
      candidates: [{ id: "X", name: "Ops" }],
      onGrant: vi.fn(),
      onRevoke: vi.fn(),
      ...overrides,
    };
    render(<DocSharePopover {...props} />);
    return props;
  };

  it("lists grants, grants a role and revokes", async () => {
    const props = popover();
    expect(screen.getByText("Api · view")).toBeInTheDocument();
    expect(document.querySelector("select")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: /^Access:/ }));
    await userEvent.setup().click(await screen.findByRole("menuitemradio", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Grant" }));
    expect(props.onGrant).toHaveBeenCalledWith({ teamId: "X", role: "edit" });
    fireEvent.click(screen.getByRole("button", { name: "Revoke Api" }));
    expect(props.onRevoke).toHaveBeenCalledWith("g1");
  });

  it("renders nothing closed, and only the reason when sharing is unavailable", () => {
    const view = render(
      <DocSharePopover
        open={false}
        onClose={vi.fn()}
        grants={[]}
        candidates={[]}
        onGrant={vi.fn()}
        onRevoke={vi.fn()}
      />,
    );
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
    popover({ unavailableReason: "Sharing needs a connection." });
    expect(screen.getByText("Sharing needs a connection.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Grant" })).not.toBeInTheDocument();
  });

  it("shows who can see the doc, and says when the sharing list is missing", () => {
    popover({ audience: { line: "Members of CORE (4) · admins can read" } });
    const block = screen.getByRole("region", { name: "Who can see this" });
    expect(block).toHaveTextContent("Members of CORE (4) · admins can read");
    cleanup();
    popover({
      unavailableReason: "Sharing needs a connection.",
      audience: {
        line: "Members of CORE (4) · admins can read",
        note: "The sharing list needs a connection.",
      },
    });
    expect(screen.getByText("The sharing list needs a connection.")).toBeInTheDocument();
    cleanup();
    popover();
    expect(screen.queryByRole("region", { name: "Who can see this" })).not.toBeInTheDocument();
  });

  it("closes on Escape and shows a failure", () => {
    const props = popover({ error: "Could not share." });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not share.");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
  });
});

describe("KnowledgeBankTable", () => {
  it("lists rows, opens one and reports the filters", () => {
    const onOpen = vi.fn();
    const onQueryChange = vi.fn();
    const onStatusFilterChange = vi.fn();
    render(
      <KnowledgeBankTable
        rows={[
          {
            id: "d1",
            key: "DOC-1",
            title: "Onboarding",
            status: "in_review",
            scopeLabel: "Workspace",
            ownerName: "Ana",
            tags: ["hr"],
            updatedAt: Date.UTC(2026, 11, 9),
          },
          {
            id: "d9",
            key: "DOC-9",
            title: "Ops policy",
            status: "published",
            scopeLabel: "WEB",
            ownerName: "Bo",
            tags: [],
            sharedFrom: "Ops",
          },
        ]}
        query=""
        onQueryChange={onQueryChange}
        statusFilter=""
        onStatusFilterChange={onStatusFilterChange}
        onOpen={onOpen}
      />,
    );
    expect(screen.getByText("2026-12-09")).toBeInTheDocument();
    expect(screen.getByText("Ops (shared)")).toBeInTheDocument();
    expect(screen.getByText("in review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Onboarding" }));
    expect(onOpen).toHaveBeenCalledWith("d1");
    fireEvent.change(screen.getByLabelText("Search the knowledge bank"), {
      target: { value: "ops" },
    });
    expect(onQueryChange).toHaveBeenCalledWith("ops");
    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "draft" } });
    expect(onStatusFilterChange).toHaveBeenCalledWith("draft");
  });

  it("says when nothing matches", () => {
    render(
      <KnowledgeBankTable
        rows={[]}
        query="zzz"
        onQueryChange={vi.fn()}
        statusFilter=""
        onStatusFilterChange={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText("No docs match.")).toBeInTheDocument();
  });
});

describe("IssueSpecDocPicker", () => {
  const candidates = [{ id: "d1", key: "DOC-1", title: "Onboarding" }];

  it("picks and clears the spec doc", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <IssueSpecDocPicker value={null} candidates={candidates} onChange={onChange} />,
    );
    await user.click(screen.getByRole("combobox", { name: "Spec doc: No spec" }));
    await user.click(await screen.findByRole("option", { name: "DOC-1 · Onboarding" }));
    expect(onChange).toHaveBeenCalledWith("d1");

    rerender(<IssueSpecDocPicker value="d1" candidates={candidates} onChange={onChange} />);
    await user.click(screen.getByRole("combobox", { name: "Spec doc: DOC-1 · Onboarding" }));
    await user.click(await screen.findByRole("option", { name: "No spec" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("keeps a spec doc the member cannot read from here visible", async () => {
    const user = userEvent.setup();
    render(<IssueSpecDocPicker value="d-hidden" candidates={candidates} onChange={vi.fn()} />);
    const trigger = screen.getByRole("combobox", { name: "Spec doc: A doc you cannot read here" });
    await user.click(trigger);
    expect(await screen.findByRole("option", { name: "A doc you cannot read here" })).toBeVisible();
  });
});

describe("OfflineConflictView", () => {
  const hunks: OfflineConflictHunkView[] = [
    { kind: "stable", key: "s0", blockCount: 2 },
    {
      kind: "conflict",
      id: 0,
      reason: "modify-modify",
      base: "Ship in May.",
      mine: "Ship in June.",
      theirs: "Ship in April.",
    },
    {
      kind: "conflict",
      id: 1,
      reason: "delete-modify",
      base: "Budget: 10",
      mine: "",
      theirs: "Budget: 12",
    },
  ];

  function renderView(overrides: Partial<OfflineConflictViewProps> = {}) {
    const onResolve = vi.fn();
    const onPublish = vi.fn();
    const props: OfflineConflictViewProps = {
      hunks,
      resolutions: {},
      onResolve,
      onClearResolution: vi.fn(),
      onPublish,
      ...overrides,
    };
    render(<OfflineConflictView {...props} />);
    return { onResolve, onPublish };
  }

  it("words the screen for an agent's proposal and lets a conflict-free one be published at once", () => {
    const { onPublish } = renderView({
      hunks: [{ kind: "stable", key: "s0", blockCount: 3 }],
      intro: "An agent proposed this change.",
      mineTitle: "Proposed change",
      discardLabel: "Reject proposal",
      onDiscardDraft: vi.fn(),
    });
    expect(screen.getByText("An agent proposed this change.")).toBeTruthy();
    expect(screen.getByText("No conflicts: publishing applies the merged doc")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject proposal" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Accept Merge/ }));
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it("titles the member's column after the proposal", () => {
    renderView({ mineTitle: "Proposed change" });
    expect(screen.getAllByText("Proposed change").length).toBeGreaterThan(0);
    expect(screen.queryByText("Your offline draft")).toBeNull();
  });

  it("shows the three versions of every conflict and the merged context", () => {
    renderView();
    const first = screen.getByRole("region", { name: "Conflict 1" });
    expect(within(first).getByText("Base")).toBeTruthy();
    expect(within(first).getByText("Your offline draft")).toBeTruthy();
    expect(within(first).getByText("Team head")).toBeTruthy();
    expect(within(first).getByText("Ship in June.")).toBeTruthy();
    expect(within(first).getByText("Ship in April.")).toBeTruthy();
    expect(screen.getByText(/2 blocks merged without a conflict/)).toBeTruthy();
    // A side that deleted the block is shown as deleted, not as an empty box.
    expect(
      within(screen.getByRole("region", { name: "Conflict 2" })).getByText("(deleted)"),
    ).toBeTruthy();
  });

  it("resolves with Keep Mine, Keep Theirs and an inline edit", () => {
    const { onResolve } = renderView();
    const first = screen.getByRole("region", { name: "Conflict 1" });
    fireEvent.click(within(first).getByRole("button", { name: "Keep Mine" }));
    expect(onResolve).toHaveBeenLastCalledWith(0, { source: "mine", text: "Ship in June." });
    fireEvent.click(within(first).getByRole("button", { name: "Keep Theirs" }));
    expect(onResolve).toHaveBeenLastCalledWith(0, { source: "theirs", text: "Ship in April." });
    fireEvent.click(within(first).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(first).getByRole("textbox", { name: "Edit conflict 1" }), {
      target: { value: "Ship in May or June." },
    });
    fireEvent.click(within(first).getByRole("button", { name: "Use this text" }));
    expect(onResolve).toHaveBeenLastCalledWith(0, {
      source: "edited",
      text: "Ship in May or June.",
    });
  });

  it("enables Accept Merge & Publish only when every conflict is resolved", () => {
    const { onPublish } = renderView({
      resolutions: { 0: { source: "mine", text: "Ship in June." } },
    });
    const accept = screen.getByRole("button", { name: "Accept Merge & Publish" });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("1 of 2 conflicts resolved")).toBeTruthy();
    fireEvent.click(accept);
    expect(onPublish).not.toHaveBeenCalled();
    cleanup();

    const resolved = renderView({
      resolutions: {
        0: { source: "mine", text: "Ship in June." },
        1: { source: "theirs", text: "Budget: 12" },
      },
    });
    const enabled = screen.getByRole("button", { name: "Accept Merge & Publish" });
    expect((enabled as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(enabled);
    expect(resolved.onPublish).toHaveBeenCalledTimes(1);
  });

  it("offers no resolver on the web, and stages a proposal without publishing it", () => {
    renderView();
    expect(screen.queryByRole("button", { name: /Resolve with/ })).toBeNull();
    cleanup();

    const onRun = vi.fn();
    const { onResolve, onPublish } = renderView({
      resolver: {
        label: "Resolve with Claude",
        onRun,
        proposals: {
          0: {
            status: "ready",
            summary: ["Mine moved the date to June.", "Theirs moved it to April."],
            text: "Ship in May or June.",
          },
        },
      },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Resolve with Claude" })[0]!);
    expect(onRun).toHaveBeenCalledWith(0);
    expect(screen.getByText("Mine moved the date to June.")).toBeTruthy();
    expect(screen.getByText("Theirs moved it to April.")).toBeTruthy();
    expect(screen.getByText(/not applied yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use this proposal" }));
    expect(onResolve).toHaveBeenCalledWith(0, { source: "ade", text: "Ship in May or June." });
    expect(onPublish).not.toHaveBeenCalled();
  });

  it("shows a resolver failure and a publish failure", () => {
    renderView({
      resolver: {
        label: "Resolve with Claude",
        onRun: vi.fn(),
        proposals: { 1: { status: "error", message: "The AI CLI took longer than 30 seconds." } },
      },
      publishError: "A teammate saved again.",
      errors: { 0: "Unsupported Markdown construct" },
    });
    expect(screen.getByText("The AI CLI took longer than 30 seconds.")).toBeTruthy();
    expect(screen.getByText("A teammate saved again.")).toBeTruthy();
    expect(screen.getByText("Unsupported Markdown construct")).toBeTruthy();
  });
});

describe("OrphanedDraftsNotice", () => {
  it("lists the drafts and offers export and discard per doc", () => {
    const onExport = vi.fn();
    const onDiscard = vi.fn();
    render(
      <OrphanedDraftsNotice
        items={[{ docId: "d1", label: "Offline edits of doc d1" }]}
        onExport={onExport}
        onDiscard={onDiscard}
      />,
    );
    expect(screen.getByText("Offline edits of doc d1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Export Markdown" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onExport).toHaveBeenCalledWith("d1");
    expect(onDiscard).toHaveBeenCalledWith("d1");
  });

  it("renders nothing without drafts", () => {
    const { container } = render(
      <OrphanedDraftsNotice items={[]} onExport={vi.fn()} onDiscard={vi.fn()} />,
    );
    expect(container.textContent).toBe("");
  });
});
