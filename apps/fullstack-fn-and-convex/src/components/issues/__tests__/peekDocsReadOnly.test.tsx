import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, renderInSync, team } from "./replicaFixtures";

const USER_SCOPE = "user:m1";

let live: Record<string, unknown> = {};
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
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
  isAdmin: true,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onLeave: vi.fn(),
  slug: "acme",
};

describe("the Documents section for a read-only admin outside the team", () => {
  beforeEach(() => {
    const issue = {
      id: "i1",
      key: "NIW-1",
      teamId: TEAM_ID,
      title: "Sign in on desktop",
      statusId: "s1",
      priority: 0,
      labelIds: [],
      docIds: ["d1"],
      rev: 1,
      sortKey: "a0",
    };
    live = {
      "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null },
      "statuses:listStatuses": [{ id: "s1", name: "Todo", category: "unstarted", position: 0 }],
      "issues:listTeamIssues": [issue],
      "issues:getIssueByKey": issue,
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [],
    };
  });

  it("opens documents but disables adding and changing them", async () => {
    const user = userEvent.setup();
    const onOpenDoc = vi.fn();
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", USER_SCOPE] });
    for (const scopeKey of ["ws", USER_SCOPE]) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq: 0 } });
    }
    const { engine } = renderInSync(
      <TeamIssues {...props} peek="NIW-1" onOpenDoc={onOpenDoc} />,
      store,
    );
    const section = await screen.findByRole("region", { name: "Documents" });
    const row = await within(section).findByRole("link", {
      name: /^A document you cannot read here/,
    });
    expect(row).toHaveAttribute("href", "/w/acme/docs?doc=d1&tab=editor");
    fireEvent.click(row);
    expect(onOpenDoc).toHaveBeenCalledWith({ docId: "d1" }, { newTab: false });
    expect(within(section).getByRole("button", { name: "Add document" })).toBeDisabled();

    await user.click(
      within(section).getByRole("button", {
        name: "Actions for A document you cannot read here",
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("menuitem", { name: "Use as spec" })).toHaveAttribute(
        "aria-disabled",
        "true",
      ),
    );
    expect(screen.getByRole("menuitem", { name: "Remove from issue" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onOpenDoc).toHaveBeenLastCalledWith({ docId: "d1" }, { newTab: false });
    expect(engine.write).not.toHaveBeenCalled();
  });
});
