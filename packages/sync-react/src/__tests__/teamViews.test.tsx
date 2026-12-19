import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  AGENT_LEASES_EMPTY,
  SyncContextProvider,
  useTeamViews,
  viewRows,
  type BoardItem,
  type StatusRow,
  type TeamViewsState,
} from "../index";

const TEAM = "T";
const STATUSES: StatusRow[] = [
  { id: "s1", name: "Todo", category: "unstarted", position: 1 },
  { id: "s2", name: "Done", category: "completed", position: 2 },
];
const NAMES = { statuses: STATUSES, members: [], projects: [] };

const item = (id: string, over: Partial<BoardItem> = {}): BoardItem => ({
  id,
  issueKey: `RMK-${id}`,
  unsynced: false,
  title: `Issue ${id}`,
  statusId: "s1",
  statusName: "Todo",
  statusCategory: "unstarted",
  specReview: false,
  priority: 0,
  labels: [],
  assigneeName: null,
  project: null,
  parentName: null,
  subIssues: null,
  draft: false,
  edited: false,
  clickable: true,
  sortKey: id,
  labelIds: [],
  assigneeMemberId: null,
  projectId: null,
  dueDate: null,
  startDate: null,
  ...over,
});

const CTX = {
  today: "2026-12-12",
  weekStartsOn: 1,
  statusCategoryById: new Map(STATUSES.map((status) => [status.id, status.category])),
};

const stateOf = (over: Partial<TeamViewsState> & Pick<TeamViewsState, "filters">) =>
  ({
    display: { layout: "list", groupBy: "status", orderBy: "manual" },
    newer: false,
    evalState: { ready: true, ctx: CTX },
    ...over,
  }) as Pick<TeamViewsState, "filters" | "display" | "newer" | "evalState">;

const idsOf = (rows: ReturnType<typeof viewRows>) =>
  rows.status === "ready" ? rows.groups.flatMap((group) => group.items.map((i) => i.id)) : null;

describe("viewRows", () => {
  it("filters, groups and counts the rows of a view", () => {
    const rows = viewRows(
      [item("1"), item("2", { statusId: "s2", statusName: "Done", statusCategory: "completed" })],
      stateOf({ filters: { v: 1, teams: [TEAM], statusCategory: ["unstarted"] } }),
      TEAM,
      NAMES,
    );
    expect(idsOf(rows)).toEqual(["1"]);
    expect(rows).toMatchObject({ status: "ready", count: 1 });
  });

  it("shows no rows for a view made by a newer version", () => {
    const rows = viewRows(
      [item("1")],
      stateOf({ filters: { v: 1, teams: [TEAM] }, newer: true }),
      TEAM,
      NAMES,
    );
    expect(idsOf(rows)).toEqual([]);
  });

  it("keeps a private draft create only while the filters name at most the team", () => {
    const draft = item("d", { draft: true, issueKey: null });
    const open = viewRows(
      [draft, item("1")],
      stateOf({ filters: { v: 1, teams: [TEAM] } }),
      TEAM,
      NAMES,
    );
    expect(idsOf(open)).toEqual(expect.arrayContaining(["d", "1"]));
    const narrowed = viewRows(
      [draft, item("1")],
      stateOf({ filters: { v: 1, teams: [TEAM], priority: [0] } }),
      TEAM,
      NAMES,
    );
    expect(idsOf(narrowed)).toEqual(["1"]);
  });

  it("waits for the member's scope before it reads a filter on me", () => {
    const rows = viewRows(
      [item("1")],
      stateOf({
        filters: { v: 1, teams: [TEAM], assignee: ["me"] },
        evalState: { ready: false, ctx: CTX },
      } as never),
      TEAM,
      NAMES,
    );
    expect(rows).toEqual({ status: "syncing" });
  });
});

function harness(views: { id: string; data?: Record<string, unknown> }[] = []) {
  const store = new MemoryLocalStore();
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    write: vi.fn(async () => {}),
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const row = (
    table: string,
    id: string,
    scopeKey: string,
    data: Record<string, unknown>,
  ): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, ...data } });
  const scopes = ["ws", "user:M", `team:${TEAM}`];
  const seed = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({
      upserts: [
        row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
        row("memberPrefs", "M", "user:M", { memberId: "M" }),
        ...views.map((view) =>
          row("views", view.id, "user:M", {
            name: `View ${view.id}`,
            filters: { v: 1, teams: [TEAM], priority: [1] },
            display: { layout: "list", groupBy: "priority", orderBy: "manual" },
            ...view.data,
          }),
        ),
        ...scopes.map((scope) => row("syncSchema", scope, scope, { tables: ["views"] })),
      ],
      deletes: [],
    });
    for (const scope of scopes) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { engine, seed, wrapper };
}

const input = (view: string | undefined, onSelect = vi.fn()) => ({
  team: { teamId: TEAM },
  statuses: STATUSES,
  labels: [],
  members: [],
  projects: [],
  view,
  onSelect,
});

describe("useTeamViews", () => {
  it("resolves the selection from the view id, falling back to All issues", async () => {
    const { seed, wrapper } = harness([{ id: "mine" }, { id: "gone", data: { archivedAt: 5 } }]);
    await seed();
    const mine = renderHook(() => useTeamViews(input("mine")), { wrapper });
    await waitFor(() =>
      expect(mine.result.current.selection).toEqual({ kind: "view", id: "mine" }),
    );
    expect(mine.result.current.filters).toMatchObject({ priority: [1] });
    expect(mine.result.current.display.groupBy).toBe("priority");

    for (const unknown of ["never-existed", "gone", undefined]) {
      const fallback = renderHook(() => useTeamViews(input(unknown)), { wrapper });
      await waitFor(() => expect(fallback.result.current.switcher.ready).toBe(true));
      expect(fallback.result.current.selection).toEqual({ kind: "preset", id: "all-issues" });
    }
  });

  it("flags a view made by a newer version", async () => {
    const { seed, wrapper } = harness([{ id: "future", data: { filters: { v: 2 } } }]);
    await seed();
    const { result } = renderHook(() => useTeamViews(input("future")), { wrapper });
    await waitFor(() => expect(result.current.newer).toBe(true));
    expect(result.current.switcher.canSave).toBe(false);
  });

  it("offers Save as view only while the bar's draft differs, and resets it on another selection", async () => {
    const { seed, wrapper } = harness([{ id: "mine" }]);
    await seed();
    let view: string | undefined = "all-issues";
    const { result, rerender } = renderHook(() => useTeamViews(input(view)), { wrapper });
    await waitFor(() => expect(result.current.switcher.ready).toBe(true));
    expect(result.current.switcher.canSave).toBe(false);

    act(() => result.current.filterMenu.onChange("priority", ["1"]));
    expect(result.current.filters).toMatchObject({ priority: [1] });
    expect(result.current.switcher.canSave).toBe(true);

    view = "mine";
    rerender();
    await waitFor(() => expect(result.current.selection.id).toBe("mine"));
    expect(result.current.switcher.canSave).toBe(false);

    act(() => result.current.filterMenu.onClear());
    expect(result.current.filters).toEqual({ v: 1, teams: [TEAM] });
    // A saved view cannot be saved as an empty bar: that is All issues.
    expect(result.current.switcher.canSave).toBe(false);
  });

  it("drops unsaved edits when the member picks a view, even the one they were on", async () => {
    const { seed, wrapper } = harness([{ id: "mine" }]);
    await seed();
    const onSelect = vi.fn();
    const { result } = renderHook(() => useTeamViews(input("all-issues", onSelect)), { wrapper });
    await waitFor(() => expect(result.current.switcher.ready).toBe(true));
    act(() => result.current.filterMenu.onChange("priority", ["1"]));
    expect(result.current.switcher.canSave).toBe(true);
    act(() => result.current.switcher.onSelect("all-issues"));
    expect(onSelect).toHaveBeenCalledWith("all-issues");
    expect(result.current.filters).toEqual({ v: 1, teams: [TEAM] });
    expect(result.current.switcher.canSave).toBe(false);
  });

  it("saves the draft with the selection's display and selects the new view", async () => {
    const { seed, wrapper, engine } = harness();
    await seed();
    const onSelect = vi.fn();
    const { result } = renderHook(() => useTeamViews(input("all-issues", onSelect)), { wrapper });
    await waitFor(() => expect(result.current.switcher.ready).toBe(true));
    act(() => result.current.filterMenu.onChange("priority", ["1"]));

    await act(() => result.current.switcher.onSave("Urgent"));

    expect(engine.write).toHaveBeenCalledTimes(1);
    expect(vi.mocked(engine.write).mock.calls[0]![0]).toMatchObject({
      fn: "views:createView",
      scopeKey: "user:M",
      args: { name: "Urgent", filters: { v: 1, teams: [TEAM], priority: [1] } },
    });
    expect(onSelect).toHaveBeenCalledWith(expect.any(String));
  });

  it("goes back to All issues after archiving the selected view", async () => {
    const { seed, wrapper } = harness([{ id: "mine" }]);
    await seed();
    const onSelect = vi.fn();
    const { result } = renderHook(() => useTeamViews(input("mine", onSelect)), { wrapper });
    await waitFor(() => expect(result.current.selection.id).toBe("mine"));
    await act(() => result.current.switcher.onArchive("mine"));
    expect(onSelect).toHaveBeenCalledWith("all-issues");
  });
});

describe("AGENT_LEASES_EMPTY", () => {
  it("is the agreed copy", () => {
    expect(AGENT_LEASES_EMPTY).toBe("No issue is held by an agent right now.");
  });
});
