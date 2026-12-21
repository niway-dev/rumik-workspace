import { describe, expect, it } from "vitest";
import { newMenuItemsForApp, resolveNewIssueTarget } from "./new-menu";

const teams = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
];

describe("newMenuItemsForApp", () => {
  it("holds Issue, Doc, Note and Record a meeting on the desktop", () => {
    expect(newMenuItemsForApp("desktop").map((item) => item.id)).toEqual([
      "issue",
      "doc",
      "note",
      "record",
    ]);
  });

  it("holds Issue, Doc and Note on the web; recording a meeting lives in the desktop app", () => {
    expect(newMenuItemsForApp("web").map((item) => item.id)).toEqual(["issue", "doc", "note"]);
  });

  it("marks Note and Record private, and Issue and Doc shared", () => {
    expect(newMenuItemsForApp("desktop").map((item) => item.private)).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});

describe("resolveNewIssueTarget", () => {
  it("uses the team on screen", () => {
    expect(resolveNewIssueTarget(teams, "b")).toEqual({ kind: "team", teamId: "b" });
  });

  it("uses the only team of a member with one, with or without context", () => {
    expect(resolveNewIssueTarget([teams[0]!], null)).toEqual({ kind: "team", teamId: "a" });
    expect(resolveNewIssueTarget([teams[0]!], "a")).toEqual({ kind: "team", teamId: "a" });
  });

  it("asks for a team when the member has several and there is no context", () => {
    expect(resolveNewIssueTarget(teams, null)).toEqual({ kind: "choose" });
    expect(resolveNewIssueTarget(teams, undefined)).toEqual({ kind: "choose" });
  });

  it("asks rather than guess when the context team is not one of the member's", () => {
    expect(resolveNewIssueTarget(teams, "gone")).toEqual({ kind: "choose" });
  });

  it("has no target for a member with no teams", () => {
    expect(resolveNewIssueTarget([], null)).toEqual({ kind: "none" });
    expect(resolveNewIssueTarget([], "a")).toEqual({ kind: "none" });
  });
});
