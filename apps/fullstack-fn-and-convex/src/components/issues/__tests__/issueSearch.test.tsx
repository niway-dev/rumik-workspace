import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "workspaces:getWorkspace"
        ? { me: { memberId: "m1" }, branchNameTemplate: null }
        : undefined,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

const OTHER_ID = "0190a000-0000-7000-8000-000000000002";
const OTHER_SCOPE = `team:${OTHER_ID}`;

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  peek: undefined,
  onSearchChange: vi.fn(),
  onOpenIssue: vi.fn(),
  onLeave: vi.fn(),
};

beforeEach(() => vi.clearAllMocks());

async function warmTwoTeams() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Sign in with a passkey", updatedAt: 10 }),
    issueRow("i2", 2, { title: "Board column ordering", updatedAt: 20 }),
    issueRow("i4", 4, { title: "Archived sign in", updatedAt: 30, archivedAt: 5 }),
  ]);
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE, OTHER_SCOPE] });
  await store.applyBatch({
    upserts: [
      row("teams", TEAM_ID, "ws", { name: "Core", key: "CORE" }),
      row("teams", OTHER_ID, "ws", { name: "Web", key: "WEB" }),
      row("statuses", "s9", OTHER_SCOPE, {
        teamId: OTHER_ID,
        name: "Todo",
        category: "unstarted",
        position: 0,
      }),
      row("issues", "i3", OTHER_SCOPE, {
        number: 3,
        teamId: OTHER_ID,
        title: "Sign out everywhere",
        statusId: "s9",
        priority: 0,
        labelIds: [],
        sortKey: "a",
        createdAt: 1,
        updatedAt: 40,
      }),
    ],
    deletes: [],
    cursor: { scopeKey: OTHER_SCOPE, seq: 1 },
  });
  return store;
}

describe("issue search", () => {
  it("filters live issues of every warm team as you type", async () => {
    const store = await warmTwoTeams();
    renderInSync(<TeamIssues {...props} />, store);
    const user = userEvent.setup();
    const box = await screen.findByRole("textbox", { name: "Search issues" });
    expect(box).toHaveAttribute("placeholder", "Search issues");

    await user.type(box, "sign");
    const results = await screen.findByRole("list", { name: "Search results" });
    const items = within(results).getAllByRole("button");
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining("Sign out everywhere"),
      expect.stringContaining("Sign in with a passkey"),
    ]);
    expect(items[0]).toHaveTextContent("NIW-3");
    expect(items[0]).toHaveTextContent("WEB");
    expect(screen.queryByText("Archived sign in")).toBeNull();
  });

  it("matches by issue key", async () => {
    renderInSync(<TeamIssues {...props} />, await warmTwoTeams());
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Search issues" }), "niw-2");
    const results = await screen.findByRole("list", { name: "Search results" });
    expect(within(results).getAllByRole("button")).toHaveLength(1);
    expect(within(results).getByText("Board column ordering")).toBeInTheDocument();
  });

  it("focuses the box on / unless a field already has focus", async () => {
    renderInSync(<TeamIssues {...props} />, await warmTwoTeams());
    const user = userEvent.setup();
    const box = await screen.findByRole("textbox", { name: "Search issues" });
    expect(box).not.toHaveFocus();
    await user.keyboard("/");
    expect(box).toHaveFocus();
    // The slash typed into a focused field stays a character.
    await user.keyboard("/");
    expect(box).toHaveValue("/");
  });

  it("clears and blurs on Escape", async () => {
    renderInSync(<TeamIssues {...props} peek="NIW-1" />, await warmTwoTeams());
    const user = userEvent.setup();
    const box = await screen.findByRole("textbox", { name: "Search issues" });
    await user.type(box, "sign");
    await user.keyboard("{Escape}");
    expect(box).toHaveValue("");
    expect(box).not.toHaveFocus();
    expect(screen.queryByRole("list", { name: "Search results" })).toBeNull();
    // The Escape belonged to the box, not to the peek.
    expect(props.onSearchChange).not.toHaveBeenCalled();
  });

  it("opens a result of this team in the peek", async () => {
    renderInSync(<TeamIssues {...props} />, await warmTwoTeams());
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Search issues" }), "passkey");
    await user.click(await screen.findByRole("button", { name: /Sign in with a passkey/ }));
    expect(props.onSearchChange).toHaveBeenCalledWith({ peek: "NIW-1" });
    expect(props.onOpenIssue).not.toHaveBeenCalled();
    expect(screen.queryByRole("list", { name: "Search results" })).toBeNull();
  });

  it("navigates to the other team for one of its issues", async () => {
    renderInSync(<TeamIssues {...props} />, await warmTwoTeams());
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Search issues" }), "everywhere");
    await user.click(await screen.findByRole("button", { name: /Sign out everywhere/ }));
    expect(props.onOpenIssue).toHaveBeenCalledWith("WEB", "NIW-3");
    expect(props.onSearchChange).not.toHaveBeenCalled();
  });

  it("says when nothing matches", async () => {
    renderInSync(<TeamIssues {...props} />, await warmTwoTeams());
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Search issues" }), "zzz");
    expect(await screen.findByText("No issues match.")).toBeInTheDocument();
  });
});
