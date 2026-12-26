import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
const workspaceQuery = vi.hoisted(() => ({ me: { memberId: "m1" }, branchNameTemplate: null }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data: options.queryKey[1] === "workspaces:getWorkspace" ? workspaceQuery : undefined,
    error: null,
    isFetching: false,
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn(async () => undefined) };
});
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => true }));

import { TeamIssues } from "../team-issues";

const issue = (number: number, extra: Record<string, unknown> = {}) =>
  issueRow(`i${number}`, number, {
    title: `Task ${number}`,
    sortKey: `a${String(number).padStart(3, "0")}`,
    ...extra,
  });

const onSearchChange = vi.fn();

async function open(
  issues: ReturnType<typeof issue>[],
  { layout = "list", peek }: { layout?: "list" | "board"; peek?: string } = {},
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
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 2 },
  });
  const view = renderInSync(
    <TeamIssues
      workspaceId="w1"
      team={team}
      isAdmin={false}
      layout={layout}
      peek={peek}
      onSearchChange={onSearchChange}
      onLeave={() => {}}
    />,
    store,
  );
  view.engine.write.mockImplementation(async (item: { optimisticRows: never[] }) => {
    await store.applyBatch({ upserts: item.optimisticRows, deletes: [] });
    await view.emit();
  });
  if (layout === "list") await screen.findByRole("button", { name: "Task 1" });
  else await screen.findByText("Task 1");
  await act(async () => {});
  return { ...view, store };
}

const checkbox = (number: number) => screen.getByRole("checkbox", { name: `Select NIW-${number}` });
const bar = () => screen.queryByRole("toolbar", { name: "Selected issues" });
const selected = () =>
  screen
    .queryAllByRole("checkbox", { checked: true })
    .map((box) => box.getAttribute("aria-label")!.replace("Select NIW-", ""))
    .sort();
const writesOf = (engine: { write: ReturnType<typeof vi.fn> }) =>
  engine.write.mock.calls.map((call) => call[0] as { fn: string; args: Record<string, unknown> });

beforeEach(() => {
  onSearchChange.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("selecting on the web list", () => {
  it("selects a range with Shift+click across status groups, in the order shown", async () => {
    await open([issue(1), issue(2), issue(3, { statusId: "s2" }), issue(4, { statusId: "s2" })]);

    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      "Select NIW-3",
      "Select NIW-4",
      "Select NIW-1",
      "Select NIW-2",
    ]);
    fireEvent.click(checkbox(4));
    fireEvent.click(screen.getByText("Task 1"), { shiftKey: true });

    expect(selected()).toEqual(["1", "4"]);
    expect(within(bar()!).getByRole("status")).toHaveTextContent("2 selected");
    expect(onSearchChange).not.toHaveBeenCalled();
  });

  it("toggles the focused row with X and selects every row with Ctrl+A, but not from a field", async () => {
    await open([issue(1), issue(2), issue(3)]);
    const user = userEvent.setup();

    await user.click(screen.getByRole("textbox", { name: "Search issues" }));
    await user.keyboard("x{Control>}a{/Control}");
    await user.clear(screen.getByRole("textbox", { name: "Search issues" }));
    expect(bar()).not.toBeInTheDocument();
    act(() => screen.getByRole("textbox", { name: "Search issues" }).blur());

    act(() => screen.getByRole("button", { name: "Task 2" }).focus());
    await user.keyboard("x");
    expect(selected()).toEqual(["2"]);

    await user.keyboard("{Control>}a{/Control}");
    expect(selected()).toEqual(["1", "2", "3"]);
  });

  it("clears the selection with Escape before it closes the peek", async () => {
    await open([issue(1), issue(2)], { peek: "NIW-1" });
    const user = userEvent.setup();

    fireEvent.click(checkbox(2));
    act(() => checkbox(2).focus());
    await user.keyboard("{Escape}");
    expect(bar()).not.toBeInTheDocument();
    expect(onSearchChange).not.toHaveBeenCalled();

    await user.keyboard("{Escape}");
    expect(onSearchChange).toHaveBeenCalledWith({ peek: undefined });
  });

  it("drops an issue that leaves the view from the selection", async () => {
    const { store, emit } = await open([issue(1), issue(2)]);
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));

    await act(async () => {
      await store.applyBatch({ upserts: [issue(2, { archivedAt: 9 })], deletes: [] });
      await emit();
    });

    expect(selected()).toEqual(["1"]);
    expect(within(bar()!).getByRole("status")).toHaveTextContent("1 selected");
  });

  it("is off in Draft mode, with the reason", async () => {
    await open([issue(1)]);
    const user = userEvent.setup();
    fireEvent.click(checkbox(1));

    await user.click(screen.getByRole("switch", { name: "My drafts" }));

    expect(bar()).not.toBeInTheDocument();
    expect(checkbox(1)).toHaveAttribute("aria-disabled", "true");
    expect(checkbox(1)).toHaveAttribute(
      "title",
      "Bulk edits are live. Turn off Draft mode to select issues.",
    );
  });
});

describe("the bulk bar on the web", () => {
  it("shows a shared value, or Mixed", async () => {
    await open([issue(1, { priority: 2 }), issue(2, { priority: 2, statusId: "s2" })]);
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));

    const toolbar = bar()!;
    expect(within(toolbar).getByRole("button", { name: "Status: Mixed" })).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Priority: High" })).toBeInTheDocument();
    expect(
      within(toolbar).getByRole("button", { name: "Assignee: Unassigned" }),
    ).toBeInTheDocument();
    expect(within(toolbar).getByRole("button", { name: "Labels: None" })).toBeInTheDocument();
  });

  it("writes one change for the whole selection, with no Undo", async () => {
    const { engine } = await open([issue(1), issue(2)]);
    const user = userEvent.setup();
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));

    await user.click(screen.getByRole("button", { name: "Priority: No priority" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Urgent" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writesOf(engine)[0]).toMatchObject({
      fn: "issues:updateIssues",
      args: { issueIds: ["i1", "i2"], patch: { priority: 1 } },
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(selected()).toEqual(["1", "2"]);
  });

  it.each([
    ["Delete", "issues:deleteIssues", "2 issues moved to Trash"],
    ["Archive", "issues:archiveIssues", "2 issues archived"],
  ])("%s takes one toast whose Undo restores all of them", async (button, fn, message) => {
    const { engine } = await open([issue(1), issue(2), issue(3)]);
    const user = userEvent.setup();
    fireEvent.click(checkbox(1));
    fireEvent.click(checkbox(2));

    await user.click(within(bar()!).getByRole("button", { name: button }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(toastSuccess.mock.calls[0]![0]).toBe(message);
    expect(screen.queryByText("Task 1")).not.toBeInTheDocument();
    expect(bar()).not.toBeInTheDocument();

    await act(async () => toastSuccess.mock.calls[0]![1].action.onClick());

    expect(await screen.findByText("Task 1")).toBeInTheDocument();
    expect(screen.getByText("Task 2")).toBeInTheDocument();
    expect(writesOf(engine).map((write) => write.fn)).toEqual([fn, "issues:restoreIssues"]);
    expect(writesOf(engine)[1]!.args.issueIds).toEqual(["i1", "i2"]);
  });

  it("confirms before it deletes more than 10 issues", async () => {
    const { engine } = await open(Array.from({ length: 11 }, (_, index) => issue(index + 1)));
    const user = userEvent.setup();
    await user.keyboard("{Control>}a{/Control}");

    await user.click(within(bar()!).getByRole("button", { name: "Delete" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete 11 issues?");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(engine.write).not.toHaveBeenCalled();

    await user.click(within(bar()!).getByRole("button", { name: "Delete" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }),
    );
    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writesOf(engine)[0]!.args.issueIds).toHaveLength(11);
  });
});

describe.each(["list", "board"] as const)("right-click on the web %s", (layout) => {
  const select = (number: number) => {
    if (layout === "list") fireEvent.click(checkbox(number));
    else fireEvent.click(screen.getByText(`Task ${number}`), { ctrlKey: true });
  };

  it("acts on the whole selection from a selected issue, and on one from another", async () => {
    const { engine } = await open([issue(1), issue(2), issue(3)], { layout });
    const user = userEvent.setup();
    select(1);
    select(2);
    expect(within(bar()!).getByRole("status")).toHaveTextContent("2 selected");

    fireEvent.contextMenu(screen.getByText("Task 3"));
    expect(await screen.findByRole("menuitem", { name: "Delete issue" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(bar()!).getByRole("status")).toHaveTextContent("2 selected");

    fireEvent.contextMenu(screen.getByText("Task 2"));
    await user.click(await screen.findByRole("menuitem", { name: "Delete 2 issues" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    expect(writesOf(engine)[0]).toMatchObject({
      fn: "issues:deleteIssues",
      args: { issueIds: ["i1", "i2"] },
    });
  });
});
