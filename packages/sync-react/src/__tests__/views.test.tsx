import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, useViewActions, useViewEvalContext, useViews } from "../index";

const FILTERS = { v: 1, teams: ["T"], priority: [1] };
const DISPLAY = { layout: "list", groupBy: "priority", orderBy: "manual" };

type Seed = {
  scopes?: string[];
  ready?: string[];
  views?: { id: string; scopeKey: string; data?: Record<string, unknown> }[];
  prefs?: Record<string, unknown>;
  leases?: Record<string, unknown>[];
};

function harness(seed: Seed = {}) {
  const store = new MemoryLocalStore();
  const writes: { fn: string; args: Record<string, unknown>; scopeKey: string }[] = [];
  let opCounter = 0;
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
    write: async (input: {
      fn: string;
      args: Record<string, unknown>;
      scopeKey: string;
      operationId?: string;
      optimistic?: LocalRow;
    }) => {
      opCounter += 1;
      const operationId = input.operationId ?? `op-${opCounter}`;
      writes.push({ fn: input.fn, args: { ...input.args, operationId }, scopeKey: input.scopeKey });
      await store.enqueue(
        {
          operationId,
          fn: input.fn,
          args: { ...input.args, operationId },
          scopeKey: input.scopeKey,
          createdAt: 0,
          attempts: 0,
        },
        input.optimistic,
      );
      listeners.forEach((listener) => listener());
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const scopes = seed.scopes ?? ["ws", "user:M", "team:T"];
  const ready = seed.ready ?? scopes;
  const row = (
    table: string,
    id: string,
    scopeKey: string,
    data: Record<string, unknown>,
  ): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, ...data } });
  const upserts: LocalRow[] = [
    row("workspaces", "W", "ws", { issuePrefix: "RMK", timezone: "UTC" }),
    ...(seed.prefs === undefined
      ? []
      : [row("memberPrefs", "M", "user:M", { memberId: "M", ...seed.prefs })]),
    ...(seed.views ?? []).map((view) =>
      row("views", view.id, view.scopeKey, {
        name: view.id,
        filters: FILTERS,
        display: DISPLAY,
        ...view.data,
      }),
    ),
    ...(seed.leases ?? []).map((data) =>
      row("issueLeases", `lease-${String(data.issueId)}`, "team:T", data),
    ),
    ...scopes.map((scope) => row("syncSchema", scope, scope, { tables: ["views"] })),
  ];
  const seedStore = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({ upserts, deletes: [] });
    for (const scope of ready) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  return { store, writes, wrapper, seedStore };
}

describe("useViews", () => {
  it("lists the member's private views and the team's, newest filters parsed", async () => {
    const { wrapper, seedStore } = harness({
      views: [
        { id: "mine", scopeKey: "user:M" },
        { id: "shared", scopeKey: "team:T", data: { teamId: "T" } },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useViews("T"), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.views.map((view) => view.id).sort()).toEqual(["mine", "shared"]);
    expect(result.current.views.find((view) => view.id === "mine")).toMatchObject({
      state: "ok",
      filters: FILTERS,
      display: DISPLAY,
    });
  });

  it("hides archived views and views of another team or named for another team", async () => {
    const { wrapper, seedStore } = harness({
      views: [
        { id: "gone", scopeKey: "user:M", data: { archivedAt: 5 } },
        { id: "other-team", scopeKey: "user:M", data: { filters: { v: 1, teams: ["U"] } } },
        { id: "no-team", scopeKey: "user:M", data: { filters: { v: 1, assignee: ["me"] } } },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useViews("T"), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.views.map((view) => view.id)).toEqual(["no-team"]);
  });

  it("marks a view made by a newer version and lists it with no filters (AC6)", async () => {
    const { wrapper, seedStore } = harness({
      views: [{ id: "future", scopeKey: "user:M", data: { filters: { v: 2, anything: true } } }],
    });
    await seedStore();
    const { result } = renderHook(() => useViews("T"), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.views).toHaveLength(1);
    expect(result.current.views[0]).toMatchObject({ id: "future", state: "newer", filters: null });
  });

  it("drops a view whose stored data this build cannot read at all", async () => {
    const { wrapper, seedStore } = harness({
      views: [{ id: "broken", scopeKey: "user:M", data: { filters: { v: 1, priority: ["x"] } } }],
    });
    await seedStore();
    const { result } = renderHook(() => useViews("T"), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.views).toEqual([]);
  });

  it("is not ready before the user scope has a cursor", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useViews("T"), { wrapper });
    await act(async () => {});
    expect(result.current.ready).toBe(false);
  });
});

describe("useViewActions", () => {
  it("creates a private view with a client id, one write, no team", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    let id = "";
    await act(async () => {
      id = await result.current.createView({
        name: "  Urgent bugs  ",
        filters: { v: 1, teams: ["T"], priority: [1] },
        display: { layout: "list", groupBy: "none", orderBy: "manual" },
      });
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ fn: "views:createView", scopeKey: "user:M" });
    expect(writes[0]?.args).toMatchObject({
      workspaceId: "W",
      viewId: id,
      scopeKey: "user:M",
      name: "Urgent bugs",
    });
    const stored = await store.getRow("views", id);
    expect(stored?.data).toMatchObject({ name: "Urgent bugs", scopeKey: "user:M" });
  });

  it("refuses a blank name and sends nothing", async () => {
    const { wrapper, seedStore, writes } = harness();
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(
      result.current.createView({ name: "   ", filters: { v: 1 }, display: DISPLAY as never }),
    ).rejects.toThrow(/name/i);
    expect(writes).toHaveLength(0);
  });

  it("refuses a name the server would reject and sends nothing", async () => {
    const { wrapper, seedStore, writes } = harness();
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(
      result.current.createView({
        name: "x".repeat(81),
        filters: { v: 1 },
        display: DISPLAY as never,
      }),
    ).rejects.toThrow(/80 characters/);
    expect(writes).toHaveLength(0);
  });

  it("renames and archives, each through the shared server function, with the row updated at once", async () => {
    const { wrapper, seedStore, writes, store } = harness({
      views: [{ id: "v1", scopeKey: "user:M" }],
    });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.renameView("v1", "Renamed");
    });
    expect(writes[0]).toMatchObject({ fn: "views:updateView", scopeKey: "user:M" });
    expect(writes[0]?.args).toMatchObject({ viewId: "v1", name: "Renamed" });
    expect((await store.getRow("views", "v1"))?.data.name).toBe("Renamed");
    await act(async () => {
      await result.current.archiveView("v1");
    });
    expect(writes[1]).toMatchObject({ fn: "views:archiveView" });
    expect((await store.getRow("views", "v1"))?.data.archivedAt).toEqual(expect.any(Number));
  });

  it("will not rename a view made by a newer version (AC6)", async () => {
    const { wrapper, seedStore, writes } = harness({
      views: [{ id: "future", scopeKey: "user:M", data: { filters: { v: 2 } } }],
    });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(result.current.renameView("future", "x")).rejects.toThrow(/newer version/);
    expect(writes).toHaveLength(0);
    // Archiving stays possible: it is how a member gets rid of it.
    await act(async () => {
      await result.current.archiveView("future");
    });
    expect(writes).toHaveLength(1);
  });

  it("creates a shared team view in the team scope with the team in its filters", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    let id = "";
    await act(async () => {
      id = await result.current.createView({
        name: "Team urgent",
        teamId: "T",
        filters: { v: 1, priority: [1] },
        display: { layout: "list", groupBy: "priority", orderBy: "manual" },
      });
    });
    expect(writes[0]).toMatchObject({ fn: "views:createView", scopeKey: "team:T" });
    expect(writes[0]?.args).toMatchObject({
      scopeKey: "team:T",
      filters: { v: 1, teams: ["T"], priority: [1] },
    });
    expect(await store.getRow("views", id)).toMatchObject({
      scopeKey: "team:T",
      data: { teamId: "T", filters: { v: 1, teams: ["T"], priority: [1] } },
    });
  });

  it("refuses to share a view with a team the member cannot write", async () => {
    const { wrapper, seedStore, writes } = harness({ scopes: ["ws", "user:M"] });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(
      result.current.createView({
        name: "Team urgent",
        teamId: "T",
        filters: { v: 1, teams: ["T"] },
        display: DISPLAY as never,
      }),
    ).rejects.toThrow(/team you can edit/);
    expect(writes).toHaveLength(0);
  });

  it("updates display settings and filters through views:updateView with an optimistic row", async () => {
    const { wrapper, seedStore, writes, store } = harness({
      views: [{ id: "mine", scopeKey: "user:M" }],
    });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    const display = { layout: "board", groupBy: "status", orderBy: "priority" } as const;
    await act(async () => {
      await result.current.updateView("mine", {
        display,
        filters: { v: 1, teams: ["T"], priority: [2] },
      });
    });
    expect(writes[0]).toMatchObject({ fn: "views:updateView", scopeKey: "user:M" });
    expect(writes[0]?.args).toMatchObject({ viewId: "mine", display });
    expect((await store.getRow("views", "mine"))?.data).toMatchObject({
      display,
      filters: { v: 1, teams: ["T"], priority: [2] },
    });
  });

  it("moves a view to a team scope with an optimistic scope update and back to personal", async () => {
    const { wrapper, seedStore, writes, store } = harness({
      views: [
        {
          id: "mine",
          scopeKey: "user:M",
          data: {
            createdBy: { kind: "member", id: "M" },
            filters: { v: 1, priority: [1] },
          },
        },
        {
          id: "shared",
          scopeKey: "team:T",
          data: {
            teamId: "T",
            createdBy: { kind: "member", id: "M" },
            filters: { v: 1, teams: ["T"] },
          },
        },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.moveView("mine", "team:T");
    });
    // The seed view had no `teams` filter: it is normalized before the move so the server accepts it.
    expect(writes.map((write) => write.fn)).toEqual(["views:updateView", "views:moveView"]);
    expect(writes[1]).toMatchObject({ fn: "views:moveView", scopeKey: "team:T" });
    expect(writes[1]?.args).toMatchObject({ viewId: "mine", toScopeKey: "team:T" });
    expect(await store.getRow("views", "mine")).toMatchObject({
      scopeKey: "team:T",
      data: { teamId: "T", filters: { v: 1, teams: ["T"] } },
    });

    const before = writes.length;
    await act(async () => {
      await result.current.moveView("shared", "user:M");
    });
    expect(writes.slice(before).map((write) => write.fn)).toEqual(["views:moveView"]);
    const moved = await store.getRow("views", "shared");
    expect(moved?.scopeKey).toBe("user:M");
    expect(moved?.data).not.toHaveProperty("teamId");
  });

  it("refuses to move a view the member did not create", async () => {
    const { wrapper, seedStore, writes } = harness({
      views: [
        {
          id: "other",
          scopeKey: "team:T",
          data: { teamId: "T", createdBy: { kind: "member", id: "O" } },
        },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useViewActions(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    await expect(result.current.moveView("other", "user:M")).rejects.toThrow(/creator/);
    expect(writes).toHaveLength(0);
  });
});

describe("useViewEvalContext", () => {
  it("resolves me from the user scope, the week start and today in the member's zone", async () => {
    const { wrapper, seedStore } = harness({ prefs: { weekStartsOn: 7, timezone: "Asia/Tokyo" } });
    await seedStore();
    const { result } = renderHook(
      () => useViewEvalContext("T", [{ id: "s1", category: "started" }]),
      { wrapper },
    );
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.ctx.memberId).toBe("M");
    expect(result.current.ctx.weekStartsOn).toBe(7);
    expect(result.current.ctx.statusCategoryById.get("s1")).toBe("started");
    expect(result.current.ctx.leasesByIssue.size).toBe(0);
  });

  it("has an empty lease map and does not throw before the lease table exists (AC23)", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore();
    const { result } = renderHook(() => useViewEvalContext("T", []), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.ctx.leasesByIssue.size).toBe(0);
  });

  it("builds the lease map from unexpired holders only", async () => {
    const future = Date.now() + 10 * 60_000;
    const { wrapper, seedStore } = harness({
      leases: [
        { issueId: "i1", holder: { agentName: "Claude", expiresAt: future } },
        { issueId: "i2", holder: { agentName: "Old", expiresAt: Date.now() - 1000 } },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useViewEvalContext("T", []), { wrapper });
    await waitFor(() => expect(result.current.ctx.leasesByIssue.size).toBe(1));
    expect(result.current.ctx.leasesByIssue.get("i1")?.agentName).toBe("Claude");
  });

  it("is not ready, and says so, until the user scope has a cursor", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useViewEvalContext("T", []), { wrapper });
    await act(async () => {});
    expect(result.current.ready).toBe(false);
    expect(result.current.ctx.memberId).toBeNull();
  });
});
