import { SETTINGS, visibleSettings } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";

import { currentSettingsOf, settingsDestinationOf, teamSettingsPageOfHash } from "./settings-nav";

const teams = [{ id: "t1", key: "ENG" }];

const webViewer = (role: "admin" | "member") =>
  visibleSettings({
    app: "web",
    signedIn: true,
    role,
    teams: [{ id: "t1", key: "ENG", name: "Engineering", isMember: true, canManage: false }],
  });

describe("settingsDestinationOf", () => {
  it("gives every page and setting the web lists a place to go", () => {
    const visible = webViewer("admin");
    const pages = [...visible.pages, ...visible.teams.flatMap((team) => team.pages)];
    for (const page of pages) {
      expect(settingsDestinationOf("acme", { page: page.id, teamId: "t1" }, teams)).not.toBeNull();
    }
    const listed = new Set(pages.map((page) => page.id));
    for (const setting of SETTINGS.filter((entry) => listed.has(entry.page))) {
      const destination = settingsDestinationOf(
        "acme",
        { page: setting.page, settingId: setting.id, teamId: "t1" },
        teams,
      );
      expect(destination).not.toBeNull();
    }
  });

  it("keeps the URLs that already shipped", () => {
    expect(settingsDestinationOf("acme", { page: "preferences" }, teams)).toEqual({
      to: "/w/$slug/preferences",
      params: { slug: "acme" },
    });
    expect(settingsDestinationOf("acme", { page: "integrations" }, teams)?.to).toBe(
      "/w/$slug/settings/integrations",
    );
  });

  it("points a single setting at itself with the hash", () => {
    expect(
      settingsDestinationOf("acme", { page: "preferences", settingId: "week-start" }, teams),
    ).toEqual({ to: "/w/$slug/preferences", params: { slug: "acme" }, hash: "week-start" });
  });

  it("uses the one team settings route until each team page has its own", () => {
    const team = (page: "team-general" | "team-statuses" | "team-sprints") =>
      settingsDestinationOf("acme", { page, teamId: "t1" }, teams);
    const params = { slug: "acme", teamKey: "ENG" };
    expect(team("team-general")).toEqual({ to: "/w/$slug/team/$teamKey/settings", params });
    expect(team("team-statuses")).toEqual({
      to: "/w/$slug/team/$teamKey/settings",
      params,
      hash: "team-statuses",
    });
    expect(team("team-sprints")).toEqual({ to: "/w/$slug/team/$teamKey/sprints", params });
  });

  it("goes nowhere for a desktop page or a team that is gone", () => {
    expect(settingsDestinationOf("acme", { page: "notes" }, teams)).toBeNull();
    expect(
      settingsDestinationOf("acme", { page: "team-labels", teamId: "gone" }, teams),
    ).toBeNull();
  });
});

describe("currentSettingsOf", () => {
  const current = (pathname: string, hash = "") =>
    currentSettingsOf(pathname, "/w/acme", hash, teams);

  it("reads the page from the address", () => {
    expect(current("/w/acme/preferences")).toEqual({ page: "preferences" });
    expect(current("/w/acme/settings/teams/")).toEqual({ page: "teams" });
    expect(current("/w/acme/team/ENG/settings")).toEqual({ page: "team-general", teamId: "t1" });
    expect(current("/w/acme/team/ENG/settings", "team-labels")).toEqual({
      page: "team-labels",
      teamId: "t1",
    });
  });

  it("is nothing outside Settings", () => {
    expect(current("/w/acme/workspace")).toBeNull();
    expect(current("/w/acme/team/ENG/issues")).toBeNull();
    expect(current("/w/acme/team/NOPE/settings")).toBeNull();
  });

  it("names a team page by one of its settings too", () => {
    const setting = SETTINGS.find((entry) => entry.page === "team-statuses");
    expect(teamSettingsPageOfHash(setting?.id ?? "team-statuses")).toBe("team-statuses");
    expect(teamSettingsPageOfHash("nothing")).toBe("team-general");
  });
});
