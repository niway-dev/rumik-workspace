import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

let live: Record<string, unknown> = {};
const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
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
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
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

const openRowMenu = async (title = "Sign out") => {
  fireEvent.contextMenu(await screen.findByText(title));
  return screen.findByRole("menu");
};

const openRowMenuFor = async (issueId: string) => {
  const selector = `[data-board-card="${issueId}"], [data-issue-row="${issueId}"] [data-issue-title]`;
  await waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
  fireEvent.contextMenu(document.querySelector(selector)!);
  return screen.findByRole("menu");
};

const openSubmenu = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const trigger = await screen.findByRole("menuitem", { name });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
};

async function seedProperties() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Sign in", sortKey: "a0" }),
    issueRow("i2", 2, { title: "Sign out", sortKey: "a1", labelIds: ["l9"] }),
  ]);
  await store.applyBatch({
    upserts: [
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Done",
        category: "completed",
        position: 1,
      }),
      row("labels", "l1", "ws", { name: "Bug", color: "#e5484d" }),
      row("labels", "l2", "ws", { name: "Docs", color: "#3e63dd" }),
      row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
      row("members", "m2", "ws", { displayName: "Grace Hopper", status: "active" }),
    ],
    deletes: [],
  });
  return store;
}

async function seedPlanning() {
  const store = await seedProperties();
  await store.applyBatch({
    upserts: [
      row("projects", "p1", "ws", { name: "Launch" }),
      row("projects", "p2", "ws", { name: "Docs" }),
      row("sprints", "sp1", TEAM_SCOPE, {
        teamId: TEAM_ID,
        number: 1,
        startsOn: "2026-12-01",
        endsOn: "2026-12-31",
      }),
      row("sprints", "sp2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        number: 2,
        startsOn: "2026-11-01",
        endsOn: "2026-11-14",
        closedAt: 5,
      }),
      issueRow("i2", 2, {
        title: "Sign out",
        sortKey: "a1",
        labelIds: ["l9"],
        projectId: "p1",
        sprintId: "sp1",
        startDate: "2026-12-10",
        dueDate: "2026-12-20",
      }),
      issueRow("i1", 1, {
        title: "Sign in",
        sortKey: "a0",
        startDate: "2026-12-24",
        dueDate: "2026-12-28",
      }),
      issueRow("i3", null, { title: "Unsynced one", sortKey: "a3" }),
    ],
    deletes: [],
  });
  return store;
}

beforeEach(() => {
  live = { "workspaces:getWorkspace": { me: { memberId: "m1" }, branchNameTemplate: null } };
  onSearchChange.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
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
    await openSubmenu(user, "Copy");
    await user.click(await screen.findByRole("menuitem", { name: "Copy link" }));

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

    for (const name of ["Status", "Priority", "Assignee", "Labels", "Project", "Due date"]) {
      expect(screen.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("menuitem", { name })).toHaveAccessibleDescription(
        "You are not in this team.",
      );
    }
    for (const name of ["Archive issue", "Delete issue"]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("You are not in this team.");
    }
    const user = userEvent.setup();
    await openSubmenu(user, "Copy");
    expect(await screen.findByRole("menuitem", { name: "Copy link" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

describe.each(["list", "board"] as const)("issue property menus on the web %s", (layout) => {
  it("changes Status, keeping a sortKey on the board, and offers Top and Bottom there", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf(layout), await seedProperties());
    await openRowMenu();
    await openSubmenu(user, "Status");
    if (layout === "board") {
      expect(await screen.findByRole("menuitem", { name: "Top of this column" })).toBeVisible();
      expect(screen.getByRole("menuitem", { name: "Bottom of this column" })).toBeVisible();
    }
    await user.click(await screen.findByRole("menuitemradio", { name: "Done" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const call = engine.write.mock.calls[0]![0] as {
      fn: string;
      args: { issueId: string; patch: Record<string, unknown> };
    };
    expect(call.fn).toBe("issues:updateIssue");
    expect(call.args).toMatchObject({ issueId: "i2", patch: { statusId: "s2" } });
    if (layout === "board") expect(typeof call.args.patch.sortKey).toBe("string");
  });

  it("changes Priority and Assignee from the same builder", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf(layout), await seedProperties());
    await openRowMenu();
    await openSubmenu(user, "Priority");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(
      (engine.write.mock.calls[0]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ priority: 2 });

    await openRowMenu();
    await openSubmenu(user, "Assignee");
    await user.click(await screen.findByRole("menuitemradio", { name: "Grace Hopper" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(
      (engine.write.mock.calls[1]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ assigneeMemberId: "m2" });
  });
});

describe("issue planning menus on the web", () => {
  afterEach(() => vi.useRealTimers());

  it("clears Project and Sprint through the same builder", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("list"), await seedPlanning());
    await openRowMenu();
    await openSubmenu(user, "Project");
    expect(await screen.findByRole("menuitemradio", { name: "Launch" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("menuitemradio", { name: "No project" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(
      (engine.write.mock.calls[0]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ projectId: null });

    await openRowMenu();
    await openSubmenu(user, "Sprint");
    expect(await screen.findByRole("menuitemradio", { name: "Sprint 1" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("menuitemradio", { name: "Sprint 2" })).toBeNull();
    await user.click(screen.getByRole("menuitemradio", { name: "No sprint" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(
      (engine.write.mock.calls[1]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ sprintId: null });
  });

  it("runs due date presets with and without a start date, and removes the due date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 16, 12));
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("list"), await seedPlanning());

    await openRowMenuFor("i2");
    await openSubmenu(user, "Due date");
    await user.click(await screen.findByRole("menuitem", { name: "Today" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const first = engine.write.mock.calls[0]![0] as {
      args: { patch: Record<string, unknown> };
      optimistic: { data: Record<string, unknown> };
    };
    expect(first.args.patch).toEqual({ dueDate: "2026-12-16" });
    expect(first.optimistic.data.dueDate).toBe("2026-12-16");

    await openRowMenuFor("i1");
    await openSubmenu(user, "Due date");
    await user.click(await screen.findByRole("menuitem", { name: "Today" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    expect(
      (engine.write.mock.calls[1]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ dueDate: "2026-12-16", startDate: "2026-12-12" });

    await openRowMenuFor("i2");
    await openSubmenu(user, "Due date");
    await user.click(await screen.findByRole("menuitem", { name: "Remove due date" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(3));
    const removed = engine.write.mock.calls[2]![0] as {
      args: { patch: Record<string, unknown> };
      optimistic: { data: Record<string, unknown> };
    };
    expect(removed.args.patch).toEqual({ dueDate: null });
    expect(removed.optimistic.data).not.toHaveProperty("dueDate");
  });

  it("opens the date picker anchored to the row after the menu closes and saves the picked day", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("list"), await seedPlanning());
    await openRowMenuFor("i2");
    await openSubmenu(user, "Due date");
    await user.click(await screen.findByRole("menuitem", { name: "Pick a date" }));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(await screen.findByRole("grid")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /December 22nd, 2026/ }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(
      (engine.write.mock.calls[0]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ dueDate: "2026-12-22" });
  });

  it("opens the date picker from a board card and saves the picked day", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("board"), await seedPlanning());
    await openRowMenuFor("i2");
    await openSubmenu(user, "Due date");
    await user.click(await screen.findByRole("menuitem", { name: "Pick a date" }));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(await screen.findByRole("grid")).toBeVisible();
    await user.click(screen.getByRole("button", { name: /December 22nd, 2026/ }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(
      (engine.write.mock.calls[0]![0] as { args: { patch: Record<string, unknown> } }).args.patch,
    ).toEqual({ dueDate: "2026-12-22" });
  });

  it("starts a sub-issue in the team's default status, not the first column", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(
      <TeamIssues
        workspaceId="w1"
        team={{ ...team, defaultStatusId: "s2" }}
        isAdmin={false}
        layout="list"
        peek="NIW-1"
        onSearchChange={onSearchChange}
        onOpenIssue={() => {}}
        onLeave={vi.fn()}
      />,
      await seedPlanning(),
    );
    await openRowMenuFor("i2");
    await user.click(screen.getByRole("menuitem", { name: "Create sub-issue" }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: /^Status:/ })).toHaveAccessibleName(
      "Status: Done",
    );
    await user.type(within(dialog).getByLabelText("Title"), "Child");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect((engine.write.mock.calls[0]![0] as { args: { statusId?: string } }).args.statusId).toBe(
      "s2",
    );
  });

  it("opens Create sub-issue with the parent and sends parentIssueId, then resets for a normal issue", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("list"), await seedPlanning());
    await openRowMenuFor("i2");
    await user.click(screen.getByRole("menuitem", { name: "Create sub-issue" }));

    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByText("Sub-issue of NIW-2")).toBeVisible();
    expect(within(dialog).getByText("Sign out")).toBeVisible();
    await waitFor(() => expect(within(dialog).getByLabelText("Title")).toHaveFocus());
    await user.type(within(dialog).getByLabelText("Title"), "Child of sign out");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const created = engine.write.mock.calls[0]![0] as {
      fn: string;
      args: Record<string, unknown>;
      optimistic: { data: Record<string, unknown> };
    };
    expect(created.fn).toBe("issues:createIssue");
    expect(created.args).toMatchObject({ parentIssueId: "i2" });
    expect(created.optimistic.data).toMatchObject({ parentIssueId: "i2" });

    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    const secondDialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(secondDialog).queryByText(/Sub-issue of/)).not.toBeInTheDocument();
    await user.type(within(secondDialog).getByLabelText("Title"), "Normal issue");
    await user.click(within(secondDialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));
    const normal = engine.write.mock.calls[1]![0] as { args: Record<string, unknown> };
    expect(normal.args).not.toHaveProperty("parentIssueId");
  });

  it("clears the parent when a sub-issue dialog is closed without creating", async () => {
    const user = userEvent.setup();
    renderInSync(screenOf("list"), await seedPlanning());
    await openRowMenuFor("i2");
    await user.click(screen.getByRole("menuitem", { name: "Create sub-issue" }));
    await screen.findByRole("dialog", { name: /New issue/ });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(await screen.findByRole("button", { name: /new issue/i }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).queryByText(/Sub-issue of/)).not.toBeInTheDocument();
  });

  it("disables Create sub-issue for an unsynced parent with the syncing reason", async () => {
    renderInSync(screenOf("list"), await seedPlanning());
    await openRowMenu("Unsynced one");
    const entry = screen.getByRole("menuitem", { name: "Create sub-issue" });
    expect(entry).toHaveAttribute("aria-disabled", "true");
    expect(entry).toHaveAccessibleDescription("This issue is still syncing. Try again shortly.");
  });
});

describe("issue property failures on the web", () => {
  it("shows a failed property save in a toast", async () => {
    const user = userEvent.setup();
    const { engine } = renderInSync(screenOf("list"), await seedProperties());
    vi.mocked(engine.write).mockRejectedValueOnce(new Error("disk full"));
    await openRowMenu();
    await openSubmenu(user, "Priority");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Something went wrong. Try again."),
    );
  });
});

describe("issue status order on the web", () => {
  const reversed = async () => {
    const store = await seedProperties();
    await store.applyBatch({
      upserts: [
        row("statuses", "s1", TEAM_SCOPE, {
          teamId: TEAM_ID,
          name: "Todo",
          category: "unstarted",
          position: 1,
        }),
        row("statuses", "s2", TEAM_SCOPE, {
          teamId: TEAM_ID,
          name: "Done",
          category: "completed",
          position: 0,
        }),
      ],
      deletes: [],
    });
    return store;
  };

  it("sorts the ticket menu by position when the replica stores rows out of order", async () => {
    const user = userEvent.setup();
    renderInSync(screenOf("list"), await reversed());
    await openRowMenu();
    await openSubmenu(user, "Status");
    expect(
      (await screen.findAllByRole("menuitemradio")).map(
        (item) => item.getAttribute("aria-label") ?? item.textContent,
      ),
    ).toEqual(["Done", "Todo"]);
  });

  it("sorts the bulk bar picker by position when the replica stores rows out of order", async () => {
    const user = userEvent.setup();
    renderInSync(screenOf("list"), await reversed());
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select NIW-2" }));
    await user.click(await screen.findByRole("button", { name: /^Status:/ }));
    expect(
      (await screen.findAllByRole("menuitemradio")).map(
        (item) => item.getAttribute("aria-label") ?? item.textContent,
      ),
    ).toEqual(["Done", "Todo"]);
  });
});

describe("issue label checks on the web", () => {
  it("keeps an unlisted label and both quick toggles while the first save waits", async () => {
    const user = userEvent.setup();
    const store = await seedProperties();
    const { engine } = renderInSync(screenOf("list"), store);
    vi.mocked(engine.write).mockImplementationOnce(() => new Promise(() => {}));
    await openRowMenu();
    await openSubmenu(user, "Labels");
    const docs = await screen.findByRole("menuitemcheckbox", { name: "Docs" });
    expect(docs).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemcheckbox", { name: "Bug" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(docs);
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Bug" }));
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(2));

    const patchOf = (call: number) =>
      (engine.write.mock.calls[call]![0] as { args: { patch: Record<string, unknown> } }).args
        .patch;
    expect(patchOf(0)).toEqual({ labelIds: ["l9", "l2"] });
    expect(patchOf(1)).toEqual({ labelIds: ["l9", "l1", "l2"] });
  });
});
