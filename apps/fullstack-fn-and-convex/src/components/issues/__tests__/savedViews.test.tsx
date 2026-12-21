import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  TEAM_ID,
  TEAM_SCOPE,
  issueRow,
  renderInSync,
  row,
  seedWarmTeam,
  team,
} from "./replicaFixtures";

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

const USER_SCOPE = "user:m1";
const LIST_DISPLAY = { layout: "list", groupBy: "none", orderBy: "manual" };

/** The screen with the URL held in state, as the route does. */
function Screen(props: { initialView?: string; onSearchChange?: (next: unknown) => void }) {
  const [view, setView] = useState(props.initialView);
  return (
    <TeamIssues
      workspaceId="w1"
      team={team}
      isAdmin={false}
      layout="list"
      peek={undefined}
      view={view}
      onSearchChange={(next) => {
        props.onSearchChange?.(next);
        if ("view" in next) setView(next.view);
      }}
      onLeave={() => {}}
    />
  );
}

type SeedView = { id: string; scopeKey?: string; data?: Record<string, unknown> };

/** A warm team with a Todo, a Doing and a Done status, the member's scope and these views. */
async function warm(
  issues: ReturnType<typeof issueRow>[],
  views: SeedView[] = [],
  prefs: Record<string, unknown> = {},
) {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, issues);
  await store.applyBatch({
    upserts: [
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Doing",
        category: "started",
        position: 1,
      }),
      row("statuses", "s3", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Done",
        category: "completed",
        position: 2,
      }),
      row("teams", TEAM_ID, "ws", { key: "CORE", name: "Core" }),
      row("members", "m1", "ws", { displayName: "Ada", role: "member", status: "active" }),
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", TEAM_SCOPE, USER_SCOPE] });
  await store.applyBatch({
    upserts: [
      row("memberPrefs", "m1", USER_SCOPE, { memberId: "m1", ...prefs }),
      ...views.map((view) =>
        row("views", view.id, view.scopeKey ?? USER_SCOPE, {
          name: `View ${view.id}`,
          filters: { v: 1, teams: [TEAM_ID], priority: [1] },
          display: LIST_DISPLAY,
          ...view.data,
        }),
      ),
    ],
    deletes: [],
    cursor: { scopeKey: USER_SCOPE, seq: 1 },
  });
  return store;
}

const todo = issueRow("i1", 1, { title: "Alpha todo" });
const done = issueRow("i2", 2, { title: "Beta done", statusId: "s3", priority: 1 });
const doing = issueRow("i3", 3, { title: "Gamma doing", statusId: "s2", priority: 2 });

const pill = (name: string) => screen.findByRole("button", { name });

/** Done starts collapsed in the list: opens its section so its rows are drawn. */
async function expandDone() {
  const header = await screen.findByRole("button", { name: /^Done\b/ });
  if (header.getAttribute("aria-expanded") === "false") await userEvent.click(header);
}

describe("saved views on the team screen", () => {
  it("shows the rows of the selected preset and sends no engine write", async () => {
    const store = await warm([todo, done, doing]);
    const { engine } = renderInSync(<Screen />, store);
    const user = userEvent.setup();

    expect(await screen.findByText("Alpha todo")).toBeInTheDocument();
    await expandDone();
    expect(await screen.findByText("Beta done")).toBeInTheDocument();

    await user.click(await pill("Active"));

    await waitFor(() => expect(screen.queryByText("Beta done")).toBeNull());
    expect(screen.getByText("Alpha todo")).toBeInTheDocument();
    expect(screen.getByText("Gamma doing")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Active" })).toHaveAttribute("aria-pressed", "true");
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("opens a saved view of the member by ?view= and lists it after the presets", async () => {
    const store = await warm([todo, done, doing], [{ id: "mine" }]);
    renderInSync(<Screen initialView="mine" />, store);

    // The screen opens on All issues until the views have loaded, then narrows to the view.
    await waitFor(() => expect(screen.queryByText("Alpha todo")).toBeNull());
    expect(await screen.findByText("Beta done")).toBeInTheDocument();
    expect(screen.queryByText("Gamma doing")).toBeNull();
    expect(await pill("View mine")).toHaveAttribute("aria-pressed", "true");
  });

  it("falls back to All issues for an unknown or archived view (AC13)", async () => {
    const store = await warm([todo, done], [{ id: "gone", data: { archivedAt: 5 } }]);
    const { unmount } = renderInSync(<Screen initialView="never-existed" />, store);
    expect(await screen.findByText("Alpha todo")).toBeInTheDocument();
    await expandDone();
    expect(screen.getByText("Beta done")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    unmount();

    renderInSync(<Screen initialView="gone" />, store);
    expect(await screen.findByText("Alpha todo")).toBeInTheDocument();
    await expandDone();
    expect(screen.getByText("Beta done")).toBeInTheDocument();
  });

  it("opens a view made by a newer version with a notice and no rows (AC6)", async () => {
    const store = await warm([todo, done], [{ id: "future", data: { filters: { v: 2 } } }]);
    renderInSync(<Screen initialView="future" />, store);

    expect(await screen.findByText(/Made by a newer version of Rumik/)).toBeInTheDocument();
    expect(screen.queryByText("Alpha todo")).toBeNull();
    expect(screen.queryByText("Beta done")).toBeNull();
    expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
  });

  it("tells an empty Agent leases view in the agreed words and does not throw (AC23)", async () => {
    const store = await warm([todo, done]);
    renderInSync(<Screen initialView="agent-leases" />, store);

    expect(await screen.findByText("No issue is held by an agent right now.")).toBeInTheDocument();
    expect(screen.queryByText("Alpha todo")).toBeNull();
  });

  it("orders priority groups Urgent, High, Medium, Low, No priority (AC13)", async () => {
    const issues = [
      issueRow("p0", 10, { title: "No pri", priority: 0 }),
      issueRow("p4", 11, { title: "Low pri", priority: 4 }),
      issueRow("p1", 12, { title: "Urgent pri", priority: 1 }),
      issueRow("p3", 13, { title: "Medium pri", priority: 3 }),
      issueRow("p2", 14, { title: "High pri", priority: 2 }),
    ];
    const store = await warm(issues, [
      {
        id: "by-priority",
        data: {
          filters: { v: 1, teams: [TEAM_ID] },
          display: { layout: "list", groupBy: "priority", orderBy: "manual" },
        },
      },
    ]);
    renderInSync(<Screen initialView="by-priority" />, store);

    await screen.findByText("Urgent pri");
    expect(
      screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")),
    ).toEqual(["Urgent", "High", "Medium", "Low", "No priority"]);
  });

  it("waits for the member's scope before it shows a view on me", async () => {
    const store = new MemoryLocalStore();
    await seedWarmTeam(store, [todo]);
    renderInSync(<Screen initialView="my-active-work" />, store);

    expect(await screen.findByText("Syncing your workspace")).toBeInTheDocument();
    expect(screen.queryByText("Alpha todo")).toBeNull();
  });

  it("saves the bar's filters as a view and opens it (AC11, AC12)", async () => {
    const store = await warm([todo, done, doing]);
    const onSearchChange = vi.fn();
    const { engine } = renderInSync(<Screen onSearchChange={onSearchChange} />, store);
    const user = userEvent.setup();

    await screen.findByText("Alpha todo");
    await expandDone();
    expect(screen.queryByRole("button", { name: "Save as view" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.click(await screen.findByRole("tab", { name: /^Priority/ }));
    await user.click(await screen.findByRole("checkbox", { name: /^Urgent/ }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText("Alpha todo")).toBeNull());
    expect(screen.getByText("Beta done")).toBeInTheDocument();
    // Editing the bar never writes a view.
    expect(engine.write).not.toHaveBeenCalled();

    await user.click(await screen.findByRole("button", { name: "Save as view" }));
    await user.type(screen.getByLabelText("View name"), "Urgent only");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const item = engine.write.mock.calls[0]![0] as {
      fn: string;
      scopeKey: string;
      args: { name: string; filters: unknown; display: unknown };
    };
    expect(item.fn).toBe("views:createView");
    expect(item.scopeKey).toBe(USER_SCOPE);
    expect(item.args.name).toBe("Urgent only");
    expect(item.args.filters).toEqual({ v: 1, teams: [TEAM_ID], priority: [1] });
    expect(item.args.display).toMatchObject({ groupBy: "status", orderBy: "manual" });
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ view: expect.any(String) }));
  });

  it("archives the selected view and goes back to All issues", async () => {
    const store = await warm([todo, done], [{ id: "mine" }]);
    const onSearchChange = vi.fn();
    const { engine } = renderInSync(
      <Screen initialView="mine" onSearchChange={onSearchChange} />,
      store,
    );
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Archive" }));
    await user.click(screen.getByRole("button", { name: "Confirm archive" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(engine.write.mock.calls[0]![0]).toMatchObject({ fn: "views:archiveView" });
    await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith({ view: "all-issues" }));
  });

  it("pins the active preset and sets or clears it as the team default", async () => {
    const store = await warm([todo]);
    const { engine } = renderInSync(<Screen />, store);
    const user = userEvent.setup();
    await screen.findByText("Alpha todo");

    await user.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(engine.write.mock.calls[0]![0]).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      scopeKey: USER_SCOPE,
      args: { pins: [{ kind: "preset", id: "all-issues", teamId: TEAM_ID }] },
    });

    await user.click(screen.getByRole("button", { name: "Display" }));
    await user.click(screen.getByRole("button", { name: "Set as default view" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(engine.write.mock.calls[1]![0]).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      args: {
        defaultViewsByTeam: {
          [TEAM_ID]: { kind: "preset", id: "all-issues", teamId: TEAM_ID },
        },
      },
    });
  });

  it("opens the team default view when no explicit view is in the URL, and explicit wins", async () => {
    const store = await warm([todo, done, doing], [], {
      defaultViewsByTeam: {
        [TEAM_ID]: { kind: "preset", id: "active", teamId: TEAM_ID },
      },
    });
    const fallback = renderInSync(<Screen />, store);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Active" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(screen.queryByText("Beta done")).toBeNull();
    fallback.unmount();

    renderInSync(<Screen initialView="all-issues" />, store);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "All issues" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });

  it("edits display live, offers Save changes on a saved view, and saves a shared copy", async () => {
    const store = await warm([todo], [{ id: "mine" }]);
    const { engine } = renderInSync(<Screen initialView="mine" />, store);
    const user = userEvent.setup();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "View mine" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Display" }));
    const ordering = within(screen.getByRole("radiogroup", { name: "Ordering" }));
    await user.click(ordering.getByRole("radio", { name: /^Due date/ }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(engine.write.mock.calls[0]![0]).toMatchObject({
      fn: "views:updateView",
      args: {
        viewId: "mine",
        display: { layout: "list", groupBy: "none", orderBy: "dueDate" },
      },
    });
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Save as view" }));
    await user.click(screen.getByRole("radio", { name: "Shared with team" }));
    await user.type(screen.getByLabelText("View name"), "Team priority");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(engine.write.mock.calls[1]![0]).toMatchObject({
      fn: "views:createView",
      scopeKey: TEAM_SCOPE,
      args: {
        scopeKey: TEAM_SCOPE,
        filters: { v: 1, teams: [TEAM_ID], priority: [1] },
      },
    });
  });

  it("lets only the creator share or make personal, and hides edit on someone else's team view", async () => {
    const teamView = (id: string, creator: string) => ({
      id,
      scopeKey: TEAM_SCOPE,
      data: {
        teamId: TEAM_ID,
        createdBy: { kind: "member", id: creator },
        filters: { v: 1, teams: [TEAM_ID] },
      },
    });
    const store = await warm(
      [todo],
      [teamView("mine-shared", "m1"), teamView("other-shared", "m2")],
    );
    const mine = renderInSync(<Screen initialView="mine-shared" />, store);
    const user = userEvent.setup();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "View mine-shared" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Make personal" }));
    await waitFor(() =>
      expect(mine.engine.write.mock.calls[0]?.[0]).toMatchObject({
        fn: "views:moveView",
        args: { viewId: "mine-shared", toScopeKey: USER_SCOPE },
      }),
    );
    mine.unmount();

    renderInSync(<Screen initialView="other-shared" />, store);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "View other-shared" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Make personal" })).toBeNull();
  });
});
