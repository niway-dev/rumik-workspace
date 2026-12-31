import { searchSettings, visibleSettings, type SettingsTeam } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";

import { treeFullPaths } from "../tree-full-paths";
import { settingsDestinationOf } from "./settings-nav";

const teams: SettingsTeam[] = [
  { id: "t1", key: "ENG", name: "Engineering", isMember: true, canManage: true },
  { id: "t2", key: "DES", name: "Design", isMember: true, canManage: false },
  // An admin outside the team.
  { id: "t3", key: "OPS", name: "Operations", isMember: false, canManage: true },
];

const routes = new Set(treeFullPaths().map((path) => path.replace(/\/$/, "")));

/** Every result a member can get, by typing the whole name of each page and setting. */
function everyResult(role: "owner" | "member", developer = false) {
  const visible = visibleSettings({
    app: "web",
    signedIn: true,
    role,
    teams,
    ...(developer ? { developer: true } : {}),
  });
  const pages = [...visible.pages, ...visible.teams.flatMap((team) => team.pages)];
  const queries = pages.flatMap((page) => [
    page.title,
    ...page.settings.map((setting) => setting.label),
  ]);
  return new Map(
    [...new Set(queries)].flatMap((query) =>
      searchSettings(query, visible).map((result) => [result.key, result] as const),
    ),
  );
}

describe("every search result opens a real page", () => {
  it.each(["owner", "member"] as const)("for a %s", (role) => {
    const results = everyResult(role);
    const nowhere = [...results.values()].filter((result) => {
      const destination = settingsDestinationOf("acme", result.target, teams);
      return destination === null || !routes.has(destination.to);
    });
    expect(nowhere.map((result) => result.key)).toEqual([]);
    // The check covers the team pages, sprints included, not only the workspace ones.
    expect([...results.keys()]).toEqual(
      expect.arrayContaining(["team-sprints:t1", "team-sprints:t1:sprint-close"]),
    );
  });

  it("opens the Developer page and its settings for a developer", () => {
    const results = everyResult("owner", true);
    expect([...results.keys()]).toEqual(
      expect.arrayContaining([
        "developer",
        "developer:developer-flags",
        "developer:developer-onboarding",
      ]),
    );
    const nowhere = [...results.values()].filter((result) => {
      const destination = settingsDestinationOf("acme", result.target, teams);
      return destination === null || !routes.has(destination.to);
    });
    expect(nowhere.map((result) => result.key)).toEqual([]);
  });
});
