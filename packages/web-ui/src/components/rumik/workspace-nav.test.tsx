import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SyncStatus } from "./sync-status";
import {
  RumikSidebar,
  RumikSidebarFooter,
  RumikSidebarSwitcher,
  RumikSidebarThemeToggle,
} from "./sidebar";
import { RumikSidebarNav, type NavResolver } from "./sidebar-nav";
import { buildWorkspaceNav, sameTarget, type WorkspaceNavInput } from "./workspace-nav";

const teams = [
  { id: "t1", key: "CORE", name: "Core" },
  { id: "t2", key: "DS", name: "Design" },
];

const webOptions = { home: true, settings: true, integrations: true, usage: true };
const desktopOptions = { home: false, settings: true, integrations: false, usage: false };

const base: WorkspaceNavInput = {
  teams,
  openIssues: new Map([["t1", 7]]),
  draft: { id: "d1", name: "Auth refactor", count: 3, teamId: "t1" },
  current: null,
  options: webOptions,
};

/** The model as plain data, so two builds compare by value. */
const labelsOf = (sections: ReturnType<typeof buildWorkspaceNav>) =>
  sections.map((section) => ({
    id: section.id,
    label: section.label,
    entries: section.entries.map((entry) =>
      entry.kind === "team"
        ? { team: entry.label, children: entry.children.map((child) => child.label) }
        : { link: entry.label, count: entry.count },
    ),
  }));

describe("buildWorkspaceNav", () => {
  it("returns the same model for the same input", () => {
    expect(buildWorkspaceNav(base)).toEqual(buildWorkspaceNav(base));
  });

  it("takes the app's words for the rows and sections, and keeps English for the rest", () => {
    const sections = labelsOf(
      buildWorkspaceNav({
        ...base,
        options: desktopOptions,
        copy: { today: "Hoy", teams: "Equipos", issues: "Incidencias", settings: "Ajustes" },
      }),
    );

    expect(sections.map((section) => section.label)).toEqual([
      undefined,
      "Equipos",
      "Private drafts",
      "Workspace",
    ]);
    expect(sections[0]?.entries[0]).toEqual({ link: "Hoy", count: undefined });
    expect(sections[0]?.entries[1]).toEqual({ link: "This week", count: undefined });
    expect(sections[1]?.entries[0]).toEqual({ team: "Core", children: ["Incidencias", "Docs"] });
    expect(sections[3]?.entries).toEqual([{ link: "Ajustes", count: undefined }]);
  });

  it("gives the desktop the web's shared rows in the same order, without the web-only screens", () => {
    const web = labelsOf(buildWorkspaceNav(base));
    const desktop = labelsOf(buildWorkspaceNav({ ...base, options: desktopOptions }));

    expect(web.map((section) => section.label)).toEqual([
      undefined,
      "Teams",
      "Private drafts",
      "Workspace",
    ]);
    // The web adds Home at the top and Integrations and Usage under Workspace; the rest is shared.
    expect(desktop[0]?.entries).toEqual([
      { link: "Today", count: undefined },
      { link: "This week", count: undefined },
      { link: "Workspace Docs", count: undefined },
      { link: "Agents", count: undefined },
    ]);
    expect(web[0]?.entries.slice(1)).toEqual(desktop[0]?.entries);
    expect(desktop.map((section) => section.label)).toEqual([
      undefined,
      "Teams",
      "Private drafts",
      "Workspace",
    ]);
    expect(desktop[3]?.entries).toEqual([{ link: "Settings", count: undefined }]);
  });

  it("lists Issues with the open count and Docs under each team", () => {
    const [, teamsSection] = buildWorkspaceNav(base);
    const core = teamsSection?.entries[0];
    expect(
      core?.kind === "team" && core.children.map((child) => [child.label, child.count]),
    ).toEqual([
      ["Issues", 7],
      ["Docs", undefined],
    ]);
    const design = teamsSection?.entries[1];
    expect(design?.kind === "team" && design.children[0]?.count).toBeUndefined();
  });

  it("lists a Notes row after Workspace Docs only for an app that has the screen", () => {
    const topLabels = (notes: boolean) =>
      buildWorkspaceNav({
        ...base,
        current: { kind: "notes" },
        options: { ...base.options, notes },
      })[0]?.entries.map((entry) => (entry.kind === "link" ? [entry.label, entry.selected] : []));
    expect(topLabels(false)?.map(([label]) => label)).not.toContain("Notes");
    const labels = topLabels(true);
    const at = labels?.findIndex(([label]) => label === "Workspace Docs") ?? -1;
    expect(labels?.[at + 1]).toEqual(["Notes", true]);
    expect(sameTarget({ kind: "notes" }, { kind: "notes" })).toBe(true);
    expect(sameTarget({ kind: "notes" }, { kind: "workspace-docs" })).toBe(false);
  });

  it("lists a Sprints row between Issues and Docs only for an app that has the screen", () => {
    const labelsOfTeam = (sprints: boolean) => {
      const [, teams] = buildWorkspaceNav({
        ...base,
        current: { kind: "team-sprints", teamId: "t2" },
        options: { ...base.options, sprints },
      });
      return teams?.entries.map((entry) =>
        entry.kind === "team" ? entry.children.map((child) => [child.label, child.selected]) : [],
      );
    };
    expect(labelsOfTeam(false)?.[1]?.map(([label]) => label)).toEqual(["Issues", "Docs"]);
    expect(labelsOfTeam(true)?.[1]).toEqual([
      ["Issues", false],
      ["Sprints", true],
      ["Docs", false],
    ]);
    expect(
      sameTarget({ kind: "team-sprints", teamId: "a" }, { kind: "team-sprints", teamId: "b" }),
    ).toBe(false);
  });

  it("opens the team that holds the current place and selects that row", () => {
    const sections = buildWorkspaceNav({ ...base, current: { kind: "team-docs", teamId: "t2" } });
    const [, teamsSection] = sections;
    const design = teamsSection?.entries[1];
    expect(design?.kind === "team" && design.open).toBe(true);
    expect(design?.kind === "team" && design.children[1]?.selected).toBe(true);
  });

  it("lists an Overview row first under each team only for an app that has the pages", () => {
    const [, plain] = buildWorkspaceNav(base);
    const plainCore = plain?.entries[0];
    expect(plainCore?.kind === "team" && plainCore.children.map((child) => child.label)).toEqual([
      "Issues",
      "Docs",
    ]);

    const sections = buildWorkspaceNav({
      ...base,
      options: { ...webOptions, directory: true },
      current: { kind: "team", teamId: "t2" },
    });
    const [, withPages] = sections;
    const core = withPages?.entries[0];
    expect(core?.kind === "team" && core.children.map((child) => child.label)).toEqual([
      "Overview",
      "Issues",
      "Docs",
    ]);
    const design = withPages?.entries[1];
    expect(design?.kind === "team" && design.open).toBe(true);
    expect(design?.kind === "team" && design.children[0]?.selected).toBe(true);
    expect(design?.kind === "team" && design.children[0]?.target).toEqual({
      kind: "team",
      teamId: "t2",
    });
  });

  it("compares the new place targets", () => {
    expect(sameTarget({ kind: "workspace" }, { kind: "workspace" })).toBe(true);
    expect(sameTarget({ kind: "workspace" }, { kind: "home" })).toBe(false);
    expect(sameTarget({ kind: "general" }, { kind: "general" })).toBe(true);
    expect(sameTarget({ kind: "general" }, { kind: "settings" })).toBe(false);
    expect(sameTarget({ kind: "team", teamId: "a" }, { kind: "team", teamId: "a" })).toBe(true);
    expect(sameTarget({ kind: "team", teamId: "a" }, { kind: "team", teamId: "b" })).toBe(false);
    expect(sameTarget({ kind: "team", teamId: "a" }, { kind: "team-issues", teamId: "a" })).toBe(
      false,
    );
  });

  it("adds General before Settings in the Workspace section when enabled", () => {
    const sections = buildWorkspaceNav({
      ...base,
      current: { kind: "general" },
      options: { ...webOptions, general: true },
      copy: { settings: "Members" },
    });
    const workspace = sections.find((section) => section.id === "workspace");
    expect(
      workspace?.entries.map((entry) =>
        entry.kind === "link"
          ? { id: entry.id, label: entry.label, icon: entry.icon, selected: entry.selected }
          : null,
      ),
    ).toEqual([
      { id: "general", label: "General", icon: "settings", selected: true },
      { id: "settings", label: "Members", icon: "team", selected: false },
      { id: "integrations", label: "Integrations", icon: "integrations", selected: false },
      { id: "usage", label: "Usage & Quotas", icon: "usage", selected: false },
    ]);
  });

  it("hides the draft when it has no ops or its team is not listed", () => {
    expect(buildWorkspaceNav({ ...base, draft: null }).map((s) => s.id)).not.toContain("drafts");
    expect(
      buildWorkspaceNav({ ...base, draft: { id: "d", name: "x", count: 1, teamId: "gone" } }).map(
        (s) => s.id,
      ),
    ).not.toContain("drafts");
    expect(
      buildWorkspaceNav({ ...base, draft: { id: "d", name: "x", count: 0, teamId: "t1" } }).map(
        (s) => s.id,
      ),
    ).not.toContain("drafts");
  });

  it("marks the one row whose target is the current place", () => {
    const sections = buildWorkspaceNav({ ...base, current: { kind: "today" } });
    const selected = sections
      .flatMap((s) => s.entries)
      .filter((e) => e.kind === "link" && e.selected);
    expect(selected.map((e) => e.kind === "link" && e.label)).toEqual(["Today"]);
  });

  it("selects only the team's Issues row when the drafts row shares that target", () => {
    const sections = buildWorkspaceNav({
      ...base,
      current: { kind: "team-issues", teamId: "t1" },
    });
    const selected = sections
      .flatMap((s) => s.entries)
      .flatMap((e) => (e.kind === "team" ? e.children : [e]))
      .filter((e) => e.kind === "link" && e.selected);
    expect(selected.map((e) => e.kind === "link" && e.id)).toEqual(["t1:issues"]);
  });

  it("compares team targets by team id", () => {
    expect(
      sameTarget({ kind: "team-issues", teamId: "a" }, { kind: "team-issues", teamId: "a" }),
    ).toBe(true);
    expect(
      sameTarget({ kind: "team-issues", teamId: "a" }, { kind: "team-issues", teamId: "b" }),
    ).toBe(false);
    expect(
      sameTarget({ kind: "team-issues", teamId: "a" }, { kind: "team-docs", teamId: "a" }),
    ).toBe(false);
    expect(sameTarget(null, { kind: "today" })).toBe(false);
  });
});

describe("RumikSidebarFooter", () => {
  it("shows the sync status once, with the theme toggle on the right", () => {
    const onChange = vi.fn();
    render(
      <RumikSidebar>
        <RumikSidebarFooter
          trailing={<RumikSidebarThemeToggle theme="system" onChange={onChange} />}
        >
          <SyncStatus state="synced" label="Synced · r5 · 0 ms" />
        </RumikSidebarFooter>
      </RumikSidebar>,
    );

    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByText("Synced · r5 · 0 ms")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Theme: System/ }));
    expect(onChange).toHaveBeenCalledWith("light");
  });
});

describe("RumikSidebarNav", () => {
  const resolve: NavResolver = () => ({ onClick: () => {} });

  it("collapses and expands a team's children", () => {
    render(<RumikSidebarNav sections={buildWorkspaceNav(base)} resolve={resolve} />);

    // Nothing is selected, so the teams start closed.
    expect(screen.queryByText("Issues")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Core" }));
    expect(screen.getByText("Issues")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Core" }));
    expect(screen.queryByText("Issues")).not.toBeInTheDocument();
  });
});

describe("RumikSidebarSwitcher", () => {
  it("is one menu trigger without a name link", () => {
    render(
      <RumikSidebarSwitcher name="Niway">
        <span>row</span>
      </RumikSidebarSwitcher>,
    );
    expect(screen.getByRole("button", { name: "Workspace menu" })).toHaveTextContent("Niway");
  });

  it("opens the Workspace page from the name and the menu from the chevron", () => {
    const onOpen = vi.fn();
    render(
      <RumikSidebarSwitcher name="Niway" nameLink={{ onClick: onOpen }}>
        <span>row</span>
      </RumikSidebarSwitcher>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Niway" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Workspace menu" })).not.toHaveTextContent("Niway");
  });
});
