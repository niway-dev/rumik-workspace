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

/** Open a date field's picker and pick a day of the month it opens on (the chosen day's month). */
const pickDay = (field: string, day: RegExp) => {
  fireEvent.click(screen.getByRole("button", { name: field }));
  fireEvent.click(screen.getByRole("button", { name: day }));
};

describe("date fields in the web peek (AC25)", () => {
  it("sets, changes and clears the dates through the issue update", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [
      issueRow("i1", 1, { startDate: "2026-12-10", dueDate: "2026-12-20" }),
    ]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);

    await screen.findByRole("button", { name: "Due date" });
    pickDay("Due date", /December 22nd, 2026/);
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const first = engine.write.mock.calls[0]![0] as Write & {
      optimistic: { data: Record<string, unknown> };
    };
    expect(first.fn).toBe("issues:updateIssue");
    expect(first.args.patch).toEqual({ dueDate: "2026-12-22" });
    expect(first.optimistic.data.dueDate).toBe("2026-12-22");

    pickDay("Start date", /December 15th, 2026/);
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect((engine.write.mock.calls[1]![0] as Write).args.patch).toEqual({
      startDate: "2026-12-15",
    });

    fireEvent.click(screen.getByRole("button", { name: "Due date" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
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

    await screen.findByRole("button", { name: "Start date" });
    pickDay("Start date", /December 30th, 2026/);

    expect(await screen.findByRole("alert")).toHaveTextContent("Start date must be on or before");
    expect(engine.write).not.toHaveBeenCalled();
  });
});
