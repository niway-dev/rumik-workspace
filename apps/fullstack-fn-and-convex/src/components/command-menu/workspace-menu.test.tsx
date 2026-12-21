import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
} from "../issues/__tests__/replicaFixtures";

const navigate = vi.fn();
const search = vi.hoisted(() => ({ layout: "list" }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/w/niway/team/CORE/issues" }),
  useParams: () => ({ slug: "niway" }),
  useSearch: () => search,
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null, isFetching: false }),
}));

import { WorkspaceCommandMenu } from "./workspace-commands";

beforeEach(() => {
  vi.clearAllMocks();
  search.layout = "list";
});

async function warmStore() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Sync engine retries", updatedAt: 20 }),
    issueRow("i2", 2, { title: "Board column ordering", updatedAt: 10 }),
  ]);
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

async function openMenu() {
  renderInSync(
    <WorkspaceCommandMenu
      slug="niway"
      workspaceId="w1"
      onCreateIssue={vi.fn()}
      onNewMenu={vi.fn()}
    />,
    await warmStore(),
  );
  const user = userEvent.setup();
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("combobox", { name: "Command" });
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

  it("lists the actions and shortcuts for an empty search and runs the second action", async () => {
    const user = await openMenu();
    expect(screen.getByRole("region", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Issues" })).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(navigate).toHaveBeenCalledWith({
      to: "/w/$slug/docs",
      params: { slug: "niway" },
      search: { doc: undefined, tab: "editor" },
    });
  });
});
