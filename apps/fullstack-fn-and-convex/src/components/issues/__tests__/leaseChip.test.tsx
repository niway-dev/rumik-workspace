import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

const mutate = vi.fn(async () => ({ released: true }));
// The signed-in member's id arrives through the workspace query; `undefined` is "still loading".
let meMemberId: string | undefined;
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      meMemberId !== undefined && options.queryKey[1] === "workspaces:getWorkspace"
        ? { me: { memberId: meMemberId } }
        : undefined,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => mutate };
});
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The peek's description editor needs a browser editor that jsdom cannot host.
vi.mock("../description-editor", () => ({ DescriptionEditor: () => null }));

import { TeamIssues } from "../team-issues";

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  peek: undefined,
  onSearchChange: () => {},
  onLeave: () => {},
};

const leaseRow = (issueId: string, holder: Record<string, unknown> | null) =>
  row("issueLeases", `lease-${issueId}`, TEAM_SCOPE, { issueId, holder });
const holder = (overrides: Record<string, unknown> = {}) => ({
  agentId: "a1",
  agentName: "Claude Code",
  onBehalfOfMemberId: "m-other",
  claimedAt: Date.now() - 1000,
  expiresAt: Date.now() + 10 * 60_000,
  ...overrides,
});

async function seed(leases: ReturnType<typeof leaseRow>[]) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Held by an agent" }),
    issueRow("i2", 2, { title: "Free" }),
  ]);
  await store.applyBatch({
    upserts: leases,
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
  return store;
}

beforeEach(() => {
  mutate.mockClear();
  meMemberId = undefined;
});

describe("the lease chip from the replica", () => {
  it.each(["board", "list"] as const)(
    "shows the holder on the %s, only on the leased issue",
    async (layout) => {
      const store = await seed([
        leaseRow("i1", holder({ runUrl: "https://ci.example.com/run/9" })),
      ]);
      renderInSync(<TeamIssues {...props} layout={layout} />, store);
      expect(await screen.findByText("Claude Code")).toBeInTheDocument();
      expect(screen.getAllByText("Claude Code")).toHaveLength(1);
      expect(screen.getByText(/\d+m left/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "run" })).toHaveAttribute(
        "href",
        "https://ci.example.com/run/9",
      );
    },
  );

  it("never turns an unsafe run URL into a link", async () => {
    const store = await seed([leaseRow("i1", holder({ runUrl: "javascript:alert(1)" }))]);
    renderInSync(<TeamIssues {...props} />, store);
    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "run" })).not.toBeInTheDocument();
  });

  it("shows no chip for a cleared holder or an expired one", async () => {
    const store = await seed([
      leaseRow("i1", null),
      leaseRow("i2", holder({ expiresAt: Date.now() - 1 })),
    ]);
    renderInSync(<TeamIssues {...props} />, store);
    await screen.findByText("Held by an agent");
    expect(screen.queryByText("Claude Code")).not.toBeInTheDocument();
  });
});

describe("the lease in the peek", () => {
  it("shows the chip with the run URL and lets an admin force-release", async () => {
    const store = await seed([leaseRow("i1", holder({ runUrl: "https://ci.example.com/run/9" }))]);
    renderInSync(<TeamIssues {...props} isAdmin peek="NIW-1" />, store);
    const release = await screen.findByRole("button", { name: "Release lease" });
    expect(screen.getByText("https://ci.example.com/run/9")).toBeInTheDocument();
    await userEvent.click(release);
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        issueId: "i1",
        operationId: expect.any(String),
      }),
    );
  });

  it("offers no Release to a plain member who is not the delegator", async () => {
    const store = await seed([leaseRow("i1", holder())]);
    renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    expect((await screen.findAllByText("Claude Code")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Release lease" })).not.toBeInTheDocument();
  });

  it("offers Release to the delegating member, and never while the member id is unknown", async () => {
    meMemberId = "m-me";
    const store = await seed([leaseRow("i1", holder({ onBehalfOfMemberId: "m-me" }))]);
    const first = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    expect(await screen.findByRole("button", { name: "Release lease" })).toBeInTheDocument();
    first.unmount();

    // A row with no delegator and a member id that has not loaded are both "": they never match.
    meMemberId = undefined;
    const bare = await seed([leaseRow("i1", holder({ onBehalfOfMemberId: undefined }))]);
    renderInSync(<TeamIssues {...props} peek="NIW-1" />, bare);
    expect((await screen.findAllByText("Claude Code")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Release lease" })).not.toBeInTheDocument();
  });

  it("offers Release to the team lead", async () => {
    const store = await seed([leaseRow("i1", holder())]);
    renderInSync(<TeamIssues {...props} team={{ ...team, myRole: "lead" }} peek="NIW-1" />, store);
    expect(await screen.findByRole("button", { name: "Release lease" })).toBeInTheDocument();
  });
});
