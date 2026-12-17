import { describe, expect, it } from "vitest";
import { docsBreadcrumb, locateDoc } from "./docs-explorer-model";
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
