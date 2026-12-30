import { SETTINGS, visibleSettings, type TeamSettingsPageId } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";

import {
  currentSettingsOf,
  settingsDestinationOf,
  teamSettingsPageOfHash,
  teamSettingsRedirectOf,
} from "./settings-nav";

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

  it("gives the Developer page a web address for a developer", () => {
    const visible = visibleSettings({
      app: "web",
      signedIn: true,
      role: "admin",
      teams: [{ id: "t1", key: "ENG", name: "Engineering", isMember: true, canManage: false }],
      developer: true,
    });
    expect(visible.pages.map((page) => page.id)).toContain("developer");
    expect(settingsDestinationOf("acme", { page: "developer" }, teams)).toEqual({
      to: "/w/$slug/settings/developer",
      params: { slug: "acme" },
    });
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

  it("gives each team page its own address, General being the settings one", () => {
    const team = (page: TeamSettingsPageId) =>
      settingsDestinationOf("acme", { page, teamId: "t1" }, teams);
    const params = { slug: "acme", teamKey: "ENG" };
    expect(team("team-general")).toEqual({ to: "/w/$slug/team/$teamKey/settings", params });
    for (const name of ["members", "statuses", "labels", "projects", "sprints", "github"]) {
      expect(team(`team-${name}` as TeamSettingsPageId)).toEqual({
        to: `/w/$slug/team/$teamKey/settings/${name}`,
        params,
      });
    }
    expect(
      settingsDestinationOf(
        "acme",
        { page: "team-sprints", settingId: "sprint-close", teamId: "t1" },
        teams,
      ),
    ).toEqual({
      to: "/w/$slug/team/$teamKey/settings/sprints",
      params,
      hash: "sprint-close",
    });
  });

  it("sends an address of the single team settings page to the page that took its section", () => {
    const moved = (hash: string) => teamSettingsRedirectOf("acme", "ENG", hash);
    const params = { slug: "acme", teamKey: "ENG" };
    expect(moved("team-github")).toEqual({
      to: "/w/$slug/team/$teamKey/settings/github",
      params,
    });
    expect(moved("team-join-requests")).toEqual({
      to: "/w/$slug/team/$teamKey/settings/members",
      params,
      hash: "team-join-requests",
    });
    for (const hash of ["", "team-general", "team-name", "constructor"]) {
      expect(moved(hash)).toBeNull();
    }
  });

  it("goes nowhere for a desktop page or a team that is gone", () => {
    expect(settingsDestinationOf("acme", { page: "notes" }, teams)).toBeNull();
    expect(
      settingsDestinationOf("acme", { page: "team-labels", teamId: "gone" }, teams),
    ).toBeNull();
  });
});

describe("currentSettingsOf", () => {
  const current = (pathname: string) => currentSettingsOf(pathname, "/w/acme", teams);

  it("reads the page from the address", () => {
    expect(current("/w/acme/preferences")).toEqual({ page: "preferences" });
    expect(current("/w/acme/settings/developer")).toEqual({ page: "developer" });
    expect(current("/w/acme/settings/teams/")).toEqual({ page: "teams" });
    expect(current("/w/acme/team/ENG/settings")).toEqual({ page: "team-general", teamId: "t1" });
    expect(current("/w/acme/team/ENG/settings/")).toEqual({ page: "team-general", teamId: "t1" });
    expect(current("/w/acme/team/%E0%A4%A/settings")).toBeNull();
    expect(current("/w/acme/team/ENG/settings/labels")).toEqual({
      page: "team-labels",
      teamId: "t1",
    });
  });

  it("is nothing outside Settings", () => {
    expect(current("/w/acme/workspace")).toBeNull();
    expect(current("/w/acme/team/ENG/issues")).toBeNull();
    expect(current("/w/acme/team/ENG/sprints")).toBeNull();
    expect(current("/w/acme/team/ENG/settings/nope")).toBeNull();
    expect(current("/w/acme/team/NOPE/settings")).toBeNull();
  });
});

describe("teamSettingsPageOfHash", () => {
  it("names a team page by one of its settings too", () => {
    const setting = SETTINGS.find((entry) => entry.page === "team-statuses");
    expect(teamSettingsPageOfHash(setting?.id ?? "team-statuses")).toBe("team-statuses");
    expect(teamSettingsPageOfHash("nothing")).toBe("team-general");
  });
});
