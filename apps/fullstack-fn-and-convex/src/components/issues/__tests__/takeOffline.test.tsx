import { screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { IssueWrites } from "@rumik/sync-react";
import { TEAM_ID, issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

const { online, captured, mutation } = vi.hoisted(() => ({
  online: { reachable: false },
  captured: { writes: null as IssueWrites | null },
  mutation: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    return {
      data: name === "workspaces:getWorkspace" ? { me: { memberId: "m1" } } : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation };
  return { useConvex: () => client, useMutation: () => mutation };
});
vi.mock("@rumik/sync-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rumik/sync-react")>();
  return {
    ...actual,
    createIssueWrites: (input: Parameters<typeof actual.createIssueWrites>[0]) => {
      const writes = actual.createIssueWrites(input);
      captured.writes = writes;
      return writes;
    },
  };
});

import { TeamIssues } from "../team-issues";

describe("Take offline in the web app", () => {
  it("returns offline without calling the server when the app cannot reach it", async () => {
    online.reachable = false;
    captured.writes = null;
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { sortKey: "a0" })]);
    renderInSync(
      <TeamIssues
        workspaceId="w1"
        team={team}
        isAdmin={false}
        layout="list"
        peek={undefined}
        onSearchChange={() => {}}
        onOpenIssue={() => {}}
        onLeave={() => {}}
      />,
      store,
    );
    await screen.findByRole("button", { name: "Issue i1" });
    expect(captured.writes).not.toBeNull();
    expect(await captured.writes!.takeIssue({ id: "i1", teamId: TEAM_ID }, null)).toEqual({
      kind: "offline",
    });
    expect(mutation).not.toHaveBeenCalled();
  });
});
