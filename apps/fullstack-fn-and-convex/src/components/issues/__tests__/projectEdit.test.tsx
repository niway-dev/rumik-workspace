import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { TEAM_ID, issueRow, renderInSync, row, seedWarmTeam, team } from "./replicaFixtures";

/** What each live query answers; `undefined` means "still loading". */
let live: Record<string, unknown> = {};
/** One stable mock per mutation name, so a test can read what the screen called. */
const mutations = vi.hoisted(() => new Map<string, ReturnType<typeof import("vitest").vi.fn>>());
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: live[getFunctionName(options.queryKey[1] as never)],
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
}));
vi.mock("convex/react", async () => {
  const { getFunctionName: nameOf } = await import("convex/server");
  const { vi: viMock } = await import("vitest");
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: viMock.fn() };
  return {
    useConvex: () => client,
    useMutation: (ref: never) => {
      const name = nameOf(ref);
      if (!mutations.has(name))
        mutations.set(
          name,
          viMock.fn(async () => undefined),
        );
      return mutations.get(name);
    },
  };
});

import { TeamIssues } from "../team-issues";

const props = {
  workspaceId: "w1",
  team,
  isAdmin: false,
  layout: "board" as const,
  onSearchChange: vi.fn(),
  onOpenIssue: () => {},
  onLeave: vi.fn(),
};

beforeEach(() => {
  mutations.clear();
  live = { "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null } };
});
afterEach(() => vi.clearAllMocks());

async function warmTeamWithProject(
  issues = [issueRow("i1", 1, { title: "Sign in", sortKey: "a0" })],
) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues);
  await store.applyBatch({
    upserts: [row("projects", "p1", "ws", { name: "Roadmap" })],
    deletes: [],
    cursor: { scopeKey: "ws", seq: 2 },
  });
  return store;
}

describe("project in the peek", () => {
  it("sets the project through the outbox with the optimistic row", async () => {
    const store = await warmTeamWithProject();
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("combobox", { name: /^Project:/ }));
    await user.click(await screen.findByRole("option", { name: "Roadmap" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      args: Record<string, unknown>;
      optimistic: { data: Record<string, unknown> };
    };
    expect(item.fn).toBe("issues:updateIssue");
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1", patch: { projectId: "p1" } });
    expect(item.optimistic.data.projectId).toBe("p1");
  });

  it("clears the project with No project", async () => {
    const store = await warmTeamWithProject([issueRow("i1", 1, { projectId: "p1" })]);
    const { engine } = renderInSync(<TeamIssues {...props} peek="NIW-1" />, store);
    const user = userEvent.setup();

    const trigger = await screen.findByRole("combobox", { name: /^Project:/ });
    await waitFor(() => expect(trigger).toHaveTextContent("Roadmap"));
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "No project" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      args: Record<string, unknown>;
      optimistic: { data: Record<string, unknown> };
    };
    expect(item.args).toEqual({ workspaceId: "w1", issueId: "i1", patch: { projectId: null } });
    expect(item.optimistic.data).not.toHaveProperty("projectId");
  });

  it("is disabled for an admin outside the team", async () => {
    live = {
      ...live,
      "statuses:listStatuses": [
        { id: "s1", name: "Todo", category: "unstarted", position: 0, scopeKey: "ws" },
      ],
      "issues:listTeamIssues": [],
      "issues:getIssueByKey": {
        id: "i1",
        key: "NIW-1",
        teamId: TEAM_ID,
        title: "Sign in",
        statusId: "s1",
        priority: 0,
        labelIds: [],
        rev: 1,
        sortKey: "a",
      },
      "labels:listLabels": [],
      "members:listMembers": [],
      "projects:listProjects": [{ id: "p1", name: "Roadmap", scopeKey: "ws" }],
    };
    const store = new MemoryLocalStore();
    // Warm for no team: the admin reads through the live queries.
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    renderInSync(<TeamIssues {...props} isAdmin peek="NIW-1" />, store);

    expect(await screen.findByRole("combobox", { name: /^Project:/ })).toBeDisabled();
  });
});

describe("project in the new issue dialog", () => {
  it("sends the chosen project to createIssue", async () => {
    const store = await warmTeamWithProject();
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "With a project");
    await user.click(await screen.findByRole("combobox", { name: /^Project:/ }));
    await user.click(await screen.findByRole("option", { name: "Roadmap" }));
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      args: Record<string, unknown>;
      optimistic: { data: Record<string, unknown> };
    };
    expect(item.args).toMatchObject({ title: "With a project", projectId: "p1" });
    expect(item.optimistic.data.projectId).toBe("p1");
  });

  it("leaves projectId out when no project is chosen", async () => {
    const store = await warmTeamWithProject();
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "No project");
    await user.click(screen.getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as { args: Record<string, unknown> };
    expect(item.args).not.toHaveProperty("projectId");
  });

  it("carries projectId in the draft create op", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [issueRow("i1", 1, { title: "Sign in", sortKey: "a0" })], "user:m1");
    await store.applyBatch({
      upserts: [row("projects", "p1", "ws", { name: "Roadmap" })],
      deletes: [],
      cursor: { scopeKey: "ws", seq: 2 },
    });
    const { engine } = renderInSync(<TeamIssues {...props} peek={undefined} />, store);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("switch", { name: "Draft mode" }));
    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    await user.type(await screen.findByLabelText("Title"), "Drafted");
    await user.click(await screen.findByRole("combobox", { name: /^Project:/ }));
    await user.click(await screen.findByRole("option", { name: "Roadmap" }));
    await user.click(screen.getByRole("button", { name: /add to draft/i }));

    await waitFor(() =>
      expect(
        engine.write.mock.calls.some(
          ([call]) => (call as { fn: string }).fn === "changesets:appendChangesetOp",
        ),
      ).toBe(true),
    );
    const appendCall = engine.write.mock.calls
      .map(([call]) => call as { fn: string; args: { op: { patch: Record<string, unknown> } } })
      .find((call) => call.fn === "changesets:appendChangesetOp");
    expect(appendCall?.args.op.patch).toMatchObject({ title: "Drafted", projectId: "p1" });
  });
});
