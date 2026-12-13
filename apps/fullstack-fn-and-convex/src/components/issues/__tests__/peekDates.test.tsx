import { fireEvent, screen, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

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

type Write = { fn: string; args: { patch: Record<string, unknown> } };

describe("date fields in the web peek (AC25)", () => {
  it("sets, changes and clears the due date through the issue update", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { dueDate: "2026-12-20" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);

    fireEvent.change(await screen.findByLabelText("Due date"), { target: { value: "2026-12-22" } });
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const first = engine.write.mock.calls[0]![0] as Write & {
      optimistic: { data: Record<string, unknown> };
    };
    expect(first.fn).toBe("issues:updateIssue");
    expect(first.args.patch).toEqual({ dueDate: "2026-12-22" });
    expect(first.optimistic.data.dueDate).toBe("2026-12-22");

    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-15" } });
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect((engine.write.mock.calls[1]![0] as Write).args.patch).toEqual({
      startDate: "2026-12-15",
    });

    fireEvent.click(await screen.findByRole("button", { name: "Clear due date" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(3));
    const clear = engine.write.mock.calls[2]![0] as Write & {
      optimistic: { data: Record<string, unknown> };
    };
    expect(clear.args.patch).toEqual({ dueDate: null });
    expect(clear.optimistic.data).not.toHaveProperty("dueDate");
  });

  it("shows an inline error and sends nothing for an out-of-order pair", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issueRow("i1", 1, { startDate: "2026-12-15", dueDate: "2026-12-20" }),
    ]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);

    fireEvent.change(await screen.findByLabelText("Start date"), {
      target: { value: "2026-12-30" },
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Start date must be on or before");
    expect(engine.write).not.toHaveBeenCalled();
  });
});
