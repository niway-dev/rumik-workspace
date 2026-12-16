import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, formatAgo, useHome } from "../index";

type Seed = {
  scopes?: string[];
  ready?: string[];
  issues?: Record<string, unknown>[];
  leases?: Record<string, unknown>[];
  docs?: { scope: string; data: Record<string, unknown> }[];
};

function harness(seed: Seed = {}) {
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
    row("teams", "T", "ws", { key: "WEB", name: "Web" }),
    row("members", "M", "ws", { displayName: "Cris Sot", status: "active" }),
    row("members", "N", "ws", { displayName: "Nora Lee", status: "active" }),
    row("statuses", "s-todo", "team:T", { name: "Todo", category: "unstarted", position: 1 }),
    row("statuses", "s-doing", "team:T", { name: "In Progress", category: "started", position: 2 }),
    row("statuses", "s-done", "team:T", { name: "Done", category: "completed", position: 3 }),
    row("labels", "L1", "team:T", { name: "sync", color: "#7C9BEA" }),
    ...(seed.issues ?? []).map((data) =>
      row("issues", String(data.id), "team:T", {
        teamId: "T",
        statusId: "s-todo",
        priority: 0,
        labelIds: [],
        title: "An issue",
        updatedAt: NOW,
        ...data,
      }),
    ),
    ...(seed.leases ?? []).map((data) =>
      row("issueLeases", `lease-${String(data.issueId)}`, "team:T", data),
    ),
    ...(seed.docs ?? []).map(({ scope, data }) => row("docs", String(data.id), scope, data)),
  ];
  const seedStore = async () => {
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({ upserts, deletes: [] });
    for (const scope of ready) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  return { wrapper, seedStore };
}

const NOW = Date.UTC(2026, 11, 16, 15, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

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

const ready = (result: { current: ReturnType<typeof useHome> }) => {
  if (result.current.state !== "ready") throw new Error("not ready");
  return result.current;
};

describe("useHome readiness", () => {
  it("says syncing until the access state arrives, never an empty Home", async () => {
    const { wrapper } = harness();
    const { result } = renderHook(() => useHome(), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });

  it("says syncing while the user scope has no cursor", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "team:T"] });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });

  it("says syncing while a team scope has no cursor, so no team reads as empty", async () => {
    const { wrapper, seedStore } = harness({ ready: ["ws", "user:M"] });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await act(async () => {});
    expect(result.current.state).toBe("syncing");
  });
});

describe("useHome blocks", () => {
  it("groups my open issues by status, started first, and drops closed and others' issues", async () => {
    const { wrapper, seedStore } = harness({
      issues: [
        { id: "i1", number: 1, assigneeMemberId: "M", statusId: "s-todo" },
        { id: "i2", number: 2, assigneeMemberId: "M", statusId: "s-doing", labelIds: ["L1"] },
        { id: "i3", number: 3, assigneeMemberId: "M", statusId: "s-done" },
        { id: "i4", number: 4, assigneeMemberId: "N", statusId: "s-doing" },
        { id: "i5", number: 5, assigneeMemberId: "M", statusId: "s-doing", archivedAt: 1 },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.assignedCount).toBe(2);
    expect(home.assigned.map((group) => group.name)).toEqual(["In Progress", "Todo"]);
    expect(home.assigned[0]?.items[0]).toMatchObject({
      key: "RMK-2",
      teamKey: "WEB",
      labels: [{ name: "sync", color: "#7C9BEA" }],
    });
    expect(home.memberName).toBe("Cris Sot");
  });

  it("lists the ten newest issues of my teams, newest first, with the assignee name", async () => {
    const issues = Array.from({ length: 12 }, (_, index) => ({
      id: `i${index + 1}`,
      number: index + 1,
      assigneeMemberId: index === 11 ? "N" : "M",
      updatedAt: NOW - index * 60_000,
    }));
    const { wrapper, seedStore } = harness({ issues: [...issues].reverse() });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const { recent } = ready(result);
    expect(recent).toHaveLength(10);
    expect(recent[0]?.key).toBe("RMK-1");
    expect(recent[9]?.key).toBe("RMK-10");
    expect(recent[0]?.assigneeName).toBe("Cris Sot");
  });

  it("shows a lease only while it is live, and keeps the leased issue even when it is old", async () => {
    const { wrapper, seedStore } = harness({
      issues: [
        { id: "i1", number: 1, updatedAt: 1 },
        { id: "i2", number: 2, updatedAt: 1 },
      ],
      leases: [
        {
          issueId: "i1",
          holder: { agentName: "Claude", expiresAt: NOW + 14 * 60_000, onBehalfOfMemberId: "M" },
        },
        {
          issueId: "i2",
          holder: { agentName: "Codex", expiresAt: NOW - 1_000, onBehalfOfMemberId: "M" },
        },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const { leases } = ready(result);
    expect(leases.map((issue) => issue.key)).toEqual(["RMK-1"]);
    expect(leases[0]?.lease?.agentName).toBe("Claude");
  });

  it("lists the five newest live docs across workspace, team and private scopes", async () => {
    const doc = (id: string, number: number, updatedAt: number, extra = {}) => ({
      id,
      number,
      title: `Doc ${id}`,
      status: "draft",
      ownerMemberId: "M",
      tags: [],
      updatedAt,
      ...extra,
    });
    const { wrapper, seedStore } = harness({
      docs: [
        { scope: "ws", data: doc("d1", 1, NOW - 1000) },
        { scope: "team:T", data: doc("d2", 2, NOW - 2000) },
        { scope: "user:M", data: doc("d3", 0, NOW - 500) },
        { scope: "team:T", data: doc("d4", 4, NOW - 3000, { archivedAt: 9 }) },
        { scope: "ws", data: doc("d5", 5, NOW - 4000) },
        { scope: "ws", data: doc("d6", 6, NOW - 5000) },
        { scope: "ws", data: doc("d7", 7, NOW - 6000) },
        { scope: "ws", data: doc("d8", 8, NOW - 7000) },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const { docs } = ready(result);
    expect(docs.map((entry) => entry.id)).toEqual(["d3", "d1", "d2", "d5", "d6"]);
    expect(docs[0]).toMatchObject({ key: "DRAFT", origin: "draft", teamKey: null });
    expect(docs[2]).toMatchObject({ origin: "team", teamKey: "WEB" });
  });

  it("returns empty blocks, not syncing, for a ready workspace with no data", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.assigned).toEqual([]);
    expect(home.recent).toEqual([]);
    expect(home.leases).toEqual([]);
    expect(home.docs).toEqual([]);
    expect(home.teams).toMatchObject([{ key: "WEB", open: 0 }]);
  });
});

describe("formatAgo", () => {
  it("reads minutes, hours and days, then a date", () => {
    expect(formatAgo(NOW - 20_000, NOW)).toBe("now");
    expect(formatAgo(NOW - 6 * 60_000, NOW)).toBe("6m");
    expect(formatAgo(NOW - 3 * 3_600_000, NOW)).toBe("3h");
    expect(formatAgo(NOW - 2 * 86_400_000, NOW)).toBe("2d");
    expect(formatAgo(0, NOW)).toBe("");
  });
});
