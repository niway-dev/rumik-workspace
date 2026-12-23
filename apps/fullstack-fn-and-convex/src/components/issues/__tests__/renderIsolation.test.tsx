import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { issueRow, seedWarmTeam, team } from "./replicaFixtures";

const counts = vi.hoisted(() => ({ buildBoard: 0 }));

vi.mock("@/lib/issue-board", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/issue-board")>();
  return {
    ...actual,
    buildBoard: (...args: Parameters<typeof actual.buildBoard>) => {
      counts.buildBoard += 1;
      return actual.buildBoard(...args);
    },
  };
});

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

function harness() {
  const listeners = new Set<() => void>();
  let status: SyncStatus = {
    state: "idle",
    pending: 0,
    rejected: 0,
    skippedOps: 0,
    lastSyncedAt: null,
  };
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    write: vi.fn(async () => {}),
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  return {
    engine,
    setStatus(patch: Partial<SyncStatus>) {
      status = { ...status, ...patch };
      listeners.forEach((listener) => listener());
    },
  };
}

const screenProps = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "list" as const,
  peek: undefined,
  onSearchChange: () => {},
  onOpenIssue: () => {},
  onLeave: () => {},
};

describe("TeamIssues render isolation", () => {
  it("does not rebuild the board on syncing ↔ idle ticks or search typing", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Alpha issue" })]);
    const { engine, setStatus } = harness();
    render(
      <SyncContextProvider engine={engine} store={store}>
        <TeamIssues {...screenProps} />
      </SyncContextProvider>,
    );
    expect(await screen.findByText("Alpha issue")).toBeInTheDocument();
    const baseline = counts.buildBoard;
    expect(baseline).toBeGreaterThan(0);

    act(() => setStatus({ state: "syncing" }));
    act(() => setStatus({ state: "idle" }));
    expect(counts.buildBoard).toBe(baseline);

    const user = userEvent.setup();
    const search = screen.getByRole("textbox", { name: "Search issues" });
    await user.type(search, "abcdef");
    expect(search).toHaveValue("abcdef");
    expect(counts.buildBoard).toBe(baseline);
  });
});
