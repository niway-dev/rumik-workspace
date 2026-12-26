import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

/** Renders of `IssueRow` or `IssueCard` per issue: each issue here has its own `createdAt`. */
const renders = vi.hoisted(() => new Map<number, number>());

vi.mock("../../../../../../packages/web-ui/src/components/ui/motion", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnterOnMount: (createdAt?: number) => {
    if (createdAt !== undefined) renders.set(createdAt, (renders.get(createdAt) ?? 0) + 1);
    return false;
  },
}));

const workspaceQuery = vi.hoisted(() => ({ me: { memberId: "m1" } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: options.queryKey[1] === "workspaces:getWorkspace" ? workspaceQuery : undefined,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

const issue = (number: number, title: string) =>
  issueRow(`i${number}`, number, { title, createdAt: number });
const lease = (issueId: string, agentName: string) =>
  row("issueLeases", `lease-${issueId}`, TEAM_SCOPE, {
    issueId,
    holder: { agentName, onBehalfOfMemberId: "m1", expiresAt: Date.now() + 10 * 60_000 },
  });

describe.each(["list", "board"] as const)("re-renders on the %s", (layout) => {
  it("renders again only the issue that changed, and only the row of a changed lease", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issue(1, "Leased and untouched"),
      issue(2, "Edited"),
      issue(3, "Plain"),
      issue(4, "Also leased"),
    ]);
    await store.applyBatch({
      upserts: [lease("i1", "Claude Code"), lease("i4", "Codex")],
      deletes: [],
      cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
    });
    const { emit } = renderInSync(
      <TeamIssues
        workspaceId="w1"
        team={team}
        isAdmin={false}
        layout={layout}
        peek={undefined}
        onSearchChange={() => {}}
        onLeave={() => {}}
      />,
      store,
    );
    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("Codex")).toBeInTheDocument();
    await act(async () => {});

    const change = async (upsert: ReturnType<typeof issue>) => {
      renders.clear();
      await act(async () => {
        await store.applyBatch({ upserts: [upsert], deletes: [] });
        emit();
      });
    };

    await change(issue(2, "Edited again"));
    expect(await screen.findByText("Edited again")).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);

    await change(lease("i4", "Antigravity"));
    expect(await screen.findByText("Antigravity")).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([4]);
  });

  it("renders again only the issue whose selection changed", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issue(1, "First"), issue(2, "Second"), issue(3, "Third")]);
    renderInSync(
      <TeamIssues
        workspaceId="w1"
        team={team}
        isAdmin={false}
        layout={layout}
        peek={undefined}
        onSearchChange={() => {}}
        onLeave={() => {}}
      />,
      store,
    );
    const second = await screen.findByText("Second");
    await act(async () => {});

    const toggle = async () => {
      renders.clear();
      await act(async () => {
        if (layout === "list") {
          fireEvent.click(screen.getByRole("checkbox", { name: "Select NIW-2" }));
        } else {
          fireEvent.click(second, { ctrlKey: true });
        }
      });
    };

    await toggle();
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);

    await toggle();
    expect(screen.queryByRole("toolbar", { name: "Selected issues" })).not.toBeInTheDocument();
    expect([...renders.keys()]).toEqual([2]);
  });
});
