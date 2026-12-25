import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import type { DesktopLocation } from "../desktop-location";
import { tabTitle, tabTitleState, type TitleRows } from "../tab-title";

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
): LocalRow => ({
  table,
  id,
  scopeKey,
  rev: 1,
  data: { id, ...data },
});

const rows: TitleRows = {
  workspace: row("workspaces", "w1", "ws", { issuePrefix: "RUM" }),
  teams: [row("teams", "t1", "ws", { key: "ENG", name: "Engineering" })],
  issues: [
    row("issues", "i1", "team:t1", { teamId: "t1", title: "Fix", number: 7 }),
    row("issues", "i4", "team:t1", { teamId: "t1", title: "Offline" }),
  ],
  warm: new Set(["ws", "team:t1"]),
};
const team = (peekIssueId: string | null, teamId = "t1"): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});

describe("tabTitle", () => {
  it("names Settings and Inbox", () => {
    expect(tabTitle({ kind: "settings" }, rows)).toBe("Settings");
    expect(tabTitleState({ kind: "settings" }, rows, { settings: "Ajustes" }).title).toBe(
      "Ajustes",
    );
    expect(tabTitle({ kind: "inbox" }, rows)).toBe("Inbox");
  });

  it("names the no-team Issues place", () => {
    expect(tabTitle({ kind: "issues-empty" }, rows)).toBe("Issues");
  });

  it("is the team name, plus the issue key while a peek is open", () => {
    expect(tabTitle(team(null), rows)).toBe("Engineering");
    expect(tabTitle(team("i1"), rows)).toBe("Engineering · RUM-7");
  });

  it("adds the view's name so two views of one team read apart", () => {
    const on = (view: string, peek: string | null = null) =>
      ({ ...team(peek), view }) as DesktopLocation;
    const withViews: TitleRows = {
      ...rows,
      views: [
        row("views", "v1", "user:m1", { name: "Urgent only" }),
        row("views", "v2", "user:m1", { name: "Old", archivedAt: 3 }),
      ],
    };
    expect(tabTitle(on("active"), withViews)).toBe("Engineering · Active");
    expect(tabTitle(on("agent-leases"), rows)).toBe("Engineering · Agent leases");
    expect(tabTitle(on("v1"), withViews)).toBe("Engineering · Urgent only");
  });

  it("names the team alone for All issues and for a view that is unknown or archived", () => {
    const on = (view: string) => ({ ...team(null), view }) as DesktopLocation;
    const withViews: TitleRows = {
      ...rows,
      views: [row("views", "v2", "user:m1", { name: "Old", archivedAt: 3 })],
    };
    expect(tabTitle(on("all-issues"), withViews)).toBe("Engineering");
    expect(tabTitle(on("today"), withViews)).toBe("Engineering");
    expect(tabTitle(on("v2"), withViews)).toBe("Engineering");
    expect(tabTitle(on("never"), withViews)).toBe("Engineering");
    expect(tabTitle(on("v1"), rows)).toBe("Engineering");
  });

  it("prefers the open issue's key over the view", () => {
    expect(tabTitle({ ...team("i1"), view: "active" } as DesktopLocation, rows)).toBe(
      "Engineering · RUM-7",
    );
  });

  it("says an issue the server has not numbered is not synced yet", () => {
    expect(tabTitle(team("i4"), rows)).toBe("Engineering · Not synced yet");
  });

  it("falls back to the team name when the peeked issue is gone or its scope was lost", () => {
    expect(tabTitle(team("gone"), rows)).toBe("Engineering");
    const lost = { ...rows, warm: new Set(["ws"]) };
    expect(tabTitle(team("i1", "t1"), lost)).toBe("Unavailable");
    const elsewhere = {
      ...rows,
      issues: [row("issues", "i1", "team:t9", { teamId: "t9", title: "Moved", number: 7 })],
    };
    expect(tabTitle(team("i1"), elsewhere)).toBe("Engineering");
  });

  it("says Unavailable for a team the member lost or that the replica never had", () => {
    expect(tabTitle(team(null, "t1"), { ...rows, warm: new Set(["ws"]) })).toBe("Unavailable");
    expect(tabTitle(team(null, "t9"), rows)).toBe("Unavailable");
  });

  it("does not call a team unavailable while the access state is still loading", () => {
    expect(tabTitle(team(null), { ...rows, warm: undefined })).toBe("Engineering");
  });

  it("falls back to the team key, then Unavailable, when the name is missing", () => {
    const noName = { ...rows, teams: [row("teams", "t1", "ws", { key: "ENG" })] };
    expect(tabTitle(team(null), noName)).toBe("ENG");
    const bare = { ...rows, teams: [row("teams", "t1", "ws", {})] };
    expect(tabTitle(team(null), bare)).toBe("Unavailable");
  });
});

describe("my-day tab titles", () => {
  it("names the view", () => {
    expect(tabTitle({ kind: "my-day", view: "today" }, rows)).toBe("Today");
    expect(tabTitle({ kind: "my-day", view: "this-week" }, rows)).toBe("This week");
  });
});

describe("docs tab titles", () => {
  const withDocs: TitleRows = {
    ...rows,
    docs: [row("docs", "d1", "ws", { title: "Handbook" }), row("docs", "d2", "ws", { title: "" })],
  };
  it("titles a doc tab with the doc, and the table with its name", () => {
    expect(tabTitle({ kind: "docs", docId: "d1", tab: "editor" }, withDocs)).toBe("Handbook");
    expect(tabTitle({ kind: "docs", docId: null, tab: "table" }, withDocs)).toBe("Knowledge bank");
  });
  it("calls a doc with no title Untitled, as the editor does", () => {
    expect(tabTitle({ kind: "docs", docId: "d2", tab: "editor" }, withDocs)).toBe("Untitled");
  });
  it("falls back to Docs for no doc or a doc that is not on this device", () => {
    expect(tabTitle({ kind: "docs", docId: null, tab: "editor" }, withDocs)).toBe("Docs");
    expect(tabTitle({ kind: "docs", docId: "gone", tab: "editor" }, rows)).toBe("Docs");
  });
});

describe("tabTitle of the directory pages", () => {
  it("names the Workspace page", () => {
    expect(tabTitle({ kind: "workspace" }, rows)).toBe("Workspace");
  });

  it("names a team's overview apart from its issues", () => {
    expect(tabTitle({ kind: "team", teamId: "t1" }, rows)).toBe("Engineering · Overview");
  });

  it("does not need the team's scope: the roster is in the workspace scope", () => {
    expect(tabTitle({ kind: "team", teamId: "t1" }, { ...rows, warm: new Set(["ws"]) })).toBe(
      "Engineering · Overview",
    );
  });

  it("reads Unavailable for a team that is gone", () => {
    expect(tabTitle({ kind: "team", teamId: "gone" }, rows)).toBe("Unavailable");
  });
});

describe("sprints tab titles", () => {
  it("names the team and the screen", () => {
    expect(tabTitle({ kind: "sprints", teamId: "t1" }, rows)).toBe("Engineering · Sprints");
  });

  it("says Unavailable for a team that is not on this device", () => {
    expect(tabTitle({ kind: "sprints", teamId: "gone" }, rows)).toBe("Unavailable");
  });
});
