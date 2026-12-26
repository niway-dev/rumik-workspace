import { describe, expect, it } from "vitest";
import type { HomePin } from "@rumik/sync-react";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import {
  areaOfLocation,
  areaPlace,
  panelTargetOfLocation,
  placeOfPanelTarget,
  teamIdOf,
  VIEWS_ROW_PRESET,
} from "../desktop-nav";

const issues = (teamId: string, extra: Partial<{ view: string; layout: "list" | "board" }> = {}) =>
  ({
    kind: "team-issues",
    teamId,
    layout: "list",
    peekIssueId: null,
    ...extra,
  }) satisfies DesktopLocation;

// One location per kind: a new kind without a row in the matrix fails here, not on a blank rail.
const EVERY_KIND: Record<DesktopLocation["kind"], DesktopLocation> = {
  home: { kind: "home" },
  inbox: { kind: "inbox" },
  "my-day": { kind: "my-day", view: "today" },
  "team-issues": issues("t1"),
  "issues-empty": { kind: "issues-empty" },
  sprints: { kind: "sprints", teamId: "t1" },
  team: { kind: "team", teamId: "t1" },
  docs: { kind: "docs", docId: null, tab: "editor" },
  notes: { kind: "notes", noteId: null },
  settings: { kind: "settings" },
  workspace: { kind: "workspace" },
  calendar: { kind: "calendar" },
  trash: { kind: "trash" },
};

describe("areaOfLocation", () => {
  it.each([
    ["home", "home"],
    ["inbox", "inbox"],
    ["my-day", "home"],
    ["team-issues", "issues"],
    ["issues-empty", "issues"],
    ["sprints", "issues"],
    ["team", "issues"],
    ["docs", "docs"],
    ["notes", "notes"],
    ["settings", "settings"],
    ["workspace", "settings"],
    ["calendar", "calendar"],
    ["trash", "issues"],
  ] as const)("puts a %s tab in the %s area", (kind, area) => {
    expect(areaOfLocation(EVERY_KIND[kind])).toBe(area);
  });

  it("reads no tab as Home, never as nothing", () => {
    expect(areaOfLocation(null)).toBe("home");
  });

  it("reads a kind it has no row for as Home, so a restored tab never blanks the rail", () => {
    expect(areaOfLocation({ kind: "from-the-future" } as never)).toBe("home");
  });
});

describe("teamIdOf", () => {
  it("names the team of the team screens and of nothing else", () => {
    expect(teamIdOf(issues("t2"))).toBe("t2");
    expect(teamIdOf({ kind: "team", teamId: "t3" })).toBe("t3");
    expect(teamIdOf({ kind: "sprints", teamId: "t4" })).toBe("t4");
    expect(teamIdOf({ kind: "home" })).toBeNull();
    expect(teamIdOf(null)).toBeNull();
  });
});

describe("areaPlace (a rail click and its G chord)", () => {
  const teamIds = ["t1", "t2"];

  it("sends Home, Docs, Notes and Settings to their one place", () => {
    const at = (area: Parameters<typeof areaPlace>[0]) =>
      areaPlace(area, { location: null, teamIds });
    expect(at("home")).toEqual({ kind: "home" });
    expect(at("inbox")).toEqual({ kind: "inbox" });
    expect(at("docs")).toEqual({ kind: "docs", docId: null, tab: "editor" });
    expect(at("notes")).toEqual({ kind: "notes", noteId: null });
    expect(at("settings")).toEqual({ kind: "settings" });
  });

  it("sends Issues to the team on screen, else to the first team", () => {
    expect(areaPlace("issues", { location: issues("t2"), teamIds })).toMatchObject({
      kind: "team-issues",
      teamId: "t2",
    });
    expect(areaPlace("issues", { location: { kind: "sprints", teamId: "t2" }, teamIds })).toEqual(
      expect.objectContaining({ teamId: "t2" }),
    );
    expect(areaPlace("issues", { location: { kind: "home" }, teamIds })).toMatchObject({
      teamId: "t1",
    });
  });

  it("carries the member's layout into the next team's issues", () => {
    expect(
      areaPlace("issues", { location: issues("t2", { layout: "board" }), teamIds }),
    ).toMatchObject({ layout: "board", peekIssueId: null });
  });

  it("sends Issues to the dedicated empty place for a member with no team, and opens Calendar with or without one", () => {
    expect(areaPlace("issues", { location: null, teamIds: [] })).toEqual({ kind: "issues-empty" });
    expect(areaPlace("issues", { location: { kind: "home" }, teamIds: [] })).toEqual({
      kind: "issues-empty",
    });
    expect(areaPlace("calendar", { location: null, teamIds })).toEqual({ kind: "calendar" });
    expect(areaPlace("calendar", { location: null, teamIds: [] })).toEqual({ kind: "calendar" });
  });

  it("keeps the team on screen when its scope left the access state, even with no teams left in the panel", () => {
    expect(areaPlace("issues", { location: issues("t9"), teamIds: [] })).toMatchObject({
      kind: "team-issues",
      teamId: "t9",
    });
    expect(
      areaPlace("issues", { location: { kind: "sprints", teamId: "t9" }, teamIds: [] }),
    ).toMatchObject({ kind: "team-issues", teamId: "t9" });
  });
});

describe("panelTargetOfLocation (the row a tab lights up)", () => {
  it("lights the matching row for each kind", () => {
    expect(panelTargetOfLocation({ kind: "inbox" })).toEqual({ kind: "inbox" });
    expect(panelTargetOfLocation({ kind: "my-day", view: "this-week" })).toEqual({
      kind: "this-week",
    });
    expect(panelTargetOfLocation({ kind: "my-day", view: "today" })).toEqual({ kind: "today" });
    expect(panelTargetOfLocation(issues("t1"))).toEqual({ kind: "team-issues", teamId: "t1" });
    expect(panelTargetOfLocation({ kind: "sprints", teamId: "t1" })).toEqual({
      kind: "team-sprints",
      teamId: "t1",
    });
    expect(panelTargetOfLocation({ kind: "team", teamId: "t1" })).toEqual({
      kind: "team",
      teamId: "t1",
    });
    expect(panelTargetOfLocation({ kind: "docs", docId: null, tab: "editor" })).toEqual({
      kind: "workspace-docs",
    });
    expect(
      panelTargetOfLocation({ kind: "docs", docId: null, tab: "editor", teamId: "t1" }),
    ).toEqual({ kind: "team-docs", teamId: "t1" });
  });

  it("lights Views for a named view of a team's issues, and Issues for All issues", () => {
    expect(panelTargetOfLocation(issues("t1", { view: "my-active-work" }))).toEqual({
      kind: "team-views",
      teamId: "t1",
    });
    expect(panelTargetOfLocation(issues("t1", { view: "all-issues" }))).toEqual({
      kind: "team-issues",
      teamId: "t1",
    });
  });

  it("lights nothing for no tab, and for the Calendar only the sprint the shell selected", () => {
    expect(panelTargetOfLocation(null)).toBeNull();
    expect(panelTargetOfLocation({ kind: "calendar" })).toBeNull();
    expect(panelTargetOfLocation({ kind: "calendar" }, "s1")).toEqual({
      kind: "calendar-sprint",
      sprintId: "s1",
    });
    // A selection left over from the Calendar lights no row on another screen.
    expect(panelTargetOfLocation({ kind: "home" }, "s1")).toEqual({ kind: "home" });
  });

  it("lights the Trash row on the Trash, and that row leads there", () => {
    expect(panelTargetOfLocation({ kind: "trash" })).toEqual({ kind: "trash" });
    expect(placeOfPanelTarget({ kind: "trash" }, { location: null, teamIds: [] })).toEqual({
      kind: "trash",
    });
  });

  it("lights no row for the no-team Issues place", () => {
    expect(panelTargetOfLocation({ kind: "issues-empty" })).toBeNull();
  });

  it("answers for every kind a tab can hold", () => {
    for (const location of Object.values(EVERY_KIND)) {
      expect(() => panelTargetOfLocation(location)).not.toThrow();
    }
  });
});

describe("placeOfPanelTarget (a panel row click)", () => {
  const context = { location: issues("t1", { layout: "board" }), teamIds: ["t1", "t2"] };

  it("opens another team's issues in the layout the member uses", () => {
    expect(placeOfPanelTarget({ kind: "inbox" }, context)).toEqual({ kind: "inbox" });
    expect(placeOfPanelTarget({ kind: "team-issues", teamId: "t2" }, context)).toEqual({
      kind: "team-issues",
      teamId: "t2",
      layout: "board",
      peekIssueId: null,
    });
  });

  it("opens the Calendar for a sprint row; the shell selects the sprint", () => {
    expect(placeOfPanelTarget({ kind: "calendar-sprint", sprintId: "s1" }, context)).toEqual({
      kind: "calendar",
    });
  });

  it("opens Views as the preset every member has", () => {
    expect(placeOfPanelTarget({ kind: "team-views", teamId: "t2" }, context)).toMatchObject({
      kind: "team-issues",
      teamId: "t2",
      view: VIEWS_ROW_PRESET,
    });
  });

  it("opens Workspace and Teams as the one Workspace page", () => {
    expect(placeOfPanelTarget({ kind: "workspace" }, context)).toEqual({ kind: "workspace" });
    expect(placeOfPanelTarget({ kind: "teams" }, context)).toEqual({ kind: "workspace" });
  });

  it("opens the Agents row on its settings page", () => {
    expect(placeOfPanelTarget({ kind: "agents" }, context)).toEqual({
      kind: "settings",
      page: "agents",
    });
  });

  it("opens no tab for a row that is not a desktop place", () => {
    for (const kind of ["general", "members", "integrations", "usage"] as const) {
      expect(placeOfPanelTarget({ kind }, context)).toBeNull();
    }
    // A pin the panel no longer lists leads nowhere.
    expect(placeOfPanelTarget({ kind: "pin", pinId: "gone" }, context)).toBeNull();
  });

  it("opens Home on the panel's filter", () => {
    expect(placeOfPanelTarget({ kind: "filter", filter: "assigned" }, context)).toEqual({
      kind: "home",
      filter: "assigned",
    });
    expect(placeOfPanelTarget({ kind: "filter", filter: "created" }, context)).toEqual({
      kind: "home",
      filter: "created",
    });
    expect(panelTargetOfLocation({ kind: "home", filter: "created" })).toEqual({
      kind: "filter",
      filter: "created",
    });
    expect(panelTargetOfLocation({ kind: "home" })).toEqual({ kind: "home" });
  });

  describe("pins", () => {
    const pin = (ref: HomePin["ref"], ...teamIds: string[]): HomePin => ({
      id: "p",
      label: "Pin",
      ref,
      teamIds,
    });
    const at = (found: HomePin) =>
      placeOfPanelTarget({ kind: "pin", pinId: "p" }, { ...context, pins: [found] });

    it("opens a team, and a team's view or preset, on that team's issues", () => {
      expect(at(pin({ kind: "team", teamId: "t2" }, "t2"))).toMatchObject({
        kind: "team-issues",
        teamId: "t2",
      });
      expect(at(pin({ kind: "view", id: "v1" }, "t2"))).toMatchObject({
        teamId: "t2",
        view: "v1",
      });
      expect(at(pin({ kind: "preset", id: "active" }, "t2"))).toMatchObject({
        teamId: "t2",
        view: "active",
      });
    });

    it("opens a private view in the first team", () => {
      expect(at(pin({ kind: "view", id: "v9" }))).toMatchObject({
        teamId: context.teamIds[0],
        view: "v9",
      });
      expect(
        placeOfPanelTarget(
          { kind: "pin", pinId: "p" },
          { ...context, teamIds: [], pins: [pin({ kind: "view", id: "v9" })] },
        ),
      ).toBeNull();
    });

    it("opens a private view in the first team its filters name that the member has", () => {
      expect(at(pin({ kind: "view", id: "v9" }, "t9", "t2"))).toMatchObject({
        teamId: "t2",
        view: "v9",
      });
    });

    it("opens nothing for a pin whose teams the member has none of", () => {
      expect(at(pin({ kind: "view", id: "v9" }, "t9"))).toBeNull();
      expect(at(pin({ kind: "team", teamId: "t9" }, "t9"))).toBeNull();
    });

    it("maps the personal presets to their screens", () => {
      expect(at(pin({ kind: "preset", id: "today" }))).toEqual({ kind: "my-day", view: "today" });
      expect(at(pin({ kind: "preset", id: "this-week" }))).toEqual({
        kind: "my-day",
        view: "this-week",
      });
      expect(at(pin({ kind: "preset", id: "my-active-work" }))).toEqual({
        kind: "home",
        filter: "assigned",
      });
    });
  });
});
