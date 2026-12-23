import { describe, expect, it } from "vitest";
import {
  arrangeExplorerSections,
  docsBreadcrumb,
  emptyScopesLine,
  locateDoc,
} from "./docs-explorer-model";
import type { DocsExplorerSectionView } from "./docs-explorer-sidebar";

const sections: DocsExplorerSectionView[] = [
  {
    kind: "team",
    title: "RMK",
    scopeKey: "team:t",
    nodes: [
      {
        kind: "folder",
        id: "f1",
        label: "Dev",
        children: [
          {
            kind: "folder",
            id: "f2",
            label: "Specs",
            children: [
              { kind: "doc", id: "d1", label: "Tiered sync", key: "DOC-11", status: "draft" },
            ],
          },
        ],
      },
      { kind: "doc", id: "d2", label: "Root", key: "DOC-2", status: "draft" },
    ],
  },
];

describe("locateDoc", () => {
  it("finds a doc's key and the folders above it, outermost first", () => {
    expect(locateDoc(sections, "d1")).toEqual({ key: "DOC-11", folders: ["Dev", "Specs"] });
    expect(locateDoc(sections, "d2")).toEqual({ key: "DOC-2", folders: [] });
    expect(locateDoc(sections, "missing")).toBeNull();
  });
});

describe("docsBreadcrumb", () => {
  it("is team / Docs / folders / key for a doc", () => {
    expect(docsBreadcrumb({ root: "RMK", tab: "editor", doc: locateDoc(sections, "d1") })).toEqual([
      "RMK",
      "Docs",
      "Dev",
      "Specs",
      "DOC-11",
    ]);
  });

  it("stops at Docs while no doc is open, and names the table", () => {
    expect(docsBreadcrumb({ root: "Workspace", tab: "editor", doc: null })).toEqual([
      "Workspace",
      "Docs",
    ]);
    expect(docsBreadcrumb({ root: "Workspace", tab: "table", doc: null })).toEqual([
      "Workspace",
      "Docs",
      "Knowledge bank",
    ]);
  });

  it("ends with the open doc's label when the explorer does not list it", () => {
    expect(
      docsBreadcrumb({ root: "RMK", tab: "editor", doc: null, openDocLabel: "Untitled" }),
    ).toEqual(["RMK", "Docs", "Untitled"]);
  });
});

const shared = (
  id: string,
  label: string,
  role: "view" | "edit" = "view",
): DocsExplorerSectionView["nodes"][number] => ({
  kind: "shared",
  id,
  label,
  key: `DOC-${id}`,
  status: "published",
  role,
  sourceLabel: "Ops (shared)",
});

describe("arrangeExplorerSections", () => {
  const input: DocsExplorerSectionView[] = [
    { kind: "workspace", title: "WORKSPACE", scopeKey: "ws", nodes: [] },
    { kind: "team", title: "WEB", teamName: "Web", scopeKey: "team:T", nodes: [] },
    { kind: "team", title: "API", teamName: "Api", scopeKey: "team:U", nodes: [] },
    {
      kind: "shared",
      title: "SHARED WITH WEB",
      teamName: "Web",
      scopeKey: "team:T",
      nodes: [shared("2", "Zulu"), shared("1", "Policy", "view")],
    },
    {
      kind: "shared",
      title: "SHARED WITH API",
      teamName: "Api",
      scopeKey: "team:U",
      nodes: [shared("1", "Policy", "edit"), shared("3", "Able")],
    },
    { kind: "drafts", title: "PRIVATE", scopeKey: "user:M", nodes: [] },
  ];

  it("lists Private first, then each team, the Workspace and Shared with me, with their captions", () => {
    expect(
      arrangeExplorerSections(input).map((group) => [group.id, group.caption, group.name]),
    ).toEqual([
      ["private", "Private · only you", "Private"],
      ["team:T", "Web", "Web"],
      ["team:U", "Api", "Api"],
      ["workspace", "Workspace", "Workspace"],
      ["shared", "Shared with me", "Shared with me"],
    ]);
  });

  it("joins the shared sections into one, by name, keeping the stronger role of a doc", () => {
    const group = arrangeExplorerSections(input).find((entry) => entry.id === "shared");
    expect(group?.nodes.map((node) => node.label)).toEqual(["Able", "Policy", "Zulu"]);
    expect(group?.nodes[1]).toMatchObject({ role: "edit" });
    expect(group?.tip).toBe("Shared with Web and Api by other teams");
  });

  it("has no Shared with me without a team to share with", () => {
    expect(
      arrangeExplorerSections(input.filter((section) => section.kind !== "shared")).map(
        (group) => group.id,
      ),
    ).not.toContain("shared");
  });
});

describe("emptyScopesLine", () => {
  it("speaks of one name in the singular and of several in the plural", () => {
    expect(emptyScopesLine(["Workspace"])).toEqual({
      join: [""],
      tail: " is empty. It shows up when it has something.",
    });
    expect(emptyScopesLine(["Web", "Workspace"])).toEqual({
      join: ["", " and "],
      tail: " are empty. They show up when they have something.",
    });
    expect(emptyScopesLine(["Web", "Workspace", "Shared with me"])).toEqual({
      join: ["", ", ", " and "],
      tail: " are empty. They show up when they have something.",
    });
  });
});
