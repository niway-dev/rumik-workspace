import { describe, expect, it } from "vitest";
import { AREA_IDS, areasForApp } from "./areas";
import {
  buildAreaPanel,
  DEFAULT_PANEL_COPY,
  samePanelTarget,
  type AreaPanelInput,
  type PanelItem,
  type PanelModel,
} from "./area-panel";

const teams = [
  { id: "t1", key: "ENG", name: "Engineering" },
  { id: "t2", key: "DES", name: "Design" },
];

function build(input: Partial<AreaPanelInput> & Pick<AreaPanelInput, "area">): PanelModel {
  return buildAreaPanel({ app: "web", teams, current: null, ...input });
}

function labels(model: PanelModel): string[] {
  const out: string[] = [];
  const walk = (item: PanelItem) => {
    out.push(item.label);
    if (item.kind === "group") item.children.forEach(walk);
  };
  for (const section of model.sections) {
    if (section.label !== undefined) out.push(section.label);
    section.items.forEach(walk);
  }
  return out;
}

describe("buildAreaPanel", () => {
  it("builds a model for every area, and never says Cycle", () => {
    for (const area of AREA_IDS) {
      for (const app of ["web", "desktop"] as const) {
        const model = build({ area, app, isAdmin: true });
        expect(model.area).toBe(area);
        expect(model.title.length).toBeGreaterThan(0);
        expect(labels(model).join("|")).not.toMatch(/cycle/i);
      }
    }
  });

  it("names every rail area in the copy", () => {
    for (const area of areasForApp("desktop")) {
      expect(DEFAULT_PANEL_COPY.areas[area.id]).toBe(area.label);
    }
  });

  it("Home lists Today, Assigned to me and Created by me with counts, then the pins", () => {
    const model = build({
      area: "home",
      homeCounts: { today: 3, assigned: 7 },
      pins: [{ id: "p1", label: "Roadmap" }],
    });
    const mine = model.sections[0]!.items;
    expect(mine.map((item) => item.label)).toEqual(["Today", "Assigned to me", "Created by me"]);
    expect(mine.map((item) => (item.kind === "link" ? item.count : "x"))).toEqual([
      3,
      7,
      undefined,
    ]);
    expect(model.sections[1]).toMatchObject({ id: "pins", items: [{ label: "Roadmap" }] });
  });

  it("Home lists the two Home screens that exist while the filters are off", () => {
    const model = build({ area: "home", homeFilters: false, homeCounts: { today: 2 } });
    expect(labels(model)).toEqual(["My work", "Today", "This week"]);
    expect(model.sections[0]!.items[1]).toMatchObject({ target: { kind: "this-week" } });
  });

  it("Home omits the pins section when the member has none", () => {
    expect(build({ area: "home" }).sections.map((s) => s.id)).toEqual(["my-work"]);
  });

  it("Issues lists Agents, then each team with Issues, Sprints and Views", () => {
    const model = build({ area: "issues", openIssues: new Map([["t1", 12]]) });
    expect(model.sections.map((s) => s.id)).toEqual(["workspace", "teams"]);
    const group = model.sections[1]!.items[0]!;
    expect(group).toMatchObject({ kind: "group", teamId: "t1", label: "Engineering", open: false });
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.children.map((c) => c.label)).toEqual(["Issues", "Sprints", "Views"]);
    expect(group.children[0]!.count).toBe(12);
    expect(group.children[1]!.count).toBeUndefined();
  });

  it("Issues opens and selects the team that is on screen", () => {
    const model = build({ area: "issues", current: { kind: "team-sprints", teamId: "t2" } });
    const [first, second] = model.sections[1]!.items;
    expect(first).toMatchObject({ open: false });
    expect(second).toMatchObject({ open: true });
    if (second!.kind !== "group") throw new Error("expected a group");
    expect(second!.children.map((c) => c.selected)).toEqual([false, true, false]);
  });

  it("Issues drops the Sprints row when the app has no Sprints screen", () => {
    const group = build({ area: "issues", sprints: false }).sections[1]!.items[0]!;
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.children.map((c) => c.label)).toEqual(["Issues", "Views"]);
  });

  it("Docs and Notes hand the panel to their own screen", () => {
    expect(build({ area: "docs" })).toMatchObject({ slot: "docs-explorer", sections: [] });
    expect(build({ area: "notes", app: "desktop" })).toMatchObject({ slot: "notes-list" });
    expect(build({ area: "home" }).slot).toBeNull();
  });

  it.each(["issues", "docs"] as const)("%s has Trash at the foot, in both apps", (area) => {
    for (const app of ["web", "desktop"] as const) {
      expect(build({ area, app }).foot).toMatchObject([
        { label: "Trash", target: { kind: "trash" } },
      ]);
    }
  });

  it("no other area has a foot", () => {
    for (const area of ["home", "inbox", "notes", "calendar", "settings"] as const) {
      expect(build({ area }).foot).toEqual([]);
    }
  });

  it("Calendar lists the member's teams", () => {
    expect(labels(build({ area: "calendar" }))).toEqual(["Teams", "Engineering", "Design"]);
  });

  it("Calendar lists each team open with its sprints, and selects the one on screen", () => {
    const model = build({
      area: "calendar",
      calendar: [
        {
          teamId: "t1",
          sprints: [
            { id: "s1", label: "Sprint 1" },
            { id: "s2", label: "Sprint 2" },
          ],
        },
        { teamId: "t2", sprints: [] },
      ],
      current: { kind: "calendar-sprint", sprintId: "s2" },
    });
    expect(labels(model)).toEqual(["Teams", "Engineering", "Sprint 1", "Sprint 2", "Design"]);
    const [engineering, design] = model.sections[0]!.items;
    if (engineering?.kind !== "group" || design?.kind !== "group") throw new Error("groups");
    expect(engineering.open).toBe(true);
    expect(design.children).toEqual([]);
    expect(engineering.children.map((child) => child.kind === "link" && child.selected)).toEqual([
      false,
      true,
    ]);
    expect(engineering.children[0]).toMatchObject({
      target: { kind: "calendar-sprint", sprintId: "s1" },
      level: 1,
    });
  });

  it("Settings on the web shows the admin pages to admins only", () => {
    const rows = (isAdmin: boolean) =>
      build({ area: "settings", isAdmin }).sections[1]!.items.map((i) => i.label);
    expect(rows(false)).toEqual(["Workspace", "Teams"]);
    expect(rows(true)).toEqual([
      "Workspace",
      "Teams",
      "General",
      "Members",
      "Integrations",
      "Usage & Quotas",
    ]);
  });

  it("Settings on the desktop has no web-only pages", () => {
    const model = build({ area: "settings", app: "desktop", isAdmin: true });
    expect(model.sections[1]!.items.map((i) => i.label)).toEqual(["Workspace", "Teams"]);
  });

  it("hands Settings to the settings slot only when the app asks for it", () => {
    expect(build({ area: "settings" }).slot).toBeNull();
    const model = build({ area: "settings", settingsSlot: true });
    expect(model.slot).toBe("settings");
    expect(model.sections).toEqual([]);
  });

  it("takes each app's translations and keeps the rest English", () => {
    const model = build({
      area: "home",
      copy: { today: "Hoy", areas: { home: "Inicio" } },
    });
    expect(model.title).toBe("Inicio");
    expect(model.sections[0]!.items.map((i) => i.label)).toEqual([
      "Hoy",
      "Assigned to me",
      "Created by me",
    ]);
  });

  it("is pure: the same input yields an equal model", () => {
    const input: AreaPanelInput = { area: "issues", app: "web", teams, current: null };
    expect(buildAreaPanel(input)).toEqual(buildAreaPanel(input));
  });
});

describe("samePanelTarget", () => {
  it("matches team targets on the team id and filters on the filter", () => {
    expect(
      samePanelTarget({ kind: "team-issues", teamId: "a" }, { kind: "team-issues", teamId: "a" }),
    ).toBe(true);
    expect(
      samePanelTarget({ kind: "team-issues", teamId: "a" }, { kind: "team-issues", teamId: "b" }),
    ).toBe(false);
    expect(
      samePanelTarget(
        { kind: "filter", filter: "created" },
        { kind: "filter", filter: "assigned" },
      ),
    ).toBe(false);
    expect(samePanelTarget(null, { kind: "agents" })).toBe(false);
    expect(samePanelTarget({ kind: "agents" }, { kind: "usage" })).toBe(false);
  });
});
