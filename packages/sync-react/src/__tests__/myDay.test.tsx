import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, dayGroupHeading, useMemberPrefs, useMyDay } from "../index";

type Seed = {
  /** Scopes in the access state; default `ws`, `user:M`, `team:T`. */
  scopes?: string[];
  /** Scopes that have a cursor; default all of `scopes`. */
  ready?: string[];
  workspaceTimezone?: string;
  prefs?: Record<string, unknown> | null;
  issues?: Record<string, unknown>[];
  leases?: Record<string, unknown>[];
  noLeaseTable?: boolean;
};

function harness(seed: Seed = {}) {
  const store = new MemoryLocalStore();
  const writes: { fn: string; args: Record<string, unknown>; scopeKey: string }[] = [];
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
      operationId: string;
      optimistic?: LocalRow;
    }) => {
      writes.push({ fn: input.fn, args: input.args, scopeKey: input.scopeKey });
      await store.enqueue(
        {
          operationId: input.operationId,
          fn: input.fn,
          args: input.args,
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
    row("workspaces", "W", "ws", {
      issuePrefix: "RMK",
      timezone: seed.workspaceTimezone ?? "UTC",
    }),
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("members", "M", "ws", { displayName: "Me", status: "active" }),
    row("statuses", "s-todo", "team:T", { name: "Todo", category: "unstarted", position: 1 }),
    row("statuses", "s-doing", "team:T", { name: "In Progress", category: "started", position: 2 }),
    row("statuses", "s-done", "team:T", { name: "Done", category: "completed", position: 3 }),
    ...(seed.prefs === null || seed.prefs === undefined
      ? []
      : [row("memberPrefs", "M", "user:M", { memberId: "M", ...seed.prefs })]),
    ...(seed.issues ?? []).map((data) =>
      row("issues", String(data.id), "team:T", {
        teamId: "T",
        statusId: "s-todo",
        priority: 0,
        labelIds: [],
        title: "An issue",
        ...data,
      }),
    ),
    ...(seed.leases ?? []).map((data) =>
      row("issueLeases", `lease-${String(data.issueId)}`, "team:T", data),
    ),
    ...scopes.map((scope) =>
      row("syncSchema", scope, scope, {
        tables: ["issues", "memberPrefs", ...(seed.noLeaseTable === true ? [] : ["issueLeases"])],
      }),
    ),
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

// Wednesday 2026-12-09 15:00 UTC.
const NOW = Date.UTC(2026, 11, 9, 15, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

// The replica reads are promise-based: flushing microtasks settles them without real time.
async function settle() {
  for (let round = 0; round < 5; round += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

async function until(check: () => void) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      check();
      return;
    } catch {
      await settle();
    }
  }
  check();
}

const mine = (id: string, fields: Record<string, unknown> = {}) => ({
  id,
  assigneeMemberId: "M",
  number: Number(id.replace(/\D/g, "")) || 1,
  ...fields,
});

describe("useMyDay readiness (AC16)", () => {
  it("says syncing until the first access state arrives", async () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });

  it("says syncing while the user scope has no cursor, never an empty list", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });

  it("says syncing while the ws scope has no cursor", async () => {
    const { wrapper, seedStore } = harness({ ready: ["user:M", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });

  it("is ready with an empty list once both scopes are ready and nothing is due", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    expect(result.current.groups.every((group) => group.items.length === 0)).toBe(true);
  });
});

describe("useMyDay rows", () => {
  it("lists only my issues of warm teams, grouped, with keys, team and status names", async () => {
    const { wrapper, seedStore } = harness({
      issues: [
        mine("i1", { dueDate: "2026-12-08", title: "Late" }),
        mine("i2", { dueDate: "2026-12-09", statusId: "s-doing" }),
        mine("i3", { dueDate: "2026-12-10" }),
        mine("i4", { dueDate: "2026-12-09", statusId: "s-done" }),
        { id: "i5", assigneeMemberId: "someone", dueDate: "2026-12-09", number: 5 },
        mine("i6", { dueDate: "2026-12-09", archivedAt: 5 }),
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    const byGroup = Object.fromEntries(
      result.current.groups.map((group) => [group.id, group.items.map((item) => item.id)]),
    );
    expect(byGroup).toEqual({ overdue: ["i1"], today: ["i2"], tomorrow: ["i3"] });
    const first = result.current.groups[0]?.items[0];
    expect(first).toMatchObject({
      key: "RMK-1",
      title: "Late",
      teamKey: "WEB",
      statusName: "Todo",
      unsynced: false,
    });
  });

  it("shows an unsynced DRAFT issue assigned to me, with no key (AC19)", async () => {
    const { wrapper, seedStore } = harness({
      issues: [{ id: "i-new", assigneeMemberId: "M", dueDate: "2026-12-09" }],
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    const today = result.current.groups.find((group) => group.id === "today");
    expect(today?.items).toHaveLength(1);
    expect(today?.items[0]).toMatchObject({ id: "i-new", key: null, unsynced: true });
  });

  it("does not list a private draft: it lives in changesetOps, not issues (AC19)", async () => {
    const { wrapper, seedStore, store } = harness();
    await seedStore();
    await store.applyBatch({
      upserts: [
        {
          table: "changesetOps",
          id: "op1",
          scopeKey: "user:M",
          rev: 1,
          data: { opType: "create", patch: { assigneeMemberId: "M", dueDate: "2026-12-09" } },
        },
      ],
      deletes: [],
    });
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    expect(result.current.groups.flatMap((group) => group.items)).toEqual([]);
  });

  it("groups This week by day from today on the member's week start (AC18)", async () => {
    const { wrapper, seedStore } = harness({
      prefs: { weekStartsOn: 7 },
      issues: [mine("i1", { dueDate: "2026-12-10", statusId: "s-doing" })],
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("this-week"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    // Sunday start: the week of Wed 12-09 ends on Saturday 12-12.
    expect(result.current.groups.map((group) => group.id)).toEqual([
      "overdue",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "in-progress",
    ]);
    expect(result.current.weekStartsOn).toBe(7);
    expect(result.current.groups.find((group) => group.id === "2026-12-10")?.items).toHaveLength(1);
  });
});

describe("the viewer's zone (AC20)", () => {
  // 2026-12-10 04:30 UTC is still the 9th, 23:30, in Lima.
  const LIMA_LATE = Date.UTC(2026, 11, 10, 4, 30);

  it("uses the member's zone for today", async () => {
    vi.setSystemTime(LIMA_LATE);
    const { wrapper, seedStore } = harness({
      prefs: { timezone: "America/Lima" },
      workspaceTimezone: "Asia/Tokyo",
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    expect(result.current).toMatchObject({ today: "2026-12-09", zone: "America/Lima" });
    expect(result.current.zoneNotice).toBeNull();
  });

  it("falls back to the workspace zone when the stored zone is unknown here, and says so", async () => {
    vi.setSystemTime(LIMA_LATE);
    const { wrapper, seedStore } = harness({
      prefs: { timezone: "Mars/Olympus" },
      workspaceTimezone: "America/Lima",
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    expect(result.current).toMatchObject({ today: "2026-12-09", zone: "America/Lima" });
    expect(result.current.zoneNotice).toContain("Mars/Olympus");
  });

  it("falls back to UTC when the workspace zone is unknown too", async () => {
    vi.setSystemTime(LIMA_LATE);
    const { wrapper, seedStore } = harness({
      prefs: { timezone: "Mars/Olympus" },
      workspaceTimezone: "Mars/Phobos",
    });
    await seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    if (result.current.state !== "ready") throw new Error("not ready");
    expect(result.current).toMatchObject({ today: "2026-12-10", zone: "UTC" });
  });
});

describe("the clock (AC21)", () => {
  // 23:59:30 on 2026-12-09 in UTC; the issue is due that day.
  const BEFORE_MIDNIGHT = Date.UTC(2026, 11, 9, 23, 59, 30);

  async function renderDueToday() {
    vi.setSystemTime(BEFORE_MIDNIGHT);
    const h = harness({ issues: [mine("i1", { dueDate: "2026-12-09" })] });
    await h.seedStore();
    const hook = renderHook(() => useMyDay("today"), { wrapper: h.wrapper });
    await until(() => expect(hook.result.current.state).toBe("ready"));
    return hook;
  }

  const groupOf = (state: ReturnType<typeof useMyDay>, id: string) =>
    state.state === "ready" ? (state.groups.find((group) => group.id === id)?.items ?? []) : [];

  it("moves an issue due that day to Overdue within 60 seconds of local midnight", async () => {
    const { result } = await renderDueToday();
    expect(groupOf(result.current, "today")).toHaveLength(1);
    // The clock passes midnight; nothing in the data changed.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(groupOf(result.current, "overdue")).toHaveLength(1);
    expect(groupOf(result.current, "today")).toHaveLength(0);
  });

  it("moves it at once on visibilitychange after a sleep (fake timers do not run)", async () => {
    const { result } = await renderDueToday();
    // A laptop slept through midnight: the interval never fired, but the wall clock moved on.
    vi.setSystemTime(Date.UTC(2026, 11, 10, 7, 0, 0));
    expect(groupOf(result.current, "today")).toHaveLength(1);
    act(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(groupOf(result.current, "overdue")).toHaveLength(1);
  });

  it("also re-reads on window focus", async () => {
    const { result } = await renderDueToday();
    vi.setSystemTime(Date.UTC(2026, 11, 10, 7, 0, 0));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(groupOf(result.current, "overdue")).toHaveLength(1);
  });

  it("does not re-render when a minute passes and nothing changed", async () => {
    vi.setSystemTime(NOW);
    const h = harness({ issues: [mine("i1", { dueDate: "2026-12-09" })] });
    await h.seedStore();
    let renders = 0;
    const hook = renderHook(
      () => {
        renders += 1;
        return useMyDay("today");
      },
      { wrapper: h.wrapper },
    );
    await until(() => expect(hook.result.current.state).toBe("ready"));
    const before = renders;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(renders).toBe(before);
  });
});

describe("leases (AC22, AC23)", () => {
  const withLease = (expiresAt: number) =>
    harness({
      issues: [mine("i1", { dueDate: "2026-12-09" })],
      leases: [{ issueId: "i1", holder: { agentName: "builder", expiresAt } }],
    });

  const leaseOf = (state: ReturnType<typeof useMyDay>) =>
    state.state === "ready" ? state.groups.flatMap((g) => g.items)[0]?.lease : undefined;

  it("keeps the lease until expiresAt and hides it once it ends", async () => {
    const h = withLease(NOW + 14 * 60_000);
    await h.seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper: h.wrapper });
    await until(() =>
      expect(leaseOf(result.current)).toEqual({
        agentName: "builder",
        expiresAt: NOW + 14 * 60_000,
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(leaseOf(result.current)).toEqual({
      agentName: "builder",
      expiresAt: NOW + 14 * 60_000,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000);
    });
    expect(leaseOf(result.current)).toBeNull();
  });

  it("shows nothing for an issue without a holder, and for an expired one", async () => {
    const h = harness({
      issues: [mine("i1", { dueDate: "2026-12-09" })],
      leases: [
        { issueId: "i1", holder: { agentName: "old", expiresAt: NOW - 1 } },
        { issueId: "i2" },
      ],
    });
    await h.seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper: h.wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(leaseOf(result.current)).toBeNull();
  });

  it("before 8a the table does not exist: the lease map is empty and nothing throws (AC23)", async () => {
    const h = harness({ noLeaseTable: true, issues: [mine("i1", { dueDate: "2026-12-09" })] });
    await h.seedStore();
    const { result } = renderHook(() => useMyDay("today"), { wrapper: h.wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(leaseOf(result.current)).toBeNull();
    if (result.current.state === "ready") expect(result.current.leaseCount).toBe(0);
  });
});

describe("useMemberPrefs (AC26)", () => {
  it("reports the stored zone and week start and the effective zone", async () => {
    const { wrapper, seedStore } = harness({
      prefs: { timezone: "America/Lima", weekStartsOn: 7 },
      workspaceTimezone: "Asia/Tokyo",
    });
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await until(() => expect(result.current.ready).toBe(true));
    expect(result.current).toMatchObject({
      timezone: "America/Lima",
      weekStartsOn: 7,
      workspaceTimezone: "Asia/Tokyo",
      effectiveZone: "America/Lima",
      zoneNotice: null,
    });
  });

  it("is not ready before the user scope has a cursor", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await act(async () => {});
    expect(result.current.ready).toBe(false);
  });

  it("writes only the zone it was given, through the shared prefs function", async () => {
    const { wrapper, seedStore, writes } = harness({ prefs: { pins: [] } });
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await until(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.setTimezone("America/Lima");
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      fn: "memberPrefs:updateMemberPrefs",
      scopeKey: "user:M",
      args: { workspaceId: "W", timezone: "America/Lima" },
    });
    expect(writes[0]?.args).not.toHaveProperty("weekStartsOn");
    await until(() => expect(result.current.timezone).toBe("America/Lima"));
  });

  it("clears the zone with null and the optimistic row drops the field", async () => {
    const { wrapper, seedStore, writes } = harness({ prefs: { timezone: "America/Lima" } });
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await until(() => expect(result.current.timezone).toBe("America/Lima"));
    await act(async () => {
      await result.current.setTimezone(null);
    });
    expect(writes[0]?.args).toMatchObject({ timezone: null });
    await until(() => expect(result.current.timezone).toBeUndefined());
    expect(result.current.effectiveZone).toBe("UTC");
  });

  it("sets the week start", async () => {
    const { wrapper, seedStore, writes } = harness();
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await until(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.setWeekStartsOn(7);
    });
    expect(writes[0]?.args).toMatchObject({ weekStartsOn: 7 });
    await until(() => expect(result.current.weekStartsOn).toBe(7));
  });

  it("refuses a zone this runtime does not know and sends nothing", async () => {
    const { wrapper, seedStore, writes } = harness();
    await seedStore();
    const { result } = renderHook(() => useMemberPrefs(), { wrapper });
    await until(() => expect(result.current.ready).toBe(true));
    await expect(result.current.setTimezone("Not/AZone")).rejects.toThrow(/time zone/i);
    expect(writes).toHaveLength(0);
  });
});

describe("dayGroupHeading", () => {
  it("names each kind and formats a day without moving it across zones", () => {
    expect(dayGroupHeading({ kind: "overdue" })).toBe("Overdue");
    expect(dayGroupHeading({ kind: "today" })).toBe("Today");
    expect(dayGroupHeading({ kind: "tomorrow" })).toBe("Tomorrow");
    expect(dayGroupHeading({ kind: "in-progress" })).toBe("In progress");
    expect(dayGroupHeading({ kind: "day", date: "2026-12-17" })).toBe("Thu, Dec 17");
  });
});
