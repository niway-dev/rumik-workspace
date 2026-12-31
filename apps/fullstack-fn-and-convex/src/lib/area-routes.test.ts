import { areaOfWebPath, type AreaId } from "@rumik/web-ui";
import { describe, expect, it } from "vitest";

import { treeFullPaths } from "./tree-full-paths";

const concrete = (path: string) => path.replace("$slug", "acme").replace("$teamKey", "ENG");

describe("every workspace route belongs to a rail area", () => {
  const workspacePaths = treeFullPaths().filter((path) => path.startsWith("/w/$slug"));

  it("finds the workspace routes in the generated tree", () => {
    expect(workspacePaths.length).toBeGreaterThan(15);
  });

  it("maps each one, so a route added without a matrix row fails here", () => {
    const unmapped = workspacePaths.filter((path) => areaOfWebPath(concrete(path)) === null);
    expect(unmapped).toEqual([]);
  });

  it("gives each route the area the design names", () => {
    const expected: Record<string, AreaId> = {
      "/w/$slug": "home",
      "/w/$slug/": "home",
      "/w/$slug/today": "home",
      "/w/$slug/this-week": "home",
      "/w/$slug/inbox": "inbox",
      "/w/$slug/team/$teamKey/": "issues",
      "/w/$slug/team/$teamKey/issues": "issues",
      "/w/$slug/team/$teamKey/sprints": "issues",
      "/w/$slug/docs": "docs",
      "/w/$slug/notes": "notes",
      "/w/$slug/team/$teamKey/docs": "docs",
      "/w/$slug/calendar": "calendar",
      "/w/$slug/trash": "issues",
      "/w/$slug/team/$teamKey/settings/": "settings",
      "/w/$slug/team/$teamKey/settings/members": "settings",
      "/w/$slug/team/$teamKey/settings/statuses": "settings",
      "/w/$slug/team/$teamKey/settings/labels": "settings",
      "/w/$slug/team/$teamKey/settings/projects": "settings",
      "/w/$slug/team/$teamKey/settings/sprints": "settings",
      "/w/$slug/team/$teamKey/settings/github": "settings",
      "/w/$slug/settings/": "settings",
      "/w/$slug/settings/shortcuts": "settings",
      "/w/$slug/settings/accounts": "settings",
      "/w/$slug/settings/developer": "settings",
      "/w/$slug/settings/issues": "settings",
      "/w/$slug/settings/docs": "settings",
      "/w/$slug/settings/teams": "settings",
      "/w/$slug/settings/agents": "settings",
      "/w/$slug/settings/general": "settings",
      "/w/$slug/settings/integrations": "settings",
      "/w/$slug/settings/members": "settings",
      "/w/$slug/settings/usage": "settings",
      "/w/$slug/settings/security-log": "settings",
      "/w/$slug/preferences": "settings",
      "/w/$slug/workspace": "settings",
      "/w/$slug/teams": "settings",
    };
    for (const [path, area] of Object.entries(expected)) {
      expect(areaOfWebPath(concrete(path)), path).toBe(area);
    }
    // The table above must cover the whole tree, or a new route would be unchecked.
    expect(new Set(Object.keys(expected))).toEqual(new Set(workspacePaths));
  });
});
