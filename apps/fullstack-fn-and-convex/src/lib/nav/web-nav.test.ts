import { describe, expect, it } from "vitest";
import { areaOfWebPath } from "@rumik/web-ui";
import { areaDestination, openIssuesByTeam, panelTargetOfPath, pinDestination } from "./web-nav";

const teams = [
  { id: "t1", key: "ENG" },
  { id: "t2", key: "DES" },
];
const target = (pathname: string, view?: string) =>
  panelTargetOfPath(pathname, "/w/acme", teams, view === undefined ? {} : { view });

describe("panelTargetOfPath", () => {
  it("names the place each workspace route shows", () => {
    expect(target("/w/acme")).toEqual({ kind: "home" });
    expect(target("/w/acme/")).toEqual({ kind: "home" });
    expect(target("/w/acme/today")).toEqual({ kind: "today" });
    expect(target("/w/acme/this-week")).toEqual({ kind: "this-week" });
    expect(target("/w/acme/inbox")).toEqual({ kind: "inbox" });
    expect(target("/w/acme/docs")).toEqual({ kind: "workspace-docs" });
    expect(target("/w/acme/workspace")).toEqual({ kind: "workspace" });
    // Workspace and Teams are one page: the Teams row is its `#teams` anchor.
    expect(panelTargetOfPath("/w/acme/workspace", "/w/acme", teams, { hash: "teams" })).toEqual({
      kind: "teams",
    });
    expect(target("/w/acme/teams")).toEqual({ kind: "teams" });
    expect(target("/w/acme/preferences")).toEqual({ kind: "settings" });
    expect(target("/w/acme/settings/agents")).toEqual({ kind: "agents" });
    expect(target("/w/acme/settings/general")).toEqual({ kind: "general" });
    expect(target("/w/acme/settings/members")).toEqual({ kind: "members" });
    expect(target("/w/acme/settings/integrations")).toEqual({ kind: "integrations" });
    expect(target("/w/acme/settings/usage")).toEqual({ kind: "usage" });
    expect(target("/w/acme/settings/security-log")).toEqual({ kind: "security-log" });
  });

  it("maps a team's routes to that team", () => {
    // The overview is in the Issues area (AC22): the team's Issues row stands for it.
    expect(target("/w/acme/team/ENG")).toEqual({ kind: "team-issues", teamId: "t1" });
    expect(target("/w/acme/team/DES/issues")).toEqual({ kind: "team-issues", teamId: "t2" });
    expect(target("/w/acme/team/ENG/sprints")).toEqual({ kind: "team-sprints", teamId: "t1" });
    expect(target("/w/acme/team/ENG/docs")).toEqual({ kind: "team-docs", teamId: "t1" });
    expect(target("/w/acme/team/ENG/settings")).toEqual({ kind: "team", teamId: "t1" });
  });

  it("selects the Calendar's sprint row from `?sprint=`, and none without it", () => {
    expect(panelTargetOfPath("/w/acme/calendar", "/w/acme", teams, { sprint: "s1" })).toEqual({
      kind: "calendar-sprint",
      sprintId: "s1",
    });
    expect(target("/w/acme/calendar")).toBeNull();
    expect(target("/w/acme/trash")).toEqual({ kind: "trash" });
    expect(panelTargetOfPath("/w/acme/calendar", "/w/acme", teams, { sprint: "" })).toBeNull();
  });

  it("treats a team's issues under a saved or preset view as the Views row", () => {
    expect(target("/w/acme/team/ENG/issues", "my-active-work")).toEqual({
      kind: "team-views",
      teamId: "t1",
    });
    expect(target("/w/acme/team/ENG/issues", "all-issues")).toEqual({
      kind: "team-issues",
      teamId: "t1",
    });
    expect(target("/w/acme/team/ENG/issues", "")).toEqual({ kind: "team-issues", teamId: "t1" });
  });

  it("ignores a team the member is not in and a path outside the workspace", () => {
    expect(target("/w/acme/team/OPS/issues")).toBeNull();
    expect(target("/w/other/today")).toBeNull();
    expect(target("/onboarding")).toBeNull();
  });
});

describe("the rail area of every route the panel target names", () => {
  it("agrees with the area matrix for a team's pages", () => {
    expect(areaOfWebPath("/w/acme/inbox")).toBe("inbox");
    expect(areaOfWebPath("/w/acme/team/ENG/issues")).toBe("issues");
    expect(areaOfWebPath("/w/acme/team/ENG/settings")).toBe("settings");
  });
});

describe("openIssuesByTeam", () => {
  const status = (id: string, category: string, extra = {}) => ({
    id,
    scopeKey: "team:t1",
    data: { category, ...extra },
  });
  const issue = (scopeKey: string, statusId: string, extra = {}) => ({
    id: `${scopeKey}:${statusId}:${Math.random()}`,
    scopeKey,
    data: { statusId, ...extra },
  });

  it("counts live issues that are not completed or canceled, per team", () => {
    const counts = openIssuesByTeam(
      [
        issue("team:t1", "s1"),
        issue("team:t1", "s2"),
        issue("team:t1", "s3"),
        issue("team:t2", "s1"),
        issue("team:t1", "s1", { archivedAt: 5 }),
        issue("user:m1", "s1"),
      ] as never,
      [status("s1", "started"), status("s2", "completed"), status("s3", "canceled")] as never,
    );
    expect(counts.get("t1")).toBe(1);
    expect(counts.get("t2")).toBe(1);
    expect(counts.size).toBe(2);
  });

  it("counts an issue whose status is unknown as open (backlog)", () => {
    const counts = openIssuesByTeam([issue("team:t1", "gone")] as never, []);
    expect(counts.get("t1")).toBe(1);
  });
});

describe("areaDestination", () => {
  const slug = "acme";

  it("sends Home, Docs and Settings to their fixed screens", () => {
    expect(areaDestination("home", { slug, teamKey: undefined })).toEqual({
      to: "/w/$slug",
      params: { slug },
    });
    expect(areaDestination("inbox", { slug, teamKey: undefined })).toEqual({
      to: "/w/$slug/inbox",
      params: { slug },
    });
    expect(areaDestination("docs", { slug, teamKey: undefined })).toMatchObject({
      to: "/w/$slug/docs",
    });
    expect(areaDestination("settings", { slug, teamKey: undefined })).toEqual({
      to: "/w/$slug/preferences",
      params: { slug },
    });
  });

  it("sends Issues to the team on screen, else the first team, else Teams", () => {
    expect(areaDestination("issues", { slug, teamKey: "DES", firstTeamKey: "ENG" })).toMatchObject({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey: "DES" },
    });
    expect(
      areaDestination("issues", { slug, teamKey: undefined, firstTeamKey: "ENG" }),
    ).toMatchObject({
      params: { slug, teamKey: "ENG" },
    });
    expect(areaDestination("issues", { slug, teamKey: undefined })).toEqual({
      to: "/w/$slug/workspace",
      params: { slug },
      hash: "teams",
    });
  });

  it("opens the Calendar with no sprint selected and Notes at its route", () => {
    expect(areaDestination("calendar", { slug, teamKey: "ENG" })).toEqual({
      to: "/w/$slug/calendar",
      params: { slug },
      search: { sprint: undefined },
    });
    expect(areaDestination("notes", { slug, teamKey: undefined })).toEqual({
      to: "/w/$slug/notes",
      params: { slug },
    });
  });
});

describe("Home filters and pins", () => {
  it("selects a filter row only when Home carries a known ?filter=", () => {
    const home = (filter?: string) => panelTargetOfPath("/w/acme", "/w/acme", teams, { filter });
    expect(home("assigned")).toEqual({ kind: "filter", filter: "assigned" });
    expect(home("created")).toEqual({ kind: "filter", filter: "created" });
    expect(home("bogus")).toEqual({ kind: "home" });
    expect(home()).toEqual({ kind: "home" });
  });

  const context = {
    slug: "acme",
    teamKeyOf: (id: string): string | undefined =>
      id === "t2" ? "DES" : id === "t1" ? "ENG" : undefined,
    firstTeamKey: "ENG",
  };
  const pin = (ref: Parameters<typeof pinDestination>[0]["ref"], ...teamIds: string[]) => ({
    id: "p",
    label: "Pin",
    ref,
    teamIds,
  });

  it("opens a team pin on its issues", () => {
    expect(pinDestination(pin({ kind: "team", teamId: "t2" }, "t2"), context)).toEqual({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug: "acme", teamKey: "DES" },
      search: { layout: "board", peek: undefined },
    });
  });

  it("opens a view pin on its team with the view selected, else on the first team", () => {
    expect(pinDestination(pin({ kind: "view", id: "v1" }, "t2"), context)).toMatchObject({
      params: { teamKey: "DES" },
      search: { view: "v1" },
    });
    expect(pinDestination(pin({ kind: "view", id: "v2" }), context)).toMatchObject({
      params: { teamKey: "ENG" },
      search: { view: "v2" },
    });
    expect(
      pinDestination(pin({ kind: "view", id: "v2" }), { ...context, firstTeamKey: undefined }),
    ).toBeNull();
  });

  it("opens a private view in the first team its filters name that the member can open", () => {
    expect(pinDestination(pin({ kind: "view", id: "v3" }, "t9", "t2"), context)).toMatchObject({
      params: { teamKey: "DES" },
      search: { view: "v3" },
    });
    // Only teams the member cannot open: nothing to open, rather than a team the view hides in.
    expect(pinDestination(pin({ kind: "view", id: "v3" }, "t9"), context)).toBeNull();
  });

  it("maps the personal presets to their screens", () => {
    expect(pinDestination(pin({ kind: "preset", id: "today" }), context)).toEqual({
      to: "/w/$slug/today",
      params: { slug: "acme" },
    });
    expect(pinDestination(pin({ kind: "preset", id: "this-week" }), context)).toEqual({
      to: "/w/$slug/this-week",
      params: { slug: "acme" },
    });
    expect(pinDestination(pin({ kind: "preset", id: "my-active-work" }), context)).toEqual({
      to: "/w/$slug",
      params: { slug: "acme" },
      search: { filter: "assigned" },
    });
    expect(pinDestination(pin({ kind: "preset", id: "active" }, "t1"), context)).toMatchObject({
      params: { teamKey: "ENG" },
      search: { view: "active" },
    });
  });
});
