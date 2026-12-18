import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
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

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
};

const doc = (id: string, number: number, scopeKey: string, title: string, extra = {}) =>
  row("docs", id, scopeKey, {
    number,
    title,
    status: "published",
    ownerMemberId: "m1",
    tags: [],
    ...extra,
  });

async function seeded(issueExtra: Record<string, unknown> = {}) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [issueRow("i1", 1, issueExtra)], "user:m1");
  await store.applyBatch({
    upserts: [
      row("teams", team.teamId, "ws", { key: team.key, name: team.name }),
      doc("d-ws", 1, "ws", "Onboarding"),
      doc("d-team", 2, TEAM_SCOPE, "Team runbook"),
      doc("d-draft", 3, "user:m1", "Private notes", { status: "draft" }),
      doc("d-other", 4, "team:other", "Other team doc"),
      doc("d-gone", 5, "ws", "Archived", { archivedAt: 5 }),
    ],
    deletes: [],
  });
  return store;
}

describe("Issue.specDocId picker in the web peek (AC10)", () => {
  it("offers only docs the whole team can read and sends the pick through the issue update", async () => {
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, await seeded());

    const user = userEvent.setup();
    await user.click(await screen.findByRole("combobox", { name: /^Spec doc:/ }));
    await waitFor(() => expect(screen.getByRole("option", { name: /DOC-1/ })).toBeInTheDocument());
    const options = screen.getAllByRole("option").map((option) => option.textContent);
    expect(options).toContain("DOC-1 · Onboarding");
    expect(options).toContain("DOC-2 · Team runbook");
    expect(options.join("|")).not.toMatch(/Private notes|Other team doc|Archived/);

    await user.click(screen.getByRole("option", { name: /DOC-1/ }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const call = engine.write.mock.calls[0]![0] as { fn: string; args: { patch: unknown } };
    expect(call.fn).toBe("issues:updateIssue");
    expect(call.args.patch).toEqual({ specDocId: "d-ws" });
  });

  it("shows the current spec and clears it with null", async () => {
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" />,
      await seeded({ specDocId: "d-team" }),
    );

    const user = userEvent.setup();
    const picker = await screen.findByRole("combobox", { name: /^Spec doc:/ });
    await waitFor(() => expect(picker).toHaveTextContent("Team runbook"));
    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "No spec" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect((engine.write.mock.calls[0]![0] as { args: { patch: unknown } }).args.patch).toEqual({
      specDocId: null,
    });
  });
});
