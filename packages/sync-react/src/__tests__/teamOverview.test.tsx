import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTeamOverview } from "../index";
import type { AgentsSource, DirectoryAgent, SharedOutGrant, TeamOverview } from "../index";
import type { LocalRow } from "@rumik/domain/repositories";
import { NOW, harness, row, until } from "./rosterHarness";

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => vi.useRealTimers());

const AGENTS: DirectoryAgent[] = [
  { id: "a1", name: "claude-bot", status: "active", delegatingMemberId: "CS", teamIds: ["T1"] },
  {
    id: "a2",
    name: "codex-runner",
    status: "active",
    delegatingMemberId: "AR",
    teamIds: ["T1", "T2"],
  },
];

type Ready = Extract<TeamOverview, { state: "ready" }>;

async function mount(
  seed: Parameters<typeof harness>[0],
  target: { teamId?: string; teamKey?: string },
  options: { agents: AgentsSource; sharedOut?: readonly SharedOutGrant[] | undefined },
  extra: LocalRow[] = [],
) {
  const h = harness({ ...seed, extra });
  const view = renderHook(() => useTeamOverview(target, options), { wrapper: h.wrapper });
  expect(view.result.current.state).toBe("syncing");
  await h.seedStore();
  await until(() => expect(view.result.current.state).not.toBe("syncing"));
  return view.result.current;
}

const TEAM_WORK: LocalRow[] = [
  row("statuses", "s-todo", "team:T1", { name: "Todo", category: "unstarted", position: 1 }),
  row("statuses", "s-done", "team:T1", { name: "Done", category: "completed", position: 2 }),
  row("issues", "i1", "team:T1", { teamId: "T1", statusId: "s-todo", title: "Open" }),
  row("issues", "i2", "team:T1", { teamId: "T1", statusId: "s-todo", title: "Open 2" }),
  row("issues", "i3", "team:T1", { teamId: "T1", statusId: "s-done", title: "Closed" }),
  row("issues", "i4", "team:T1", {
    teamId: "T1",
    statusId: "s-todo",
    title: "Gone",
    archivedAt: 2,
  }),
  row("docs", "d1", "team:T1", { title: "Sync engine API" }),
  row("docs", "d2", "team:T1", { title: "Notes" }),
  row("docs", "d3", "team:T1", { title: "Archived", archivedAt: 2 }),
  row("docGrants", "g1", "team:T1", {
    docId: "dx",
    sourceTeamId: "T2",
    granteeTeamId: "T1",
    role: "edit",
    docTitle: "Web shell notes",
  }),
  row("docGrants", "g2", "team:T1", {
    docId: "dy",
    sourceTeamId: "T2",
    granteeTeamId: "T1",
    role: "view",
    docTitle: "Revoked",
    archivedAt: 3,
  }),
];

describe("useTeamOverview: a member's view", () => {
  it("shows the lead, the roster, the agents working there, the counts and the docs shared in", async () => {
    const value = (await mount(
      { viewer: "CS", teams: ["T1"] },
      { teamKey: "CORE" },
      { agents: AGENTS },
      TEAM_WORK,
    )) as Ready;
    expect(value.view).toBe("member");
    expect(value.viewer).toMatchObject({ isMember: true, isLead: false, isAdmin: true });
    expect(value.team).toMatchObject({ key: "CORE", description: "Sync engine and Convex." });
    expect(value.leads).toEqual([{ id: "AR", role: "lead", displayName: "Ana R.", isYou: false }]);
    // Lead first; the suspended member and the removed one are not listed.
    expect(value.members.map((m) => `${m.displayName}:${m.role}`)).toEqual([
      "Ana R.:lead",
      "Cristian S.:member",
      "Luis M.:member",
      "Sofía P.:member",
    ]);
    expect(value.agents).toEqual([
      { id: "a1", name: "claude-bot", delegatorName: "Cristian S." },
      { id: "a2", name: "codex-runner", delegatorName: "Ana R." },
    ]);
    if (value.work.state !== "ready") throw new Error("work not ready");
    expect(value.work.openIssues).toBe(2);
    expect(value.work.docs).toBe(2);
    expect(value.work.sharedIn).toEqual([
      { grantId: "g1", docId: "dx", title: "Web shell notes", fromTeamKey: "WEB", role: "edit" },
    ]);
    expect(value.work.sharedOut).toBeNull();
    expect(value.work.docIds.sort()).toEqual(["d1", "d2"]);
  });

  it("lists the docs this team lends out once the sharing list is online", async () => {
    const value = (await mount(
      { viewer: "CS", teams: ["T1"] },
      { teamId: "T1" },
      { agents: AGENTS, sharedOut: [{ docId: "d1", granteeTeamId: "T2", role: "view" }] },
      TEAM_WORK,
    )) as Ready;
    if (value.work.state !== "ready") throw new Error("work not ready");
    expect(value.work.sharedOut).toEqual([
      { docId: "d1", title: "Sync engine API", toTeamKey: "WEB", role: "view" },
    ]);
  });

  it("lists lent docs in the order of the team's docs, whatever order the answer has", async () => {
    const sharedOut: SharedOutGrant[] = [
      { docId: "d2", granteeTeamId: "T2", role: "view" },
      { docId: "d1", granteeTeamId: "T2", role: "edit" },
    ];
    const value = (await mount(
      { viewer: "CS", teams: ["T1"] },
      { teamId: "T1" },
      { agents: AGENTS, sharedOut },
      TEAM_WORK,
    )) as Ready;
    if (value.work.state !== "ready") throw new Error("work not ready");
    expect(value.work.sharedOut?.map((grant) => grant.docId)).toEqual(value.work.docIds);
  });

  it("says the work is loading until the team scope has a cursor, and the agents need a connection offline", async () => {
    const value = (await mount(
      { viewer: "CS", teams: ["T1"], notReady: ["team:T1"] },
      { teamKey: "CORE" },
      { agents: undefined },
    )) as Ready;
    expect(value.view).toBe("member");
    expect(value.work).toEqual({ state: "loading" });
    expect(value.agentsState).toBe("unavailable");
    expect(value.agents).toEqual([]);
  });

  it("marks a lead", async () => {
    const value = (await mount(
      { viewer: "AR", teams: ["T1", "T2"] },
      { teamKey: "CORE" },
      { agents: AGENTS },
    )) as Ready;
    expect(value.viewer).toMatchObject({ isMember: true, isLead: true });
  });
});

describe("useTeamOverview: a viewer outside the team", () => {
  it("shows a non-member the roster and lead but no counts, titles or shares", async () => {
    const value = (await mount(
      { viewer: "LM", teams: ["T1", "T2"] },
      { teamKey: "OPS" },
      { agents: AGENTS },
      TEAM_WORK,
    )) as Ready;
    expect(value.view).toBe("non-member");
    expect(value.viewer).toMatchObject({ isMember: false, isAdmin: false });
    expect(value.leads.map((m) => m.displayName)).toEqual(["Sofía P."]);
    expect(value.members.map((m) => m.displayName)).toEqual(["Sofía P."]);
    expect(value.work).toEqual({ state: "hidden" });
  });

  it("does not leak the work of a team the viewer is not in even when its scope is in the replica", async () => {
    // LM belongs to CORE: its work is readable. OPS's is not, and the page must say nothing of it.
    const value = (await mount(
      { viewer: "LM", teams: ["T1"] },
      { teamKey: "OPS" },
      { agents: AGENTS },
      TEAM_WORK,
    )) as Ready;
    expect(JSON.stringify(value.work)).not.toContain("Sync engine API");
    expect(value.work).toEqual({ state: "hidden" });
  });

  it("tells an admin outside the team to join, with no counts", async () => {
    const value = (await mount(
      { viewer: "CS", teams: ["T1"] },
      { teamKey: "WEB" },
      { agents: AGENTS },
    )) as Ready;
    expect(value.view).toBe("admin-outside");
    expect(value.viewer).toMatchObject({ isAdmin: true, isMember: false });
    expect(value.work).toEqual({ state: "hidden" });
    expect(value.members.map((m) => m.displayName)).toEqual(["Luis M.", "Ana R."]);
    // Only the agent whose effective teams include WEB shows.
    expect(value.agents.map((a) => a.name)).toEqual(["codex-runner"]);
  });

  it("reports a team that does not exist", async () => {
    const value = await mount({ viewer: "CS" }, { teamKey: "NOPE" }, { agents: AGENTS });
    expect(value.state).toBe("missing");
  });
});
