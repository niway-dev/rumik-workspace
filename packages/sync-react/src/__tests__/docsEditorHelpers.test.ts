import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { buildLinkedIssues, buildTeamsByMember } from "../index";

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
      { id: "i1", number: 12, title: "Ship sync", teamId: "t1" },
      { id: "i2", number: undefined, title: "Draft issue", teamId: "t-missing" },
    ];

    expect(buildLinkedIssues(issues, workspace, teams)).toEqual([
      { id: "i1", key: "RMK-12", title: "Ship sync", teamId: "t1", teamKey: "CORE" },
      { id: "i2", key: "DRAFT", title: "Draft issue", teamId: "t-missing", teamKey: "" },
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
