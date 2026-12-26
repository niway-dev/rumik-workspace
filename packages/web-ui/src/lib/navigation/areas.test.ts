import { describe, expect, it } from "vitest";
import {
  AREA_IDS,
  DESKTOP_AREA_BY_KIND,
  WEB_AREA_ROUTES,
  areaOfDesktopKind,
  areaOfWebPath,
  areasForApp,
  type AreaId,
} from "./areas";

describe("area model", () => {
  it("names the seven areas", () => {
    expect([...AREA_IDS]).toEqual([
      "home",
      "inbox",
      "issues",
      "docs",
      "notes",
      "calendar",
      "settings",
    ]);
  });

  it("puts Notes in both rails, and Settings in the rail's foot", () => {
    expect(areasForApp("desktop").map((area) => area.id)).toEqual([
      "home",
      "inbox",
      "issues",
      "docs",
      "notes",
      "calendar",
    ]);
    expect(areasForApp("web").map((area) => area.id)).toEqual([
      "home",
      "inbox",
      "issues",
      "docs",
      "notes",
      "calendar",
    ]);
  });
});

describe("web route to area matrix", () => {
  const cases: [string, AreaId][] = [
    ["/w/acme", "home"],
    ["/w/acme/", "home"],
    ["/w/acme/today", "home"],
    ["/w/acme/this-week", "home"],
    ["/w/acme/inbox", "inbox"],
    ["/w/acme/team/ENG", "issues"],
    ["/w/acme/team/ENG/", "issues"],
    ["/w/acme/team/ENG/issues", "issues"],
    ["/w/acme/team/ENG/sprints", "issues"],
    ["/w/acme/trash", "issues"],
    ["/w/acme/settings/agents", "settings"],
    ["/w/acme/settings/teams", "settings"],
    ["/w/acme/docs", "docs"],
    ["/w/acme/docs/some-doc", "docs"],
    ["/w/acme/notes", "notes"],
    ["/w/acme/notes/some-note", "notes"],
    ["/w/acme/team/ENG/docs", "docs"],
    ["/w/acme/calendar", "calendar"],
    ["/w/acme/team/ENG/settings", "settings"],
    ["/w/acme/settings/general", "settings"],
    ["/w/acme/settings/members", "settings"],
    ["/w/acme/settings/integrations", "settings"],
    ["/w/acme/settings/usage", "settings"],
    ["/w/acme/preferences", "settings"],
    ["/w/acme/workspace", "settings"],
    ["/w/acme/teams", "settings"],
  ];

  it.each(cases)("%s is in %s", (path, area) => {
    expect(areaOfWebPath(path)).toBe(area);
  });

  it("ignores the search string and the hash", () => {
    expect(areaOfWebPath("/w/acme/team/ENG/issues?view=mine&peek=abc")).toBe("issues");
    expect(areaOfWebPath("/w/acme/docs#heading")).toBe("docs");
  });

  it("does not match a longer segment that only starts like a route", () => {
    expect(areaOfWebPath("/w/acme/todayish")).toBeNull();
    expect(areaOfWebPath("/w/acme/team/ENG/issuesx")).toBeNull();
  });

  it("is null outside a workspace and for a route the matrix does not know", () => {
    expect(areaOfWebPath("/")).toBeNull();
    expect(areaOfWebPath("/auth/login")).toBeNull();
    expect(areaOfWebPath("/w/acme/nowhere")).toBeNull();
  });

  it("answers the first matching row, so a team's settings are Settings and not Issues", () => {
    expect(areaOfWebPath("/w/acme/team/ENG/settings/labels")).toBe("settings");
    const settings = WEB_AREA_ROUTES.findIndex((row) => row.pattern === "/team/$teamKey/settings");
    const team = WEB_AREA_ROUTES.findIndex((row) => row.pattern === "/team/$teamKey");
    expect(settings).toBeGreaterThanOrEqual(0);
    expect(settings).toBeLessThan(team);
  });

  it("lists every row once", () => {
    const patterns = WEB_AREA_ROUTES.map((row) => row.pattern);
    expect(new Set(patterns).size).toBe(patterns.length);
  });
});

describe("desktop location kind to area matrix", () => {
  const cases: [string, AreaId][] = [
    ["home", "home"],
    ["inbox", "inbox"],
    ["my-day", "home"],
    ["team-issues", "issues"],
    ["issues-empty", "issues"],
    ["team", "issues"],
    ["sprints", "issues"],
    ["docs", "docs"],
    ["notes", "notes"],
    ["calendar", "calendar"],
    ["settings", "settings"],
    ["workspace", "settings"],
    ["trash", "issues"],
  ];

  it.each(cases)("%s is in %s", (kind, area) => {
    expect(areaOfDesktopKind(kind)).toBe(area);
  });

  it("is null for a kind it does not know", () => {
    expect(areaOfDesktopKind("from-the-future")).toBeNull();
  });

  it("lists exactly the kinds the cases cover", () => {
    expect(Object.keys(DESKTOP_AREA_BY_KIND).sort()).toEqual(cases.map(([kind]) => kind).sort());
  });
});
