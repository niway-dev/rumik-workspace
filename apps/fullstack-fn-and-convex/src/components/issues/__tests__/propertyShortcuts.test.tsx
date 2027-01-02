import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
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
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "workspaces:getWorkspace"
        ? { me: { memberId: "m1" }, branchNameTemplate: null }
        : undefined,
    error: null,
    isFetching: false,
    refetch: async () => ({ data: undefined, isError: false }),
  }),
}));
vi.mock("convex/react", () => {
  const client = { connectionState: () => ({ isWebSocketConnected: true }), mutation: vi.fn() };
  return { useConvex: () => client, useMutation: () => vi.fn(async () => undefined) };
});
vi.mock("sonner", () => ({ toast: { success: toastSuccess, error: toastError } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => true }));

import { TeamIssues } from "../team-issues";

async function seed() {
  const store = new MemoryLocalStore();
  await seedWarmTeam(store, [
    issueRow("i1", 1, { title: "Sign in", sortKey: "a0" }),
    issueRow("i2", 2, { title: "Sign out", sortKey: "a1", priority: 2 }),
  ]);
  await store.applyBatch({
    upserts: [
      row("statuses", "s2", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "In Progress",
        category: "started",
        position: 1,
      }),
      row("members", "m1", "ws", { displayName: "Ada Lovelace", status: "active" }),
    ],
    deletes: [],
  });
  return store;
}

async function open({ layout = "list", peek }: { layout?: "list" | "board"; peek?: string } = {}) {
  const store = await seed();
  const view = renderInSync(
    <TeamIssues
      workspaceId="w1"
      team={team}
      isAdmin={false}
      layout={layout}
      peek={peek}
      onSearchChange={vi.fn()}
      onLeave={vi.fn()}
    />,
    store,
  );
  view.engine.write.mockImplementation(async (item: { optimisticRows?: never[] }) => {
    await store.applyBatch({ upserts: item.optimisticRows ?? [], deletes: [] });
    await view.emit();
  });
  if (layout === "list") await screen.findByRole("button", { name: "Sign in" });
  else await screen.findByText("Sign in");
  return { ...view, store };
}

const title = (name: string) => screen.getByRole("button", { name });
const focus = (el: HTMLElement) => act(() => el.focus());
const writesOf = (engine: { write: ReturnType<typeof vi.fn> }) =>
  engine.write.mock.calls.map((call) => call[0] as { fn: string; args: Record<string, unknown> });

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("issue property shortcuts on the web", () => {
  it("changes Status from a focused list row, moves the row, and returns focus to it", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    focus(title("Sign in"));
    await user.keyboard("s");
    const menu = await screen.findByRole("menu", { name: "Status" });
    expect(within(menu).getByRole("menuitemradio", { name: "Todo" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("menuitemradio", { name: "In Progress" }));

    await waitFor(() => expect(writesOf(engine)).toHaveLength(1));
    expect(writesOf(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { statusId: "s2" } },
    });
    await waitFor(() =>
      expect(document.querySelector('[data-issue-row="i1"] [data-issue-title]')).toHaveFocus(),
    );
  });

  it("changes Priority and Assignee from focused rows with P and A", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    focus(title("Sign out"));
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    await user.click(screen.getByRole("menuitemradio", { name: "Urgent" }));
    await waitFor(() => expect(writesOf(engine)).toHaveLength(1));
    expect(writesOf(engine)[0]!.args.patch).toEqual({ priority: 1 });

    focus(title("Sign out"));
    await user.keyboard("a");
    await screen.findByRole("menu", { name: "Assignee" });
    await user.click(screen.getByRole("menuitemradio", { name: "Ada Lovelace" }));
    await waitFor(() => expect(writesOf(engine)).toHaveLength(2));
    expect(writesOf(engine)[1]!.args.patch).toEqual({ assigneeMemberId: "m1" });
  });

  it("moves Status with S on a focused board card, keeping a rank", async () => {
    const user = userEvent.setup();
    const { engine } = await open({ layout: "board" });
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-board-card="i1"]');
      if (found === null) throw new Error("card not rendered");
      return found;
    });
    focus(card);
    await user.keyboard("s");
    await screen.findByRole("menu", { name: "Status" });
    await user.click(screen.getByRole("menuitemradio", { name: "In Progress" }));
    await waitFor(() => expect(writesOf(engine)).toHaveLength(1));
    expect(writesOf(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { statusId: "s2" } },
    });
    expect(typeof (writesOf(engine)[0]!.args.patch as { sortKey?: unknown }).sortKey).toBe(
      "string",
    );
  });

  it("applies the selection's bulk patch and anchors to the matching bulk control", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    focus(title("Sign in"));
    await user.keyboard("x");
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toBeInTheDocument();
    act(() => title("Sign in").blur());
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    await user.click(screen.getByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(writesOf(engine)).toHaveLength(1));
    expect(writesOf(engine)[0]).toMatchObject({
      fn: "issues:updateIssues",
      args: { issueIds: ["i1"], patch: { priority: 2 } },
    });

    // The closing menu hands focus back a moment later; wait, or it lands on the next menu.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /^Priority:/ })).toHaveFocus());
    act(() => (document.activeElement as HTMLElement).blur());
    await user.keyboard("s");
    const status = await screen.findByRole("menu", { name: "Status" });
    await waitFor(() => expect(status).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /^Status:/ })).toHaveFocus());
  });

  it("shows S, P and A hints in the ticket and bulk menus", async () => {
    const user = userEvent.setup();
    await open();
    fireEvent.contextMenu(title("Sign in"));
    const ticket = await screen.findByRole("menu", { name: "Issue actions" });
    expect(
      within(within(ticket).getByRole("menuitem", { name: "Status" })).getByText("S"),
    ).toBeInTheDocument();
    expect(
      within(within(ticket).getByRole("menuitem", { name: "Priority" })).getByText("P"),
    ).toBeInTheDocument();
    expect(
      within(within(ticket).getByRole("menuitem", { name: "Assignee" })).getByText("A"),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    focus(title("Sign in"));
    await user.keyboard("x");
    fireEvent.contextMenu(title("Sign in"));
    const bulk = await screen.findByRole("menu", { name: "Issue actions" });
    expect(
      within(within(bulk).getByRole("menuitem", { name: "Status" })).getByText("S"),
    ).toBeInTheDocument();
    expect(
      within(within(bulk).getByRole("menuitem", { name: "Priority" })).getByText("P"),
    ).toBeInTheDocument();
    expect(
      within(within(bulk).getByRole("menuitem", { name: "Assignee" })).getByText("A"),
    ).toBeInTheDocument();
  });

  it("does nothing while the peek is open", async () => {
    const user = userEvent.setup();
    await open({ peek: "NIW-1" });
    const rowTitle = await screen.findByRole("button", { name: "Sign in" });
    focus(rowTitle);
    await user.keyboard("s");
    expect(screen.queryByRole("menu", { name: "Status" })).toBeNull();
  });

  it("ignores keys while typing and G then S with a row focused, then opens on a plain S", async () => {
    const user = userEvent.setup();
    await open();
    const search = screen.getByRole("textbox", { name: "Search issues" });
    focus(search);
    await user.keyboard("spa");
    expect(screen.queryByRole("menu")).toBeNull();
    await user.clear(search);

    const rowTitle = title("Sign in");
    focus(rowTitle);
    await user.keyboard("g");
    await user.keyboard("s");
    expect(screen.queryByRole("menu", { name: "Status" })).toBeNull();

    await user.keyboard("s");
    expect(await screen.findByRole("menu", { name: "Status" })).toBeInTheDocument();
  });

  it("closes an open menu when Draft mode turns on and clears the selection", async () => {
    const user = userEvent.setup();
    await open();
    focus(title("Sign in"));
    await user.keyboard("x");
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toBeInTheDocument();
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    fireEvent.click(screen.getByRole("switch", { name: "My drafts" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.queryByRole("toolbar", { name: "Selected issues" })).toBeNull();
  });

  it("picks with the keyboard only: key, ArrowDown and Enter", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    focus(title("Sign out"));
    await user.keyboard("p");
    // A key sent before the menu takes focus is lost.
    const menu = await screen.findByRole("menu", { name: "Priority" });
    await waitFor(() => expect(menu).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    const active = document.activeElement;
    expect(active).toHaveAttribute("role", "menuitemradio");
    expect(active).toHaveTextContent("No priority");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(writesOf(engine)).toHaveLength(1));
    expect(writesOf(engine)[0]!.args.patch).toEqual({ priority: 0 });
  });

  it("keeps Mod+A as select all and does not open Assignee", async () => {
    const user = userEvent.setup();
    await open();
    focus(title("Sign in"));
    await user.keyboard("{Control>}a{/Control}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toHaveTextContent(
      "2 selected",
    );
  });
});
