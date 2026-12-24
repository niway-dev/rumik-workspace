import { screen } from "@testing-library/react";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

const names: string[] = [];
vi.mock("@tanstack/react-query", () => ({
  // `convexQuery(ref, args)` builds `queryKey: ["convexQuery", ref, args]`.
  useQuery: (options: { queryKey: unknown[]; enabled?: boolean }) => {
    names.push(getFunctionName(options.queryKey[1] as never));
    return { data: undefined, error: null, isFetching: false };
  },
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
  layout: "board" as const,
  peek: undefined,
  onSearchChange: () => {},
  onOpenIssue: () => {},
  onLeave: () => {},
};

beforeEach(() => {
  names.length = 0;
});

describe("board", () => {
  it("has no axe violations", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "From the replica" })]);
    renderInSync(<TeamIssues {...screenProps} />, store);
    await screen.findByText("From the replica");
    await expectNoAxeViolations(document.body);
  });

  it("reads the replica when warm", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "From the replica" })]);
    renderInSync(<TeamIssues {...screenProps} />, store);
    expect(await screen.findByText("From the replica")).toBeInTheDocument();
    expect(names).not.toContain("issues:listTeamIssues");
    expect(names).not.toContain("issues:getIssueByKey");
  });

  it("falls back to the live query for an admin of a team they are not in", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(<TeamIssues {...screenProps} isAdmin />, store);
    await screen.findByRole("heading", { name: /Core/ });
    expect(names).toContain("issues:listTeamIssues");
    // Edits stay off: the server refuses an admin's write in a team they have not joined.
    expect(screen.getByRole("button", { name: /New issue/ })).toBeDisabled();
  });

  it("tells a member who lost the team, and runs no live query", async () => {
    const onLeave = vi.fn();
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 2, scopes: ["ws"] });
    renderInSync(<TeamIssues {...screenProps} onLeave={onLeave} />, store);
    expect(await screen.findByText("You no longer have access to this team.")).toBeInTheDocument();
    expect(names).not.toContain("issues:listTeamIssues");
    screen.getByRole("button", { name: /workspace home/i }).click();
    expect(onLeave).toHaveBeenCalled();
  });

  it("renders nothing until the first sync tells which scopes are warm", async () => {
    const store = new MemoryLocalStore();
    renderInSync(<TeamIssues {...screenProps} isAdmin />, store);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(names).not.toContain("issues:listTeamIssues");
    expect(screen.queryByText("You no longer have access to this team.")).not.toBeInTheDocument();
  });
});
