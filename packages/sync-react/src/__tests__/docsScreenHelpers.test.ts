import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  buildLinkedIssues,
  buildTeamsByMember,
  resolveNewDocSection,
  type DocsExplorer,
} from "../index";

const row = (table: string, id: string, data: Record<string, unknown>): LocalRow => ({
  table,
  id,
  scopeKey: "ws",
  rev: 1,
  data,
});

describe("buildLinkedIssues", () => {
  it("formats issue keys with workspace prefix and resolves team keys", () => {
    const workspace = row("workspaces", "w1", { issuePrefix: "RMK" });
    const teams = [row("teams", "t1", { key: "CORE", name: "Core" })];
    const issues = [
      {
        id: "i1",
        number: 12,
        title: "Ship sync",
        teamId: "t1",
        statusName: "In Progress",
        statusCategory: "started" as const,
        isSpec: true,
      },
      {
        id: "i2",
        number: undefined,
        title: "Draft issue",
        teamId: "t-missing",
        statusName: "Todo",
        statusCategory: "unstarted" as const,
        isSpec: false,
      },
    ];

    expect(buildLinkedIssues(issues, workspace, teams)).toEqual([
      {
        id: "i1",
        key: "RMK-12",
        title: "Ship sync",
        teamId: "t1",
        teamKey: "CORE",
        statusName: "In Progress",
        statusCategory: "started",
        isSpec: true,
      },
      {
        id: "i2",
        key: "DRAFT",
        title: "Draft issue",
        teamId: "t-missing",
        teamKey: "",
        statusName: "Todo",
        statusCategory: "unstarted",
        isSpec: false,
      },
    ]);
  });

  it("returns empty array when issues are undefined", () => {
    expect(buildLinkedIssues(undefined, undefined, undefined)).toEqual([]);
  });
});

describe("buildTeamsByMember", () => {
  it("maps member ids to deduplicated team names and skips incomplete rows", () => {
    const teams = [
      row("teams", "t1", { name: "Core" }),
      row("teams", "t2", { name: "Design" }),
      row("teams", "t3", { name: "" }),
    ];
    const teamMembers = [
      row("teamMembers", "tm1", { memberId: "m1", teamId: "t1" }),
      row("teamMembers", "tm2", { memberId: "m1", teamId: "t1" }),
      row("teamMembers", "tm3", { memberId: "m1", teamId: "t2" }),
      row("teamMembers", "tm4", { memberId: "m2", teamId: "t3" }),
      row("teamMembers", "tm5", { memberId: "m2", teamId: "t-missing" }),
      row("teamMembers", "tm6", { memberId: 123, teamId: "t1" }),
    ];

    const map = buildTeamsByMember(teams, teamMembers);
    expect(map.get("m1")).toEqual(["Core", "Design"]);
    expect(map.has("m2")).toBe(false);
    expect(map.size).toBe(1);
  });

  it("handles undefined replica rows", () => {
    expect(buildTeamsByMember(undefined, undefined).size).toBe(0);
  });
});

describe("resolveNewDocSection", () => {
  const ready: DocsExplorer = {
    state: "ready",
    complete: true,
    memberId: "m1",
    sections: [
      { kind: "drafts", title: "Private", scopeKey: "user:m1", nodes: [] },
      { kind: "team", title: "CORE", teamName: "Core", scopeKey: "team:t1", nodes: [] },
      { kind: "workspace", title: "Workspace", scopeKey: "ws", nodes: [] },
    ],
    teams: [{ id: "t1", key: "CORE", name: "Core" }],
    memberTeams: [{ id: "t1", key: "CORE", name: "Core" }],
    docs: [],
    folders: [],
    grants: [],
    teamNames: { t1: "Core" },
  };

  it("returns undefined while syncing or when teamKey is set without teamId", () => {
    expect(resolveNewDocSection({ state: "syncing" })).toBeUndefined();
    expect(resolveNewDocSection(ready, { teamKey: "CORE" })).toBeUndefined();
  });

  it("picks Private in workspace docs and the team section once teamId is known", () => {
    expect(resolveNewDocSection(ready)?.scopeKey).toBe("user:m1");
    expect(resolveNewDocSection(ready, { teamId: "t1" })?.scopeKey).toBe("team:t1");
    expect(resolveNewDocSection(ready, { teamKey: "CORE", teamId: "t1" })?.scopeKey).toBe(
      "team:t1",
    );
  });
});
