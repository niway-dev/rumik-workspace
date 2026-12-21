import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { buildCalendar, readCalendarSnapshot, useCalendar, useCalendarSprints } from "../index";
import type { Calendar, CalendarSnapshot } from "../index";
import { NOW, ROSTER_ROWS, harness, row, until } from "./rosterHarness";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

type Ready = Extract<Calendar, { state: "ready" }>;

const sprint = (
  id: string,
  teamId: string,
  number: number,
  startsOn: string,
  endsOn: string,
  extra: Record<string, unknown> = {},
) => row("sprints", id, `team:${teamId}`, { teamId, number, startsOn, endsOn, ...extra });

const SPRINTS: LocalRow[] = [
  sprint("s1", "T1", 1, "2026-12-07", "2026-12-20"),
  sprint("s2", "T1", 2, "2026-12-21", "2027-01-03"),
  sprint("w1", "T2", 1, "2026-12-14", "2026-12-27"),
];

async function mount(seed: Parameters<typeof harness>[0]) {
  const h = harness({ ...seed, extra: SPRINTS });
  const view = renderHook(() => useCalendar(), { wrapper: h.wrapper });
  expect(view.result.current.state).toBe("syncing");
  await h.seedStore();
  await until(() => expect(view.result.current.state).toBe("ready"));
  return view.result.current as Ready;
}

describe("useCalendar", () => {
  it("has one lane per team the member belongs to, by name", async () => {
    const calendar = await mount({ viewer: "LM", teams: ["T2", "T1"] });
    expect(calendar.lanes.map((lane) => lane.teamName)).toEqual(["Core", "Web"]);
  });

  it("never shows a team the member is not in, even to an admin outside it", async () => {
    // AR is an admin of the workspace and in T1 and T2 only: OPS has no lane and no replica.
    const calendar = await mount({ viewer: "AR", teams: ["T1", "T2"] });
    expect(calendar.lanes.map((lane) => lane.teamKey)).toEqual(["CORE", "WEB"]);
  });

  it("reads each lane's sprints with their label and state", async () => {
    const calendar = await mount({ viewer: "LM", teams: ["T1", "T2"] });
    const core = calendar.lanes.find((lane) => lane.teamKey === "CORE");
    expect(core?.ready).toBe(true);
    expect(core?.sprints.map((item) => item.label).sort()).toEqual(["Sprint 1", "Sprint 2"]);
    expect(core?.today).toBe("2026-12-17");
  });

  it("marks a lane that has no sprint as ready and empty", async () => {
    const calendar = await mount({ viewer: "SP", teams: ["T3"] });
    expect(calendar.lanes).toHaveLength(1);
    expect(calendar.lanes[0]).toMatchObject({ teamKey: "OPS", ready: true, sprints: [] });
  });

  it("marks a lane whose team is still downloading, with no sprints to show", async () => {
    const calendar = await mount({ viewer: "LM", teams: ["T1", "T2"], notReady: ["team:T2"] });
    const web = calendar.lanes.find((lane) => lane.teamKey === "WEB");
    expect(web).toMatchObject({ ready: false, sprints: [] });
    expect(calendar.lanes.find((lane) => lane.teamKey === "CORE")?.ready).toBe(true);
  });

  it("lets only a lead of the team or an admin manage its sprints", async () => {
    // LM is a member of CORE and the lead of WEB.
    const member = await mount({ viewer: "LM", teams: ["T1", "T2"] });
    const byKey = (calendar: Ready, key: string) =>
      calendar.lanes.find((lane) => lane.teamKey === key)?.canManage;
    expect(byKey(member, "CORE")).toBe(false);
    expect(byKey(member, "WEB")).toBe(true);
    // CS owns the workspace: every lane is theirs to manage, as the server allows.
    const owner = await mount({ viewer: "CS", teams: ["T1", "T2"] });
    expect(byKey(owner, "CORE")).toBe(true);
    expect(byKey(owner, "WEB")).toBe(true);
  });
});

describe("useCalendarSprints", () => {
  it("reads non-archived sprints with state judged in the team's effective timezone", async () => {
    const h = harness({
      viewer: "LM",
      teams: ["T1"],
      extra: [
        row("teams", "T1", "ws", {
          key: "CORE",
          name: "Core",
          timezone: "Pacific/Kiritimati",
        }),
        sprint("s1", "T1", 1, "2026-12-07", "2026-12-17"),
        sprint("s2", "T1", 2, "2026-12-18", "2026-12-31", { name: "Hardening" }),
        sprint("gone", "T1", 3, "2026-12-01", "2026-12-31", { archivedAt: 9 }),
      ],
    });
    const view = renderHook(() => useCalendarSprints("T1"), { wrapper: h.wrapper });
    expect(view.result.current).toEqual([]);
    await h.seedStore();
    // NOW is 2026-12-17T12:00Z: 2026-12-18 in UTC+14, so s1 has ended and s2 is already active.
    await until(() =>
      expect(view.result.current.find((item) => item.id === "s1")?.state).toBe("ended"),
    );
    expect(view.result.current).toEqual([
      {
        id: "s1",
        label: "Sprint 1",
        startsOn: "2026-12-07",
        endsOn: "2026-12-17",
        state: "ended",
      },
      {
        id: "s2",
        label: "Sprint 2: Hardening",
        startsOn: "2026-12-18",
        endsOn: "2026-12-31",
        state: "active",
      },
    ]);
  });
});

describe("useCalendar disabled", () => {
  it("reads nothing while disabled and reads the lanes once enabled", async () => {
    const h = harness({ viewer: "LM", teams: ["T1", "T2"], extra: SPRINTS });
    const view = renderHook(({ enabled }) => useCalendar({ enabled }), {
      wrapper: h.wrapper,
      initialProps: { enabled: false },
    });
    await h.seedStore();
    await vi.advanceTimersByTimeAsync(50);
    expect(view.result.current.state).toBe("syncing");
    view.rerender({ enabled: true });
    await until(() => expect(view.result.current.state).toBe("ready"));
    expect((view.result.current as Ready).lanes).toHaveLength(2);
  });
});

describe("readCalendarSnapshot", () => {
  async function seeded(scopes: string[]) {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:LM", ...scopes] });
    await store.applyBatch({ upserts: [...ROSTER_ROWS, ...SPRINTS], deletes: [] });
    for (const scope of ["ws", ...scopes]) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    return store;
  }

  it("drops a team whose scope was revoked", async () => {
    const store = await seeded(["team:T1", "team:T2"]);
    const before = await readCalendarSnapshot(store);
    expect(before.state === "ready" && before.teams.map((team) => team.key)).toEqual([
      "CORE",
      "WEB",
    ]);
    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "user:LM", "team:T1"] });
    const after = await readCalendarSnapshot(store);
    expect(after.state === "ready" && after.teams.map((team) => team.key)).toEqual(["CORE"]);
  });

  it("says syncing before the workspace roster is downloaded", async () => {
    expect((await readCalendarSnapshot(new MemoryLocalStore())).state).toBe("syncing");
  });
});

describe("buildCalendar", () => {
  const snapshot = (timezone: string | null): CalendarSnapshot => ({
    state: "ready",
    admin: false,
    workspaceTimezone: null,
    teams: [
      {
        id: "T1",
        key: "CORE",
        name: "Core",
        timezone,
        lead: false,
        ready: true,
        sprints: [sprint("s1", "T1", 1, "2026-12-07", "2026-12-17")],
        issues: [],
        statuses: [],
      },
    ],
  });
  const stateAt = (iso: string, timezone: string | null) => {
    const calendar = buildCalendar(snapshot(timezone), Date.parse(iso)) as Ready;
    return calendar.lanes[0]?.sprints[0]?.state;
  };

  it("turns a sprint over at the team's midnight, not the viewer's", () => {
    // The viewer is on UTC. America/New_York is UTC-5 in December: its 2026-12-18 starts at 05:00Z.
    expect(stateAt("2026-12-18T04:59:00Z", "America/New_York")).toBe("active");
    expect(stateAt("2026-12-18T05:01:00Z", "America/New_York")).toBe("ended");
    // A team with no zone of its own inherits the workspace's, then UTC: midnight is 00:00Z.
    expect(stateAt("2026-12-18T04:59:00Z", null)).toBe("ended");
  });

  it("is syncing while the snapshot is", () => {
    expect(buildCalendar({ state: "syncing" }, NOW)).toEqual({ state: "syncing" });
  });
});
