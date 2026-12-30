import { describe, expect, it } from "vitest";
import {
  findSettingsPage,
  SETTINGS,
  SETTINGS_PAGES,
  visibleSettings,
  type SettingsViewer,
} from "./registry";

const teams = [
  { id: "core", name: "Core", key: "COR", canManage: true, isMember: true },
  { id: "ops", name: "Ops", key: "OPS", canManage: false, isMember: false },
];

const view = (viewer: Partial<SettingsViewer>) =>
  visibleSettings({ app: "web", signedIn: true, role: "member", teams, ...viewer });

const pageIds = (viewer: Partial<SettingsViewer>) => view(viewer).pages.map((page) => page.id);

describe("the settings registry", () => {
  it("gives every page and every setting its own id", () => {
    const pages = SETTINGS_PAGES.map((page) => page.id);
    const settings = SETTINGS.map((setting) => setting.id);
    expect(new Set(pages).size).toBe(pages.length);
    expect(new Set(settings).size).toBe(settings.length);
  });

  it("puts every setting on a page that exists, and leaves no page empty", () => {
    const pages = new Set(SETTINGS_PAGES.map((page) => page.id));
    for (const setting of SETTINGS) expect(pages).toContain(setting.page);
    for (const page of pages) {
      expect(SETTINGS.filter((setting) => setting.page === page).length).toBeGreaterThan(0);
    }
  });

  it("never shows a desktop-only page or setting on the web", () => {
    const web = view({ role: "owner" });
    const ids = web.pages.flatMap((page) => [page.id, ...page.settings.map((s) => s.id)]);
    expect(ids).not.toContain("notes");
    expect(ids).not.toContain("ai");
    expect(ids).not.toContain("mirror-folder");
    expect(ids).not.toContain("global-shortcut-new-note");
  });

  it("offers the theme on both apps", () => {
    for (const app of ["web", "desktop"] as const) {
      expect(view({ app }).pages.flatMap((page) => page.settings.map((s) => s.id))).toContain(
        "theme",
      );
    }
  });

  it("shows a signed-out desktop only what stays on the device", () => {
    const visible = view({ app: "desktop", signedIn: false, role: null });
    expect(visible.pages.map((page) => page.id)).toEqual([
      "preferences",
      "shortcuts",
      "notes",
      "ai",
    ]);
    expect(visible.pages[0]!.settings.map((setting) => setting.id)).toEqual([
      "theme",
      "language",
      "text-size",
      "reading-font",
      "app-updates",
    ]);
    expect(visible.teams).toEqual([]);
  });

  it("keeps integrations and usage for admins", () => {
    expect(pageIds({ role: "member" })).not.toContain("integrations");
    expect(pageIds({ role: "member" })).not.toContain("usage");
    expect(pageIds({ role: "admin" })).toEqual(expect.arrayContaining(["integrations", "usage"]));
  });

  it("shows pending invitations only to admins", () => {
    const members = (role: "owner" | "admin" | "member") =>
      findSettingsPage(view({ role }), { page: "members" })!.page.settings.map((s) => s.id);
    expect(members("member")).not.toContain("invitations");
    expect(members("member")).toContain("people");
    expect(members("admin")).toContain("invitations");
    expect(members("owner")).toContain("invitations");
  });

  it("marks the pages the desktop opens in the browser", () => {
    const opens = (app: "web" | "desktop") =>
      view({ app, role: "owner" })
        .pages.filter((page) => page.opensBrowser)
        .map((page) => page.id);
    expect(opens("desktop")).toEqual(["accounts", "integrations", "usage"]);
    expect(opens("web")).toEqual([]);
  });

  it("lists the teams the viewer is in or manages", () => {
    expect(view({}).teams.map((team) => team.id)).toEqual(["core"]);
    const managed = view({ teams: teams.map((team) => ({ ...team, canManage: true })) });
    expect(managed.teams.map((team) => team.id)).toEqual(["core", "ops"]);
  });

  it("offers join requests only to someone who manages the team", () => {
    const requests = (canManage: boolean) =>
      view({ teams: [{ ...teams[0]!, canManage }] })
        .teams[0]!.pages.flatMap((page) => page.settings)
        .some((setting) => setting.id === "team-join-requests");
    expect(requests(true)).toBe(true);
    expect(requests(false)).toBe(false);
  });

  it("finds the page a target names only when the viewer can open it", () => {
    const visible = view({});
    expect(findSettingsPage(visible, { page: "usage" })).toBeNull();
    expect(findSettingsPage(visible, { page: "team-labels", teamId: "ops" })).toBeNull();
    expect(findSettingsPage(visible, { page: "team-labels", teamId: "core" })?.team?.name).toBe(
      "Core",
    );
  });
});
