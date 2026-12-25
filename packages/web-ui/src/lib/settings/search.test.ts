import { describe, expect, it } from "vitest";
import { visibleSettings, type SettingsViewer } from "./registry";
import { searchSettings, SEARCH_RESULT_LIMIT, SEARCH_TEAMS_PER_SETTING } from "./search";

const team = (id: string, name: string) => ({
  id,
  name,
  key: id.toUpperCase(),
  canManage: true,
  isMember: true,
});

const view = (viewer: Partial<SettingsViewer> = {}) =>
  visibleSettings({
    app: "desktop",
    signedIn: true,
    role: "owner",
    teams: [team("core", "Core")],
    ...viewer,
  });

const settingIds = (query: string, viewer?: Partial<SettingsViewer>) =>
  searchSettings(query, view(viewer)).map((result) => result.target.settingId);

describe("searchSettings", () => {
  it("returns nothing for an empty query or an unknown word", () => {
    expect(searchSettings("   ", view())).toEqual([]);
    expect(searchSettings("kubernetes", view())).toEqual([]);
  });

  it("finds every setting about time", () => {
    expect(settingIds("time")).toEqual(
      expect.arrayContaining([
        "time-zone",
        "workspace-time-zone",
        "team-time-zone",
        "sprint-close",
      ]),
    );
  });

  it("finds a setting by the words people use for it, in Spanish too", () => {
    expect(settingIds("dark")[0]).toBe("theme");
    expect(settingIds("idioma")[0]).toBe("language");
    expect(settingIds("dark", { app: "web" })).not.toContain("theme");
  });

  it("ignores case and accents", () => {
    expect(settingIds("IDÍOMA")[0]).toBe("language");
  });

  it("requires every word to match", () => {
    expect(settingIds("team time zone")).toContain("team-time-zone");
    expect(settingIds("team time zone")).not.toContain("workspace-time-zone");
    expect(searchSettings("team kubernetes", view())).toEqual([]);
  });

  it("ranks a match in the name above one in the search words and the hint", () => {
    const [first] = searchSettings("time zone", view());
    expect(first).toMatchObject({
      label: "Time zone",
      target: { page: "preferences", settingId: "time-zone" },
      crumb: ["Account", "Preferences"],
    });
  });

  it("returns the matched ranges of the name", () => {
    const [first] = searchSettings("zone time", view());
    expect(first!.matches.map(([start, end]) => first!.label.slice(start, end))).toEqual([
      "Time",
      "zone",
    ]);
  });

  it("answers with a page when the query names one", () => {
    const [first] = searchSettings("members", view());
    expect(first).toMatchObject({ target: { page: "members" }, crumb: ["Workspace"] });
    expect(first!.target.settingId).toBeUndefined();
  });

  const manyTeams = Array.from({ length: 9 }, (_, index) => team(`t${index}`, `Team ${index}`));

  it("gives one result per team, naming the team, and caps the teams per setting", () => {
    const results = searchSettings("workflow", view({ teams: manyTeams }));
    const statuses = results.filter((r) => r.target.settingId === "status-workflow");
    expect(statuses).toHaveLength(SEARCH_TEAMS_PER_SETTING);
    expect(statuses[0]!.crumb[0]).toBe("Team 0");
    expect(new Set(results.map((result) => result.key)).size).toBe(results.length);
    expect(results.length).toBeLessThanOrEqual(SEARCH_RESULT_LIMIT);
  });

  it("keeps every matching setting when many teams repeat them", () => {
    const found = (teams: typeof manyTeams) => new Set(settingIds("time", { teams }));
    const all = found([team("core", "Core")]);
    expect(all).toContain("sprint-close");
    expect(found(manyTeams)).toEqual(all);
  });

  it("never returns a page the viewer cannot open", () => {
    const pages = searchSettings("usage", view({ role: "member" })).map((r) => r.target.page);
    expect(pages).not.toContain("usage");
  });
});
