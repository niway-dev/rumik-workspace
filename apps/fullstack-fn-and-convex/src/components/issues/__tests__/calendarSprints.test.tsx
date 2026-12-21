import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_SCOPE, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "workspaces:getWorkspace"
        ? { me: { memberId: "m1" } }
        : undefined,
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn() };
});

import { TeamIssues } from "../team-issues";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

const USER_SCOPE = "user:m1";

/** A date a few days around today, so the test stays in the visible month grid whenever it runs. */
function dayFromToday(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

async function warmWithSprint() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [issueRow("i1", 1, { title: "Plan the sprint" })], USER_SCOPE);
  await store.applyBatch({
    upserts: [
      row("sprints", "sp1", TEAM_SCOPE, {
        teamId: team.teamId,
        number: 1,
        name: "Hardening",
        startsOn: dayFromToday(-10),
        endsOn: dayFromToday(10),
      }),
    ],
    deletes: [],
  });
  return store;
}

describe("sprint bands on the team month calendar", () => {
  it("passes the team's sprints to the calendar and reports the clicked sprint", async () => {
    const user = userEvent.setup();
    const onOpenSprint = vi.fn();
    const store = await warmWithSprint();
    renderInSync(
      <TeamIssues
        workspaceId="w1"
        team={team}
        isAdmin={false}
        layout="calendar"
        peek={undefined}
        onSearchChange={vi.fn()}
        onOpenSprint={onOpenSprint}
        onLeave={vi.fn()}
      />,
      store,
    );
    expect(await screen.findByText("Plan the sprint")).toBeInTheDocument();
    const labels = await screen.findAllByRole("button", { name: /^Sprint 1: Hardening,/ });
    expect(labels.length).toBeGreaterThan(0);
    await user.click(labels[0]!);
    expect(onOpenSprint).toHaveBeenCalledWith("sp1");
  });
});
