import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null, isFetching: false }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

const screenProps = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "list" as const,
  peek: undefined,
  onSearchChange: () => {},
  onOpenIssue: () => {},
  onLeave: () => {},
};

beforeEach(() => vi.clearAllMocks());

describe("issue row", () => {
  it("says it is not synced yet until keyed", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", null, { title: "Offline issue" })]);
    const { emit } = renderInSync(<TeamIssues {...screenProps} />, store);

    const draft = await screen.findByText("Not synced yet");
    expect(draft).toHaveAttribute("title", expect.stringContaining("Waiting to sync"));
    expect(screen.getByRole("button", { name: "Offline issue" })).toBeEnabled();
    expect(screen.queryByText(/NIW-/)).not.toBeInTheDocument();

    // The server accepts the create: its row (rev 1) carries the number.
    await store.applyBatch({
      upserts: [issueRow("i1", 5, { title: "Offline issue" })],
      deletes: [],
    });
    emit();
    await waitFor(() => expect(screen.getByText("NIW-5")).toBeInTheDocument());
    expect(screen.queryByText("Not synced yet")).not.toBeInTheDocument();
  });

  it("opens an unsynced issue by its id and a keyed one by its key", async () => {
    const onSearchChange = vi.fn();
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issueRow("i1", null, { title: "Unsynced" }),
      issueRow("i2", 2, { title: "Keyed", sortKey: "b" }),
    ]);
    renderInSync(<TeamIssues {...screenProps} onSearchChange={onSearchChange} />, store);
    (await screen.findByRole("button", { name: "Unsynced" })).click();
    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: "i1" });
    screen.getByRole("button", { name: "Keyed" }).click();
    expect(onSearchChange).toHaveBeenLastCalledWith({ peek: "NIW-2" });
  });

  it("shows skeletons, never an empty state, until the scope has a cursor", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE] });
    // The workspace scope is ready; only the team's first bootstrap is missing.
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "ws", seq: 1 } });
    renderInSync(<TeamIssues {...screenProps} />, store);
    expect(await screen.findByLabelText("Loading issues")).toBeInTheDocument();
    expect(screen.queryByText("Not synced yet")).not.toBeInTheDocument();
  });

  it("hides archived issues", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issueRow("i1", 1, { title: "Gone", archivedAt: 5 }),
      issueRow("i2", 2, { title: "Here", sortKey: "b" }),
    ]);
    renderInSync(<TeamIssues {...screenProps} />, store);
    await screen.findByText("Here");
    expect(screen.queryByText("Gone")).not.toBeInTheDocument();
  });
});
