import { describe, expect, it } from "vitest";
import {
  dedupKey,
  parseLocation,
  rootKey,
  sameLocation,
  type DesktopLocation,
} from "../desktop-location";

const team = (teamId: string, peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId,
  layout: "list",
  peekIssueId,
});

describe("dedupKey", () => {
  it("keys a team view by its team", () => {
    expect(dedupKey(team("t1"))).toBe("team:t1");
  });

  it("keys an open peek by its issue, whatever the team", () => {
    expect(dedupKey(team("t1", "i9"))).toBe("issue:i9");
  });

  it("keys settings alone", () => {
    expect(dedupKey({ kind: "settings" })).toBe("settings");
  });

  it("ignores the layout", () => {
    expect(dedupKey({ ...team("t1"), layout: "board" } as DesktopLocation)).toBe("team:t1");
  });
});

describe("my-day locations", () => {
  const today: DesktopLocation = { kind: "my-day", view: "today" };
  const week: DesktopLocation = { kind: "my-day", view: "this-week" };

  it("deduplicates and roots per view", () => {
    expect(dedupKey(today)).toBe("my-day:today");
    expect(dedupKey(week)).toBe("my-day:this-week");
    expect(rootKey(today)).toBe("my-day:today");
    expect(rootKey(today)).not.toBe(rootKey(team("t1")));
  });

  it("compares by kind and view", () => {
    expect(sameLocation(today, { kind: "my-day", view: "today" })).toBe(true);
    expect(sameLocation(today, week)).toBe(false);
    expect(sameLocation(today, { kind: "settings" })).toBe(false);
    expect(sameLocation(today, team("t1"))).toBe(false);
  });

  it("parses a stored location and drops an unknown view", () => {
    expect(parseLocation({ kind: "my-day", view: "today", extra: 1 })).toEqual(today);
    expect(parseLocation({ kind: "my-day", view: "month" })).toBeNull();
    expect(parseLocation({ kind: "my-day" })).toBeNull();
  });
});

describe("team locations with a view", () => {
  const onView = (view: string, teamId = "t1", peekIssueId: string | null = null) =>
    ({ ...team(teamId, peekIssueId), view }) as DesktopLocation;

  it("deduplicates per view: two views of one team are two tabs", () => {
    expect(dedupKey(onView("active"))).toBe("team:t1:view:active");
    expect(dedupKey(onView("active"))).not.toBe(dedupKey(onView("my-active-work")));
    expect(dedupKey(onView("active"))).not.toBe(dedupKey(team("t1")));
    expect(dedupKey(onView("active"))).not.toBe(dedupKey(onView("active", "t2")));
  });

  it("still keys an open peek by its issue, whatever the view", () => {
    expect(dedupKey(onView("active", "t1", "i9"))).toBe("issue:i9");
  });

  it("keeps the root on the team, so a pinned tab can change view inside it", () => {
    expect(rootKey(onView("active"))).toBe(rootKey(team("t1")));
    expect(rootKey(onView("active"))).toBe(rootKey(onView("mine")));
  });

  it("compares the view", () => {
    expect(sameLocation(onView("a"), onView("a"))).toBe(true);
    expect(sameLocation(onView("a"), onView("b"))).toBe(false);
    expect(sameLocation(onView("a"), team("t1"))).toBe(false);
    expect(sameLocation(team("t1"), team("t1"))).toBe(true);
  });

  it("parses a stored view and rebuilds the location without it when it is not a string", () => {
    const stored = { kind: "team-issues", teamId: "t", layout: "list", peekIssueId: null };
    expect(parseLocation({ ...stored, view: "saved-1" })).toEqual({ ...stored, view: "saved-1" });
    for (const view of [3, null, {}, ["x"], true, ""]) {
      const parsed = parseLocation({ ...stored, view });
      expect(parsed).toEqual(stored);
      expect(parsed).not.toHaveProperty("view");
    }
    expect(parseLocation(stored)).not.toHaveProperty("view");
  });
});

describe("rootKey", () => {
  it("is the team for any peek or layout of it", () => {
    expect(rootKey(team("t1", "i9"))).toBe(
      rootKey({ ...team("t1"), layout: "board" } as DesktopLocation),
    );
    expect(rootKey(team("t1"))).not.toBe(rootKey(team("t2")));
  });

  it("tells settings from a team", () => {
    expect(rootKey({ kind: "settings" })).not.toBe(rootKey(team("t1")));
  });
});

describe("sameLocation", () => {
  it("compares every field", () => {
    expect(sameLocation(team("t1"), team("t1"))).toBe(true);
    expect(sameLocation(team("t1"), team("t1", "i1"))).toBe(false);
    expect(sameLocation(team("t1"), { ...team("t1"), layout: "board" } as DesktopLocation)).toBe(
      false,
    );
    expect(sameLocation({ kind: "settings" }, { kind: "settings" })).toBe(true);
    expect(sameLocation({ kind: "settings" }, team("t1"))).toBe(false);
  });
});

describe("parseLocation", () => {
  it("accepts both kinds and drops unknown fields", () => {
    expect(parseLocation({ kind: "settings", extra: 1 })).toEqual({ kind: "settings" });
    expect(
      parseLocation({ kind: "team-issues", teamId: "t", layout: "board", peekIssueId: null, x: 1 }),
    ).toEqual({
      kind: "team-issues",
      teamId: "t",
      layout: "board",
      peekIssueId: null,
    });
  });

  it.each([
    null,
    "settings",
    {},
    { kind: "doc" },
    { kind: "team-issues", teamId: "", layout: "list", peekIssueId: null },
    { kind: "team-issues", teamId: "t", layout: "grid", peekIssueId: null },
    { kind: "team-issues", teamId: "t", layout: "list", peekIssueId: 3 },
    { kind: "team-issues", teamId: "t", layout: "list" },
  ])("rejects %j", (value) => {
    expect(parseLocation(value)).toBeNull();
  });
});

describe("docs locations", () => {
  const editor = (docId: string | null): DesktopLocation => ({
    kind: "docs",
    docId,
    tab: "editor",
  });
  const table: DesktopLocation = { kind: "docs", docId: null, tab: "table" };

  it("identifies an open doc by the doc, and the other docs places by their tab", () => {
    expect(dedupKey(editor("d1"))).toBe("doc:d1");
    expect(dedupKey(editor(null))).toBe("docs:editor");
    expect(dedupKey(table)).toBe("docs:table");
    expect(rootKey(editor("d1"))).toBe("docs");
    expect(rootKey(table)).toBe("docs");
  });

  it("compares by doc and tab, and never equals another kind", () => {
    expect(sameLocation(editor("d1"), editor("d1"))).toBe(true);
    expect(sameLocation(editor("d1"), editor("d2"))).toBe(false);
    expect(sameLocation(editor("d1"), table)).toBe(false);
    expect(sameLocation(editor("d1"), { kind: "settings" })).toBe(false);
    expect(sameLocation({ kind: "my-day", view: "today" }, editor(null))).toBe(false);
  });

  it("rebuilds a docs location from untrusted JSON and rejects a bad one", () => {
    expect(parseLocation({ kind: "docs", docId: "d1", tab: "editor", extra: 1 })).toEqual(
      editor("d1"),
    );
    expect(parseLocation({ kind: "docs", docId: null, tab: "table" })).toEqual(table);
    expect(parseLocation({ kind: "docs", docId: "d1", tab: "conflicts" })).toBeNull();
    expect(parseLocation({ kind: "docs", docId: "", tab: "editor" })).toBeNull();
    expect(parseLocation({ kind: "docs", docId: 3, tab: "editor" })).toBeNull();
  });

  it("scopes a team's Docs by teamId: a different place, kept through JSON, dropped when bad", () => {
    const team: DesktopLocation = { kind: "docs", docId: null, tab: "editor", teamId: "t1" };
    expect(dedupKey(team)).toBe("docs:t1:editor");
    expect(dedupKey({ ...team, docId: "d1" })).toBe("doc:d1");
    expect(sameLocation(team, editor(null))).toBe(false);
    expect(sameLocation(team, { ...team })).toBe(true);
    expect(parseLocation({ kind: "docs", docId: null, tab: "editor", teamId: "t1" })).toEqual(team);
    expect(parseLocation({ kind: "docs", docId: null, tab: "editor", teamId: 3 })).toEqual(
      editor(null),
    );
    expect(parseLocation({ kind: "docs", docId: null, tab: "editor", teamId: "" })).toEqual(
      editor(null),
    );
  });
});

describe("workspace and team overview locations", () => {
  const workspace: DesktopLocation = { kind: "workspace" };
  const overview = (teamId: string): DesktopLocation => ({ kind: "team", teamId });

  it("keys the overview apart from the team's issues, so a team's two screens are two tabs", () => {
    expect(dedupKey(workspace)).toBe("workspace");
    expect(dedupKey(overview("t1"))).toBe("overview:t1");
    expect(dedupKey(overview("t1"))).not.toBe(dedupKey(team("t1")));
    expect(rootKey(overview("t1"))).not.toBe(rootKey(team("t1")));
  });

  it("compares by kind and team, and never equals another kind", () => {
    expect(sameLocation(workspace, { kind: "workspace" })).toBe(true);
    expect(sameLocation(overview("t1"), overview("t1"))).toBe(true);
    expect(sameLocation(overview("t1"), overview("t2"))).toBe(false);
    expect(sameLocation(overview("t1"), team("t1"))).toBe(false);
    expect(sameLocation(team("t1"), overview("t1"))).toBe(false);
    expect(sameLocation(workspace, { kind: "settings" })).toBe(false);
    expect(sameLocation({ kind: "home" }, workspace)).toBe(false);
  });

  it("rebuilds both from untrusted JSON and rejects an overview without a team", () => {
    expect(parseLocation({ kind: "workspace", extra: 1 })).toEqual(workspace);
    expect(parseLocation({ kind: "team", teamId: "t1", extra: 1 })).toEqual(overview("t1"));
    expect(parseLocation({ kind: "team" })).toBeNull();
    expect(parseLocation({ kind: "team", teamId: "" })).toBeNull();
    expect(parseLocation({ kind: "team", teamId: 4 })).toBeNull();
  });
});

describe("calendar layout", () => {
  const calendar: DesktopLocation = {
    kind: "team-issues",
    teamId: "t1",
    layout: "calendar",
    peekIssueId: null,
  };

  it("survives a round trip through the parser", () => {
    expect(parseLocation(JSON.parse(JSON.stringify(calendar)))).toEqual(calendar);
  });

  it("still keys the team by the team alone", () => {
    expect(dedupKey(calendar)).toBe("team:t1");
  });

  it("rejects an unknown layout", () => {
    expect(parseLocation({ ...calendar, layout: "timeline" })).toBeNull();
  });
});

describe("sprints location", () => {
  const sprints = (teamId: string): DesktopLocation => ({ kind: "sprints", teamId });

  it("keys a team's sprints apart from its issues and overview", () => {
    expect(dedupKey(sprints("t1"))).toBe("sprints:t1");
    expect(rootKey(sprints("t1"))).toBe("sprints:t1");
    expect(dedupKey(sprints("t1"))).not.toBe(dedupKey(team("t1")));
    expect(sameLocation(sprints("t1"), sprints("t1"))).toBe(true);
    expect(sameLocation(sprints("t1"), sprints("t2"))).toBe(false);
    expect(sameLocation(sprints("t1"), team("t1"))).toBe(false);
  });

  it("survives JSON and drops a bad record", () => {
    expect(parseLocation({ kind: "sprints", teamId: "t1", extra: 1 })).toEqual(sprints("t1"));
    expect(parseLocation({ kind: "sprints", teamId: "" })).toBeNull();
    expect(parseLocation({ kind: "sprints", teamId: 3 })).toBeNull();
  });
});

describe("the notes location", () => {
  it("round-trips through parseLocation and keeps one place per note", () => {
    expect(parseLocation({ kind: "notes", noteId: null })).toEqual({ kind: "notes", noteId: null });
    expect(parseLocation({ kind: "notes", noteId: "n1", extra: 1 })).toEqual({
      kind: "notes",
      noteId: "n1",
    });
    expect(parseLocation({ kind: "notes", noteId: "" })).toBeNull();
    expect(parseLocation({ kind: "notes" })).toBeNull();
    expect(dedupKey({ kind: "notes", noteId: null })).toBe("notes");
    expect(dedupKey({ kind: "notes", noteId: "n1" })).toBe("note:n1");
    expect(rootKey({ kind: "notes", noteId: "n1" })).toBe("notes");
    expect(sameLocation({ kind: "notes", noteId: "n1" }, { kind: "notes", noteId: "n1" })).toBe(
      true,
    );
    expect(sameLocation({ kind: "notes", noteId: "n1" }, { kind: "notes", noteId: null })).toBe(
      false,
    );
  });
});

describe("the no-team Issues location", () => {
  const empty: DesktopLocation = { kind: "issues-empty" };

  it("is one place apart from every other kind", () => {
    expect(dedupKey(empty)).toBe("issues-empty");
    expect(rootKey(empty)).toBe("issues-empty");
    expect(sameLocation(empty, { kind: "issues-empty" })).toBe(true);
    expect(sameLocation(empty, { kind: "home" })).toBe(false);
    expect(sameLocation({ kind: "home" }, empty)).toBe(false);
    expect(sameLocation(empty, team("t1"))).toBe(false);
    expect(sameLocation(team("t1"), empty)).toBe(false);
  });

  it("round-trips through parseLocation and drops unknown fields", () => {
    expect(parseLocation({ kind: "issues-empty" })).toEqual(empty);
    expect(parseLocation({ kind: "issues-empty", teamId: "t1", extra: 1 })).toEqual(empty);
  });
});

describe("the calendar location", () => {
  const calendar: DesktopLocation = { kind: "calendar" };

  it("is one place per window, apart from every other kind", () => {
    expect(dedupKey(calendar)).toBe("calendar");
    expect(rootKey(calendar)).toBe("calendar");
    expect(sameLocation(calendar, { kind: "calendar" })).toBe(true);
    expect(sameLocation(calendar, { kind: "home" })).toBe(false);
    expect(sameLocation({ kind: "home" }, calendar)).toBe(false);
    expect(sameLocation(calendar, team("t1"))).toBe(false);
  });

  it("round-trips through parseLocation and drops unknown fields", () => {
    expect(parseLocation({ kind: "calendar" })).toEqual(calendar);
    expect(parseLocation({ kind: "calendar", teamId: "t1", extra: 1 })).toEqual(calendar);
  });
});

describe("the trash location", () => {
  const trash: DesktopLocation = { kind: "trash" };

  it("is one place per window, apart from every other kind", () => {
    expect(dedupKey(trash)).toBe("trash");
    expect(rootKey(trash)).toBe("trash");
    expect(sameLocation(trash, { kind: "trash" })).toBe(true);
    expect(sameLocation(trash, { kind: "calendar" })).toBe(false);
    expect(sameLocation({ kind: "home" }, trash)).toBe(false);
    expect(sameLocation(trash, team("t1"))).toBe(false);
  });

  it("round-trips through parseLocation and drops unknown fields", () => {
    expect(parseLocation({ kind: "trash" })).toEqual(trash);
    expect(parseLocation({ kind: "trash", teamId: "t1", extra: 1 })).toEqual(trash);
  });
});

describe("Home's filter", () => {
  const home = (filter?: "assigned" | "created"): DesktopLocation =>
    filter === undefined ? { kind: "home" } : { kind: "home", filter };

  it("makes each filter its own place, under one pinned root", () => {
    expect(dedupKey(home())).toBe("home");
    expect(dedupKey(home("assigned"))).toBe("home:assigned");
    expect(dedupKey(home("created"))).toBe("home:created");
    expect(rootKey(home("created"))).toBe("home");
    expect(sameLocation(home("assigned"), home("assigned"))).toBe(true);
    expect(sameLocation(home("assigned"), home("created"))).toBe(false);
    expect(sameLocation(home(), home("assigned"))).toBe(false);
  });

  it("loads a saved Home with no filter unchanged, and drops an unknown filter", () => {
    // An envelope saved before the filter existed: `{ kind: "home" }` only.
    expect(parseLocation({ kind: "home" })).toEqual({ kind: "home" });
    expect(parseLocation({ kind: "home", filter: "created" })).toEqual({
      kind: "home",
      filter: "created",
    });
    expect(parseLocation({ kind: "home", filter: "bogus" })).toEqual({ kind: "home" });
  });

  it("keeps the Home open issue and drops an empty or malformed one", () => {
    expect(parseLocation({ kind: "home", peekIssueId: "i1" })).toEqual({
      kind: "home",
      peekIssueId: "i1",
    });
    expect(parseLocation({ kind: "home", filter: "created", peekIssueId: "i1" })).toEqual({
      kind: "home",
      filter: "created",
      peekIssueId: "i1",
    });
    expect(parseLocation({ kind: "home", peekIssueId: "" })).toEqual({ kind: "home" });
    expect(parseLocation({ kind: "home", peekIssueId: 7 })).toEqual({ kind: "home" });
  });

  it("treats a Home with an open issue as a different history entry", () => {
    expect(sameLocation({ kind: "home", peekIssueId: "i1" }, { kind: "home" })).toBe(false);
    expect(
      sameLocation({ kind: "home", peekIssueId: "i1" }, { kind: "home", peekIssueId: "i1" }),
    ).toBe(true);
  });
});

describe("the inbox location", () => {
  const inbox: DesktopLocation = { kind: "inbox" };

  it("is one place per window and apart from every other kind", () => {
    expect(dedupKey(inbox)).toBe("inbox");
    expect(rootKey(inbox)).toBe("inbox");
    expect(sameLocation(inbox, { kind: "inbox" })).toBe(true);
    expect(sameLocation(inbox, { kind: "home" })).toBe(false);
    expect(sameLocation({ kind: "home" }, inbox)).toBe(false);
    expect(sameLocation(inbox, team("t1"))).toBe(false);
  });

  it("round-trips through parseLocation and drops unknown fields", () => {
    expect(parseLocation({ kind: "inbox", extra: 1 })).toEqual(inbox);
    expect(parseLocation({ kind: "inbox", filter: "assigned" })).toEqual(inbox);
  });
});

describe("settings pages", () => {
  const preferences: DesktopLocation = { kind: "settings", page: "preferences" };
  const members: DesktopLocation = { kind: "settings", page: "members" };

  it("is one tab and one root, whatever the page", () => {
    expect(dedupKey(members)).toBe("settings");
    expect(rootKey(members)).toBe("settings");
    expect(rootKey(preferences)).toBe(rootKey(members));
  });

  it("compares the page and the team, a bare location being Preferences", () => {
    expect(sameLocation({ kind: "settings" }, preferences)).toBe(true);
    expect(sameLocation(preferences, members)).toBe(false);
    expect(
      sameLocation(
        { kind: "settings", page: "team-general", teamId: "t1" },
        { kind: "settings", page: "team-general", teamId: "t2" },
      ),
    ).toBe(false);
  });

  it("loads a tab stored before pages existed, and drops what it cannot read, not the tab", () => {
    expect(parseLocation({ kind: "settings" })).toEqual({ kind: "settings" });
    expect(parseLocation(members)).toEqual(members);
    expect(parseLocation({ kind: "settings", page: "nope" })).toEqual({ kind: "settings" });
    expect(parseLocation({ kind: "settings", page: 4 })).toEqual({ kind: "settings" });
    expect(parseLocation({ kind: "settings", page: "members", teamId: "t1" })).toEqual(members);
    expect(parseLocation({ kind: "settings", page: "team-labels", teamId: "t1" })).toEqual({
      kind: "settings",
      page: "team-labels",
      teamId: "t1",
    });
    expect(parseLocation({ kind: "settings", page: "team-labels" })).toEqual({ kind: "settings" });
    expect(parseLocation({ kind: "settings", page: "team-labels", teamId: "" })).toEqual({
      kind: "settings",
    });
  });
});
