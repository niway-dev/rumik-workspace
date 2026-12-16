import { describe, expect, it } from "vitest";
import { buildImportDestinations, type ExplorerSection } from "../explorer";

const doc = (id: string, label: string) => ({
  kind: "doc" as const,
  id,
  label,
  key: `DOC-${id}`,
  status: "draft",
});

const sections: ExplorerSection[] = [
  { kind: "workspace", title: "WORKSPACE", scopeKey: "ws", nodes: [doc("w", "Handbook")] },
  {
    kind: "team",
    title: "DEV",
    scopeKey: "team:dev",
    nodes: [
      {
        kind: "folder",
        id: "f1",
        label: "Specs",
        children: [
          { kind: "folder", id: "f2", label: "Draft", children: [doc("a", "Roadmap")] },
          doc("b", "Plan"),
        ],
      },
      doc("c", "Top"),
    ],
  },
  {
    kind: "shared",
    title: "SHARED WITH DEV",
    scopeKey: "team:dev",
    nodes: [
      {
        kind: "shared",
        id: "s",
        label: "Shared doc",
        key: "DOC-9",
        status: "published",
        number: 9,
        role: "view",
        sourceLabel: "Ops (shared)",
      },
    ],
  },
  { kind: "drafts", title: "MY DRAFTS", scopeKey: "user:me", nodes: [doc("d", "Scratch")] },
];

describe("buildImportDestinations", () => {
  it("puts private drafts first, then the workspace and each team; never shared sections", () => {
    const result = buildImportDestinations(sections);
    expect(result.map((item) => [item.scopeKey, item.kind, item.label])).toEqual([
      ["user:me", "drafts", "Drafts"],
      ["ws", "workspace", "Workspace"],
      ["team:dev", "team", "DEV"],
    ]);
  });

  it("names a team by its name when the teams are given", () => {
    const named = buildImportDestinations(sections, [{ id: "dev", name: "Dev" }]);
    expect(named[2]!.label).toBe("Dev");
  });

  it("lists a team's folders by path and its document titles at any depth", () => {
    const team = buildImportDestinations(sections)[2]!;
    expect(team.folders).toEqual([
      { id: "f1", label: "Specs" },
      { id: "f2", label: "Specs / Draft" },
    ]);
    expect(team.existingTitles.sort()).toEqual(["Plan", "Roadmap", "Top"]);
  });

  it("returns the drafts destination even with no draft section content", () => {
    const only = buildImportDestinations([
      { kind: "drafts", title: "MY DRAFTS", scopeKey: "user:x", nodes: [] },
    ]);
    expect(only).toEqual([
      { scopeKey: "user:x", kind: "drafts", label: "Drafts", folders: [], existingTitles: [] },
    ]);
  });
});
