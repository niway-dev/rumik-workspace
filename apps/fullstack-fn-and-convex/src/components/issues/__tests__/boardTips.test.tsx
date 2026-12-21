import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, error: null, isFetching: false }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

const USER_SCOPE = "user:m1";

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

async function seed(issues: ReturnType<typeof issueRow>[], gettingStarted?: object) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues, USER_SCOPE);
  if (gettingStarted !== undefined) {
    await store.applyBatch({
      upserts: [row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1", gettingStarted })],
      deletes: [],
      cursor: { scopeKey: USER_SCOPE, seq: 1 },
    });
  }
  return store;
}

const SEEDED = {
  done: ["workspace", "teams"],
  skipped: [],
  hidden: false,
  boardTipsDone: false,
  startedAt: 1,
};

describe("board tips", () => {
  it("points at New issue on an empty board, then the first column, then writes boardTipsDone", async () => {
    const store = await seed([], SEEDED);
    const { engine } = renderInSync(<TeamIssues {...screenProps} />, store);

    const first = await screen.findByRole("group", { name: "Tip 1 of 2" });
    expect(first.textContent).toContain("Press C to create an issue.");
    expect(first.textContent).toContain(`${team.key}-1`);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    await screen.findByRole("group", { name: "Tip 2 of 2" });
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    expect(engine.write).toHaveBeenCalledWith(
      expect.objectContaining({
        fn: "memberPrefs:updateMemberPrefs",
        args: expect.objectContaining({ gettingStarted: { boardTipsDone: true } }),
      }),
    );
  });

  it("skips straight to tip 2 once the team has an issue", async () => {
    const store = await seed([issueRow("i1", 1, { title: "First" })], SEEDED);
    renderInSync(<TeamIssues {...screenProps} />, store);
    expect(await screen.findByRole("group", { name: "Tip 2 of 2" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Tip 1 of 2" })).toBeNull();
  });

  it("shows nothing once dismissed, or to a member who never ran the first-run flow", async () => {
    const dismissed = await seed([], { ...SEEDED, boardTipsDone: true });
    const { unmount } = renderInSync(<TeamIssues {...screenProps} />, dismissed);
    expect(await screen.findByRole("button", { name: /New issue/ })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /Tip/ })).toBeNull();
    unmount();

    const invited = await seed([]);
    renderInSync(<TeamIssues {...screenProps} />, invited);
    expect(await screen.findByRole("button", { name: /New issue/ })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /Tip/ })).toBeNull();
  });
});
