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
  sprints?: Record<string, unknown>[];
  teamTimezone?: string;
  /** Extra rows in any table (a second team, its statuses, projects, memberships). */
  extraRows?: LocalRow[];
  projects?: Record<string, unknown>[];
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
    row("teams", "T", "ws", {
      key: "WEB",
      name: "Web",
      ...(seed.teamTimezone === undefined ? {} : { timezone: seed.teamTimezone }),
    }),
    row("teamMembers", "tm-M-T", "ws", { teamId: "T", memberId: "M", role: "member" }),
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
        createdAt: NOW,
        updatedAt: NOW,
        ...data,
      }),
    ),
    ...(seed.leases ?? []).map((data) =>
      row("issueLeases", `lease-${String(data.issueId)}`, "team:T", data),
    ),
    ...(seed.sprints ?? []).map((data) =>
      row("sprints", String(data.id), "team:T", { teamId: "T", ...data }),
    ),
    ...(seed.docs ?? []).map(({ scope, data }) => row("docs", String(data.id), scope, data)),
    ...(seed.projects ?? []).map((data) =>
      row("projects", String(data.id), String(data.scopeKey ?? "ws"), {
        ...(data.teamId === undefined ? {} : { teamId: data.teamId }),
        state: "started",
        ...data,
      }),
    ),
    ...(seed.extraRows ?? []),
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

describe("useHome sprints, created and drafts", () => {
  // NOW is 2026-12-16 in UTC, the workspace zone of the harness.
  const SPRINT = {
    id: "sp1",
    number: 4,
    name: "Hardening",
    startsOn: "2026-12-14",
    endsOn: "2026-12-27",
  };

  it("keeps only my open issues of a running sprint in `inSprints`, grouped by status", async () => {
    const { wrapper, seedStore } = harness({
      sprints: [SPRINT, { id: "sp2", number: 5, startsOn: "2026-12-28", endsOn: "2027-01-10" }],
      issues: [
        { id: "i1", number: 1, assigneeMemberId: "M", sprintId: "sp1", statusId: "s-doing" },
        { id: "i2", number: 2, assigneeMemberId: "M", sprintId: "sp1", statusId: "s-done" },
        { id: "i3", number: 3, assigneeMemberId: "M", sprintId: "sp2" },
        { id: "i4", number: 4, assigneeMemberId: "M" },
        { id: "i5", number: 5, assigneeMemberId: "N", sprintId: "sp1" },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.inSprintsCount).toBe(1);
    expect(home.inSprints.map((group) => group.items.map((item) => item.key))).toEqual([["RMK-1"]]);
    // The other filters still see the issue that has no sprint.
    expect(home.assignedCount).toBe(3);
  });

  it("builds a sprint card with progress, counting neither canceled nor archived issues", async () => {
    const { wrapper, seedStore } = harness({
      sprints: [
        SPRINT,
        { id: "sp0", number: 3, startsOn: "2026-11-30", endsOn: "2026-12-13", closedAt: 5 },
      ],
      issues: [
        { id: "i1", number: 1, sprintId: "sp1", statusId: "s-done" },
        { id: "i2", number: 2, sprintId: "sp1", statusId: "s-doing" },
        { id: "i3", number: 3, sprintId: "sp1", statusId: "s-todo" },
        { id: "i4", number: 4, sprintId: "sp1", statusId: "s-done", archivedAt: 1 },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(ready(result).sprintCards).toEqual([
      {
        id: "sp1",
        teamId: "T",
        teamKey: "WEB",
        teamName: "Web",
        label: "Sprint 4: Hardening",
        startsOn: "2026-12-14",
        endsOn: "2026-12-27",
        // 16 Dec to 27 Dec counting today.
        daysLeft: 12,
        total: 3,
        done: 1,
      },
    ]);
  });

  it("has no sprint card when the team's sprint is upcoming, ended or closing", async () => {
    const { wrapper, seedStore } = harness({
      sprints: [
        { id: "a", number: 1, startsOn: "2026-12-20", endsOn: "2026-12-30" },
        { id: "b", number: 2, startsOn: "2026-12-01", endsOn: "2026-12-10" },
        { id: "c", number: 3, startsOn: "2026-12-14", endsOn: "2026-12-27", closingAt: 9 },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(ready(result).sprintCards).toEqual([]);
  });

  it("starts a sprint at midnight in the team's zone, while the viewer's date has not moved", async () => {
    // The viewer reads UTC; the team reads New York, where 2026-12-16 begins at 05:00 UTC.
    vi.setSystemTime(Date.UTC(2026, 11, 16, 4, 59, 0));
    const { wrapper, seedStore } = harness({
      teamTimezone: "America/New_York",
      sprints: [{ id: "sp1", number: 1, startsOn: "2026-12-16", endsOn: "2026-12-29" }],
      issues: [{ id: "i1", number: 1, assigneeMemberId: "M", sprintId: "sp1" }],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(ready(result).sprintCards).toEqual([]);
    expect(ready(result).inSprintsCount).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2 * 60_000);
    });
    expect(ready(result).sprintCards).toHaveLength(1);
    expect(ready(result).inSprintsCount).toBe(1);
  });

  it("lists the open issues I created, whoever they are assigned to", async () => {
    const { wrapper, seedStore } = harness({
      issues: [
        { id: "i1", number: 1, createdBy: { kind: "member", id: "M" }, assigneeMemberId: "N" },
        { id: "i2", number: 2, createdBy: { kind: "member", id: "M" }, statusId: "s-done" },
        { id: "i3", number: 3, createdBy: { kind: "agent", id: "M" } },
        { id: "i4", number: 4, createdBy: { kind: "member", id: "N" } },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.createdCount).toBe(1);
    expect(home.created[0]?.items[0]?.key).toBe("RMK-1");
  });

  it("lists only my private drafts, newest first, never workspace or team docs", async () => {
    const { wrapper, seedStore } = harness({
      docs: [
        { scope: "user:M", data: { id: "d1", number: 0, title: "Old draft", updatedAt: NOW - 2 } },
        { scope: "user:M", data: { id: "d2", number: 0, title: "New draft", updatedAt: NOW - 1 } },
        { scope: "ws", data: { id: "d3", number: 3, title: "Shared", updatedAt: NOW } },
        { scope: "team:T", data: { id: "d4", number: 4, title: "Team doc", updatedAt: NOW } },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(ready(result).drafts.map((doc) => [doc.id, doc.origin])).toEqual([
      ["d2", "draft"],
      ["d1", "draft"],
    ]);
  });
});

describe("useHome Today, Assigned, Created, Unassigned and Updated", () => {
  const SPRINT = {
    id: "sp1",
    number: 4,
    name: "Hardening",
    startsOn: "2026-12-14",
    endsOn: "2026-12-27",
  };

  it("lists Today as a flat ordered list and Assigned/Created with their real counts", async () => {
    const { wrapper, seedStore } = harness({
      sprints: [SPRINT],
      issues: [
        { id: "i1", number: 1, assigneeMemberId: "M", sprintId: "sp1", priority: 0 },
        { id: "i2", number: 2, assigneeMemberId: "M", dueDate: "2026-12-16", priority: 2 },
        { id: "i3", number: 3, assigneeMemberId: "M", dueDate: "2026-12-15", priority: 1 },
        { id: "i4", number: 4, assigneeMemberId: "M", takenAt: NOW, priority: 0 },
        { id: "i5", number: 5, assigneeMemberId: "M", priority: 0 },
        { id: "i6", number: 6, assigneeMemberId: "N", dueDate: "2026-12-16", priority: 1 },
        {
          id: "i7",
          number: 7,
          assigneeMemberId: "M",
          dueDate: "2026-12-16",
          statusId: "s-done",
        },
        { id: "i8", number: 8, createdBy: { kind: "member", id: "M" }, assigneeMemberId: "N" },
      ],
      projects: [
        { id: "p-ws", scopeKey: "ws", name: "Workspace project" },
        { id: "p-team", scopeKey: "team:T", teamId: "T", name: "Core Sync" },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.todayIssues.map((issue) => issue.id)).toEqual(["i3", "i2", "i1", "i4"]);
    expect(home.todayCount).toBe(4);
    expect(home.assignedIssues.map((issue) => issue.id)).toEqual(["i3", "i2", "i1", "i4", "i5"]);
    expect(home.assignedCount).toBe(5);
    expect(home.createdIssues.map((issue) => issue.id)).toEqual(["i8"]);
    expect(home.createdCount).toBe(1);
    expect(home.todayIssues[0]).toMatchObject({
      teamId: "T",
      teamKey: "WEB",
      dueDate: "2026-12-15",
      createdAt: NOW,
      projectName: null,
    });
  });

  it("resolves project names from workspace and team rows and keeps an unsynced issue key null", async () => {
    const { wrapper, seedStore } = harness({
      projects: [
        { id: "p-ws", scopeKey: "ws", name: "Workspace project" },
        { id: "p-team", scopeKey: "team:T", teamId: "T", name: "Core Sync" },
      ],
      issues: [
        { id: "i1", number: 1, assigneeMemberId: "M", projectId: "p-ws", dueDate: "2026-12-16" },
        { id: "i2", number: 2, assigneeMemberId: "M", projectId: "p-team", dueDate: "2026-12-15" },
        { id: "i3", number: undefined, assigneeMemberId: "M", dueDate: "2026-12-14" },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.todayIssues.map((issue) => [issue.id, issue.key, issue.projectName])).toEqual([
      ["i3", null, null],
      ["i2", "RMK-2", "Core Sync"],
      ["i1", "RMK-1", "Workspace project"],
    ]);
  });

  it("bounds Unassigned and Updated to 12 rows with real totals, and filters by team membership", async () => {
    const unassigned = Array.from({ length: 15 }, (_, index) => ({
      id: `u${index}`,
      number: index + 1,
      assigneeMemberId: undefined,
      updatedBy: { kind: "member", id: "M" },
      createdAt: 1000 + index,
      priority: index === 14 ? 1 : 0,
    }));
    const updated = Array.from({ length: 15 }, (_, index) => ({
      id: `r${index}`,
      number: 100 + index,
      assigneeMemberId: "N",
      updatedBy: { kind: "member", id: "N" },
      updatedAt: NOW - (30 + index) * 60_000,
    }));
    const extraRows: LocalRow[] = [
      {
        table: "teams",
        id: "T2",
        scopeKey: "ws",
        rev: 1,
        data: { id: "T2", key: "APP", name: "App" },
      },
      {
        table: "statuses",
        id: "s-t2-todo",
        scopeKey: "team:T2",
        rev: 1,
        data: { id: "s-t2-todo", teamId: "T2", name: "Todo", category: "unstarted", position: 1 },
      },
      {
        table: "issues",
        id: "other-team",
        scopeKey: "team:T2",
        rev: 1,
        data: {
          id: "other-team",
          teamId: "T2",
          number: 500,
          statusId: "s-t2-todo",
          priority: 1,
          labelIds: [],
          title: "Not my team",
          assigneeMemberId: undefined,
          createdBy: { kind: "member", id: "N" },
          updatedBy: { kind: "member", id: "N" },
          createdAt: 1,
          updatedAt: NOW,
        },
      },
    ];
    const { wrapper, seedStore } = harness({
      scopes: ["ws", "user:M", "team:T", "team:T2"],
      issues: [
        ...unassigned,
        ...updated,
        // Excluded from Unassigned: started, assigned, archived or backlog.
        {
          id: "started",
          number: 300,
          statusId: "s-doing",
          assigneeMemberId: undefined,
          updatedBy: { kind: "member", id: "M" },
        },
        {
          id: "assigned",
          number: 301,
          assigneeMemberId: "N",
          updatedBy: { kind: "member", id: "M" },
        },
        { id: "archived", number: 302, assigneeMemberId: undefined, archivedAt: 5 },
        // Excluded from Updated: changed by me; kept without an actor; agent actor kept.
        {
          id: "by-me",
          number: 303,
          assigneeMemberId: "M",
          updatedBy: { kind: "member", id: "M" },
          updatedAt: NOW,
        },
        { id: "no-actor", number: 304, assigneeMemberId: "N", updatedAt: NOW - 20 * 60_000 },
        {
          id: "by-agent",
          number: 305,
          assigneeMemberId: "N",
          updatedBy: { kind: "agent", id: "agent-1" },
          updatedAt: NOW - 30 * 60_000,
        },
      ],
      extraRows,
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.unassigned).toHaveLength(12);
    // 15 unassigned + the two updated rows without a member actor; the excluded ones and team T2 do not count.
    expect(home.unassignedCount).toBe(15);
    expect(home.unassigned[0]?.id).toBe("u14");
    expect(home.unassigned[0]?.createdAt).toBe(1014);
    expect(home.unassigned.map((issue) => issue.id)).not.toContain("other-team");
    expect(home.updated).toHaveLength(12);
    // 15 by Nora + no-actor + by-agent.
    expect(home.updatedCount).toBe(17);
    expect(home.updated[0]).toMatchObject({ id: "no-actor", updatedByName: null });
    expect(home.updated.find((issue) => issue.id === "by-agent")).toMatchObject({
      updatedByName: null,
    });
    expect(home.updated.find((issue) => issue.id === "r0")).toMatchObject({
      updatedAt: NOW - 30 * 60_000,
      updatedByName: "Nora Lee",
    });
    expect(home.updated.map((issue) => issue.id)).not.toContain("by-me");
    expect(home.updated.map((issue) => issue.id)).not.toContain("other-team");
  });

  it("builds the primary sprint strip with progress and other running sprints", async () => {
    const extraRows: LocalRow[] = [
      {
        table: "teams",
        id: "T2",
        scopeKey: "ws",
        rev: 1,
        data: { id: "T2", key: "APP", name: "App" },
      },
      {
        table: "teamMembers",
        id: "tm-M-T2",
        scopeKey: "ws",
        rev: 1,
        data: { id: "tm-M-T2", teamId: "T2", memberId: "M", role: "member" },
      },
      {
        table: "statuses",
        id: "s-t2-todo",
        scopeKey: "team:T2",
        rev: 1,
        data: { id: "s-t2-todo", teamId: "T2", name: "Todo", category: "unstarted", position: 1 },
      },
      {
        table: "sprints",
        id: "sp-t2",
        scopeKey: "team:T2",
        rev: 1,
        data: {
          id: "sp-t2",
          teamId: "T2",
          number: 1,
          startsOn: "2026-12-14",
          endsOn: "2026-12-20",
        },
      },
      {
        table: "issues",
        id: "t2-done",
        scopeKey: "team:T2",
        rev: 1,
        data: {
          id: "t2-done",
          teamId: "T2",
          number: 600,
          statusId: "s-t2-todo",
          priority: 0,
          labelIds: [],
          title: "T2 item",
          assigneeMemberId: "M",
          createdBy: { kind: "member", id: "M" },
          createdAt: NOW,
          updatedAt: NOW,
        },
      },
    ];
    const { wrapper, seedStore } = harness({
      scopes: ["ws", "user:M", "team:T", "team:T2"],
      sprints: [SPRINT],
      extraRows,
      issues: [
        { id: "i1", number: 1, sprintId: "sp1", statusId: "s-done", assigneeMemberId: "M" },
        { id: "i2", number: 2, sprintId: "sp1", statusId: "s-doing", assigneeMemberId: "M" },
        { id: "i3", number: 3, sprintId: "sp1", statusId: "s-todo", assigneeMemberId: "M" },
        { id: "i4", number: 4, sprintId: "sp1", statusId: "s-done", archivedAt: 1 },
        {
          id: "i5",
          number: 5,
          sprintId: "sp1",
          statusId: "s-todo",
          assigneeMemberId: "N",
        },
      ],
    });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.sprint).toMatchObject({
      id: "sp1",
      teamId: "T",
      teamKey: "WEB",
      teamName: "Web",
      label: "Sprint 4: Hardening",
      endsOn: "2026-12-27",
      done: 1,
      inProgress: 1,
      total: 4,
      otherRunning: 1,
    });
    expect(home.sprint?.daysLeft).toBe(12);
  });

  it("has no sprint strip when no sprint is running", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    expect(ready(result).sprint).toBeNull();
  });

  it("bounds a large replica to the same rows and real totals", async () => {
    const many = Array.from({ length: 500 }, (_, index) => ({
      id: `b${String(index).padStart(4, "0")}`,
      number: index + 1,
      statusId: "s-todo",
      assigneeMemberId: index % 5 === 0 ? "M" : undefined,
      createdBy: { kind: "member", id: "N" },
      updatedBy: { kind: "member", id: "N" },
      createdAt: 1000 + index,
      updatedAt: NOW - index * 1000,
      dueDate: index % 10 === 0 ? "2026-12-16" : undefined,
      priority: index % 4,
    }));
    const { wrapper, seedStore } = harness({ issues: many });
    await seedStore();
    const { result } = renderHook(() => useHome(), { wrapper });
    await until(() => expect(result.current.state).toBe("ready"));
    const home = ready(result);
    expect(home.unassigned).toHaveLength(12);
    expect(home.updated).toHaveLength(12);
    expect(home.unassignedCount).toBe(400);
    expect(home.updatedCount).toBe(500);
    expect(home.assignedCount).toBe(100);
    expect(home.todayCount).toBe(50);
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
