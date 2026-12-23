import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { CommandRegistryProvider, useCommandRegistry } from "@rumik/web-ui";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
} from "../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
const mutate = vi.hoisted(() => vi.fn(async () => ({ key: "DOC-12" })));
const search = vi.hoisted(() => ({ layout: "list" }));
const route = vi.hoisted(() => ({ pathname: "" }));
vi.mock("convex/react", () => ({ useMutation: () => mutate }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: route.pathname }),
  useParams: () => ({ slug: "niway" }),
  useSearch: () => search,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null, isFetching: false }),
}));

import { WorkspaceCommandMenu } from "./workspace-commands";

const ISSUES_PATH = "/w/niway/team/CORE/issues";
const DOCS_PATH = "/w/niway/docs";
const USER_SCOPE = "user:0190a000-0000-7000-8000-000000000009";

beforeEach(() => {
  vi.clearAllMocks();
  search.layout = "list";
  route.pathname = ISSUES_PATH;
});

async function warmStore() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(
    store,
    [
      issueRow("i1", 1, { title: "Sync engine retries", updatedAt: 20 }),
      issueRow("i2", 2, { title: "Board column ordering", updatedAt: 10 }),
    ],
    USER_SCOPE,
  );
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE" }),
      row("docs", "d1", "ws", {
        number: 11,
        title: "Tiered sync",
        status: "published",
        ownerMemberId: "M",
        tags: [],
      }),
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
  return store;
}

/** The captions of the result groups and Actions, in the order drawn. */
const groupNames = () =>
  screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));

async function openMenu(store?: MemoryLocalStore) {
  renderInSync(
    <WorkspaceCommandMenu
      slug="niway"
      workspaceId="w1"
      onCreateIssue={vi.fn()}
      onNewMenu={vi.fn()}
    />,
    store ?? (await warmStore()),
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("combobox", { name: "Search or jump to…" });
  return user;
}

describe("the workspace command menu", () => {
  it("creates an issue on C and opens the New menu on N, and neither from a field", async () => {
    const onCreateIssue = vi.fn();
    const onNewMenu = vi.fn();
    renderInSync(
      <>
        <input aria-label="Field" />
        <WorkspaceCommandMenu
          slug="niway"
          workspaceId="w1"
          onCreateIssue={onCreateIssue}
          onNewMenu={onNewMenu}
        />
      </>,
      await warmStore(),
    );
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Field"));
    await user.keyboard("cn");
    expect(onCreateIssue).not.toHaveBeenCalled();
    expect(onNewMenu).not.toHaveBeenCalled();
    await user.click(document.body);
    await user.keyboard("c");
    expect(onCreateIssue).toHaveBeenCalledTimes(1);
    expect(onNewMenu).not.toHaveBeenCalled();
    await user.keyboard("n");
    expect(onCreateIssue).toHaveBeenCalledTimes(1);
    expect(onNewMenu).toHaveBeenCalledTimes(1);
  });

  it("opens an issue result's peek on Enter", async () => {
    const user = await openMenu();
    await user.keyboard("sync");
    const issue = await screen.findByRole("option", { name: /Sync engine retries/ });
    expect(issue).toHaveTextContent("NIW-1");
    await user.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "niway", teamKey: "CORE" },
      search: { layout: "list", peek: "NIW-1" },
    });
    await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
  });

  it("keeps the calendar layout when it opens an issue from the calendar", async () => {
    search.layout = "calendar";
    const user = await openMenu();
    await user.keyboard("sync");
    await screen.findByRole("option", { name: /Sync engine retries/ });
    await user.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "niway", teamKey: "CORE" },
      search: { layout: "calendar", peek: "NIW-1" },
    });
  });

  it("opens a doc result in the docs screen on Enter after an arrow", async () => {
    const user = await openMenu();
    await user.keyboard("sync");
    await screen.findByRole("option", { name: /Tiered sync/ });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "niway" },
      search: { doc: "d1", tab: "editor" },
    });
  });

  it("lists the recent issues, newest first, before anything is typed outside Docs", async () => {
    await openMenu();
    const recent = await screen.findByRole("group", { name: "Recent issues" });
    expect(
      within(recent)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["NIW-1Sync engine retries", "NIW-2Board column ordering"]);
    expect(groupNames()).toEqual(["Recent issues", "Actions"]);
    expect(screen.getByRole("region", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("lists the recent docs, with where they live, before anything is typed in Docs", async () => {
    route.pathname = DOCS_PATH;
    const user = await openMenu();
    const recent = await screen.findByRole("group", { name: "Recent docs" });
    const option = within(recent).getByRole("option", { name: /Tiered sync/ });
    expect(option).toHaveTextContent("Workspace");
    expect(option).not.toHaveTextContent("DOC-11");
    expect(groupNames()).toEqual(["Recent docs", "Actions"]);
    await user.keyboard("{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "niway" },
      search: { doc: "d1", tab: "editor" },
    });
  });

  it("runs no action on a fast Enter while the recent docs are being read", async () => {
    route.pathname = DOCS_PATH;
    const store = await warmStore();
    const listRows = store.listRows.bind(store);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(store, "listRows").mockImplementation(async (table, options) => {
      if (table === "docs") await held;
      return listRows(table, options);
    });
    const user = await openMenu(store);
    expect(screen.getByRole("option", { name: /Create new doc/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await user.keyboard("{Enter}");
    expect(screen.getByRole("combobox", { name: "Search or jump to…" })).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();

    act(() => answer());
    const recent = await screen.findByRole("group", { name: "Recent docs" });
    expect(within(recent).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("puts the docs first for a typed search in Docs and the issues first elsewhere", async () => {
    const user = await openMenu();
    await user.keyboard("sync");
    await screen.findByRole("option", { name: /Tiered sync/ });
    expect(groupNames()).toEqual(["Issues", "Docs", "Actions"]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
    route.pathname = DOCS_PATH;
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("sync");
    await screen.findByRole("option", { name: /Tiered sync/ });
    await screen.findByRole("option", { name: /Sync engine retries/ });
    expect(groupNames()).toEqual(["Docs", "Issues", "Actions"]);
  });

  it("shows a doc's key only when the search matched it by key", async () => {
    const user = await openMenu();
    await user.keyboard("doc-11");
    const option = await screen.findByRole("option", { name: /Tiered sync/ });
    expect(option).toHaveTextContent("DOC-11");
  });

  it("creates a private doc with the typed title on Ctrl+Enter and opens it", async () => {
    const user = await openMenu();
    await user.keyboard("Fresh idea");
    await screen.findByRole("option", { name: /Create “Fresh idea” as a new private doc/ });
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(mutate).toHaveBeenCalledTimes(1);
    const [input] = mutate.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(input).toMatchObject({ workspaceId: "w1", scopeKey: USER_SCOPE, title: "Fresh idea" });
    expect(input).not.toHaveProperty("untitled");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "niway" },
      search: { doc: input.docId, tab: "editor" },
    });
  });

  it("opens the docs from Create new doc when no explorer is mounted", async () => {
    const user = await openMenu();
    await user.click(screen.getByRole("option", { name: /Create new doc/ }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "niway" },
      search: { doc: undefined, tab: "editor" },
    });
    expect(screen.queryByRole("option", { name: /Search documents/ })).not.toBeInTheDocument();
  });

  it("opens when a screen requests the command menu", async () => {
    function Asker() {
      const registry = useCommandRegistry();
      return (
        <button type="button" onClick={() => registry?.request("open-command-menu")}>
          Ask
        </button>
      );
    }
    renderInSync(
      <CommandRegistryProvider>
        <Asker />
        <WorkspaceCommandMenu
          slug="niway"
          workspaceId="w1"
          onCreateIssue={vi.fn()}
          onNewMenu={vi.fn()}
        />
      </CommandRegistryProvider>,
      await warmStore(),
    );
    await userEvent.setup().click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByRole("combobox", { name: "Search or jump to…" })).toBeInTheDocument();
  });

  it("never runs an earlier query's doc while the new search is pending", async () => {
    const store = await warmStore();
    const searchDocs = store.searchDocs.bind(store);
    let answer = () => {};
    vi.spyOn(store, "searchDocs").mockImplementation(async (text) => {
      if (text === "syncx") await new Promise<void>((resolve) => (answer = resolve));
      return searchDocs(text);
    });
    const user = await openMenu(store);
    await user.keyboard("sync");
    await screen.findByRole("option", { name: /Tiered sync/ });

    await user.keyboard("x");
    expect(screen.queryByRole("option", { name: /Tiered sync/ })).toBeNull();
    expect(screen.queryByText(/No doc, issue or action is called/)).toBeNull();
    await user.keyboard("{Enter}");
    expect(navigate).not.toHaveBeenCalled();

    act(() => answer());
    await screen.findByText("No doc, issue or action is called “syncx”.");
  });
});
