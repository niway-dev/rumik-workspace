import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceDirectory } from "../index";
import type { AgentsSource, DirectoryAgent } from "../index";
import { NOW, harness, row, settle, until } from "./rosterHarness";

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

async function mount(seed: Parameters<typeof harness>[0], agents: AgentsSource) {
  const h = harness(seed);
  const view = renderHook(() => useWorkspaceDirectory({ agents }), { wrapper: h.wrapper });
  expect(view.result.current.state).toBe("syncing");
  await h.seedStore();
  await until(() => expect(view.result.current.state).toBe("ready"));
  const value = view.result.current;
  if (value.state !== "ready") throw new Error("not ready");
  return { value, view, h };
}

describe("useWorkspaceDirectory", () => {
  it("reads the roster from the replica: every team's members, with no removed person and no archived row", async () => {
    const { value } = await mount({}, AGENTS);
    expect(value.workspace).toMatchObject({
      name: "Niway",
      description: "Product and platform for Rumik.",
    });
    // The viewer first, then by role; the removed member is gone, the suspended one is flagged.
    expect(value.members.map((m) => [m.displayName, m.status])).toEqual([
      ["Cristian S.", "active"],
      ["Ana R.", "active"],
      ["Luis M.", "active"],
      ["Marta V.", "suspended"],
      ["Sofía P.", "active"],
    ]);
    const sofia = value.members.find((m) => m.id === "SP")!;
    // WEB is archived for her: only CORE (member) and OPS (lead) remain.
    expect(sofia.teams.map((t) => `${t.key}:${t.role}`)).toEqual(["CORE:member", "OPS:lead"]);
    expect(value.teams.map((t) => t.key)).toEqual(["CORE", "OPS", "WEB"]);
  });

  it("counts each team's active members and names its lead", async () => {
    const { value } = await mount({}, AGENTS);
    const core = value.teams.find((t) => t.key === "CORE")!;
    // CS, AR, LM, SP: the suspended and the removed members are not counted.
    expect(core.memberCount).toBe(4);
    expect(core.leads).toEqual([{ id: "AR", displayName: "Ana R." }]);
    expect(core.description).toBe("Sync engine and Convex.");
    expect(value.teams.find((t) => t.key === "WEB")!.description).toBeNull();
  });

  it("nests each agent under its delegator, with its effective teams", async () => {
    const { value } = await mount({}, AGENTS);
    expect(value.agents).toBe("ready");
    const cristian = value.members.find((m) => m.id === "CS")!;
    expect(cristian.agents).toEqual([
      { id: "a1", name: "claude-bot", teams: [{ id: "T1", key: "CORE" }] },
    ]);
    const ana = value.members.find((m) => m.id === "AR")!;
    expect(ana.agents[0]!.teams.map((t) => t.key)).toEqual(["CORE", "WEB"]);
    expect(value.members.find((m) => m.id === "LM")!.agents).toEqual([]);
  });

  it("renders the rest from the replica while the agents need a connection", async () => {
    const { value } = await mount({}, undefined);
    expect(value.agents).toBe("unavailable");
    expect(value.members).toHaveLength(5);
    expect(value.members.every((m) => m.agents.length === 0)).toBe(true);
  });

  it("tells an admin to Join and a member to Request to join a team they are not in", async () => {
    const owner = await mount({ viewer: "CS", teams: ["T1"] }, AGENTS);
    expect(owner.value.viewer).toMatchObject({ role: "owner", isAdmin: true });
    expect(owner.value.teams.map((t) => `${t.key}:${t.join}`)).toEqual([
      "CORE:member",
      "OPS:can-join",
      "WEB:can-join",
    ]);
    const member = await mount({ viewer: "LM", teams: ["T1", "T2"] }, AGENTS);
    expect(member.value.viewer).toMatchObject({ role: "member", isAdmin: false });
    expect(member.value.teams.map((t) => `${t.key}:${t.join}`)).toEqual([
      "CORE:member",
      "OPS:can-request",
      "WEB:member",
    ]);
  });

  it("counts docs, projects, drafts and shares the viewer can read; a scope not yet downloaded is not counted", async () => {
    const extra = [
      row("docs", "d1", "ws", { title: "Handbook" }),
      row("docs", "d2", "ws", { title: "Gone", archivedAt: 3 }),
      row("projects", "p1", "ws", { name: "Launch" }),
      row("docs", "d3", "user:CS", { title: "Draft" }),
      row("docGrants", "g1", "team:T1", {
        docId: "x",
        sourceTeamId: "T2",
        granteeTeamId: "T1",
        role: "view",
      }),
      row("docGrants", "g2", "team:T1", {
        docId: "y",
        sourceTeamId: "T2",
        granteeTeamId: "T1",
        role: "edit",
        archivedAt: 4,
      }),
    ];
    const ready = await mount({ extra }, AGENTS);
    expect(ready.value.counts).toEqual({
      workspaceDocs: 1,
      workspaceProjects: 1,
      teams: 3,
      privateDrafts: 1,
      shares: 1,
    });
    const loading = await mount({ extra, notReady: ["team:T1", "user:CS"] }, AGENTS);
    expect(loading.value.counts).toMatchObject({
      privateDrafts: null,
      shares: null,
      workspaceDocs: 1,
    });
    await settle();
  });
});
