import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, TEAM_SCOPE, issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

let me: { data: unknown } = { data: { me: { memberId: "m1" } } };
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const name = getFunctionName(options.queryKey[1] as never);
    return {
      data: name === "workspaces:getWorkspace" ? me.data : undefined,
      error: null,
      isFetching: false,
      refetch: async () => ({ data: undefined, isError: false }),
    };
  },
}));
vi.mock("convex/react", () => ({ useMutation: () => vi.fn() }));

import { TeamIssues } from "../team-issues";

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
};

describe("replica writes", () => {
  it("creates an issue through the outbox with the optimistic row and the same sort key", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { sortKey: "a0" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "  Offline thing  ");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      scopeKey: string;
      args: Record<string, unknown>;
      optimistic: { id: string; rev: number; scopeKey: string; data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:createIssue");
    expect(item.scopeKey).toBe(TEAM_SCOPE);
    expect(item.args).toMatchObject({ workspaceId: "w1", teamId: TEAM_ID, title: "Offline thing" });
    expect(item.args.issueId).toBe(item.optimistic.id);
    // The server row keeps the position the member saw.
    expect(item.args.sortKey).toBe(item.optimistic.data.sortKey);
    expect(String(item.args.sortKey) > "a0").toBe(true);
    expect(item.optimistic).toMatchObject({ rev: 0, scopeKey: TEAM_SCOPE });
    expect(item.optimistic.data).toMatchObject({
      number: null,
      title: "Offline thing",
      createdBy: { kind: "member", id: "m1" },
    });
  });

  it("does not queue a create before the member id is known", async () => {
    me = { data: undefined };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, []);
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "Too early");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    // The dialog stays open for a retry and nothing was queued.
    await screen.findByRole("button", { name: "Create issue" });
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("edits the title in the peek through the outbox, keeping the row's revision", async () => {
    me = { data: { me: { memberId: "m1" } } };
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Before" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    const input = await screen.findByLabelText("Title");
    await user.clear(input);
    await user.type(input, "After");
    await user.tab();

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      args: Record<string, unknown>;
      optimistic: { rev: number; data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:updateIssue");
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1", patch: { title: "After" } });
    expect(item.optimistic.rev).toBe(1);
    expect(item.optimistic.data.title).toBe("After");
  });
});
