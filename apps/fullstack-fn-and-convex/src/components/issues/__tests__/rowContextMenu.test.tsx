import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { issueRow, renderInSync, seedWarmTeam, team } from "./replicaFixtures";

let live: Record<string, unknown> = {};
const { toastSuccess } = vi.hoisted(() => ({ toastSuccess: vi.fn() }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
}));
vi.mock("convex/react", async () => {
  const { vi: viMock } = await import("vitest");
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: viMock.fn() };
  return { useConvex: () => client, useMutation: () => viMock.fn(async () => undefined) };
});
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => true }));

import { TeamIssues } from "../team-issues";

async function seed() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Sign in", sortKey: "a0" }),
    issueRow("i2", 2, { title: "Sign out", sortKey: "a1" }),
  ]);
  return store;
}

const onSearchChange = vi.fn();
const screenOf = (layout: "list" | "board", isAdmin = false) => (
  <TeamIssues
    workspaceId="w1"
    team={team}
    isAdmin={isAdmin}
    layout={layout}
    peek="NIW-1"
    onSearchChange={onSearchChange}
    onOpenIssue={() => {}}
    onLeave={vi.fn()}
  />
);

const openRowMenu = async () => {
  fireEvent.contextMenu(await screen.findByText("Sign out"));
  return screen.findByRole("menu");
};

beforeEach(() => {
  live = { "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null } };
  onSearchChange.mockClear();
  toastSuccess.mockClear();
});

describe.each(["list", "board"] as const)("right-click menu on the web %s", (layout) => {
  it("acts on the clicked issue and leaves the other issue's peek open", async () => {
    const { engine } = renderInSync(screenOf(layout), await seed());
    const user = userEvent.setup();

    await openRowMenu();
    await user.click(screen.getByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(engine.write.mock.calls[0]![0]).toMatchObject({
      fn: "issues:archiveIssue",
      args: { issueId: "i2" },
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(onSearchChange).not.toHaveBeenCalledWith({ peek: undefined });
  });

  it("copies the link of the clicked issue", async () => {
    renderInSync(screenOf(layout), await seed());
    const user = userEvent.setup();

    await openRowMenu();
    await user.click(screen.getByRole("menuitem", { name: "Copy link" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Link copied"));
    expect(new URL(await navigator.clipboard.readText()).searchParams.get("peek")).toBe("NIW-2");
  });

  it("turns Archive and Delete off for a read-only admin and keeps the copy items", async () => {
    const issue = (id: string, number: number, title: string) => ({
      ...issueRow(id, number, { title }).data,
      key: `CORE-${number}`,
    });
    live = {
      ...live,
      "statuses:listStatuses": [{ id: "s1", name: "Todo", category: "unstarted", sortKey: "a0" }],
      "issues:listTeamIssues": [issue("i1", 1, "Sign in"), issue("i2", 2, "Sign out")],
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [],
    };
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(screenOf(layout, true), store);

    await openRowMenu();

    expect(screen.getByRole("menuitem", { name: "Copy link" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    for (const name of ["Archive issue", "Delete issue"]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("You are not in this team.");
    }
  });
});
