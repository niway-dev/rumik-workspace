import { describe, expect, it } from "vitest";
import { docFolderPath, docKeyNumber, docPathLabel, type DocFolderRow } from "../index";

const folder = (id: string, name: string, parent?: string, scopeKey = "ws"): DocFolderRow => ({
  id,
  scopeKey,
  name,
  sortKey: name.toLowerCase(),
  ...(parent === undefined ? {} : { parentFolderId: parent }),
});

const teams = [{ id: "t1", name: "Engineering" }];
const folders = [
  folder("f1", "Specs", undefined, "team:t1"),
  folder("f2", "Sync", "f1", "team:t1"),
];

describe("docPathLabel", () => {
  it("names the scope of a doc with no folder", () => {
    expect(docPathLabel({ scopeKey: "ws" }, teams, [])).toBe("Workspace");
    expect(docPathLabel({ scopeKey: "user:m1" }, teams, [])).toBe("Private");
    expect(docPathLabel({ scopeKey: "team:t1" }, teams, [])).toBe("Engineering");
  });

  it("calls a doc of a team that is not held shared", () => {
    expect(docPathLabel({ scopeKey: "team:t9" }, teams, folders)).toBe("Shared with me");
  });

  it("adds the folder names from the outermost to the doc's own", () => {
    expect(docPathLabel({ scopeKey: "team:t1", folderId: "f2" }, teams, folders)).toBe(
      "Engineering / Specs / Sync",
    );
  });

  it("treats a folder the replica does not hold as the root", () => {
    expect(docPathLabel({ scopeKey: "ws", folderId: "gone" }, teams, folders)).toBe("Workspace");
  });

  it("stops on folders that contain each other", () => {
    const loop = [folder("a", "A", "b"), folder("b", "B", "a")];
    expect(docPathLabel({ scopeKey: "ws", folderId: "a" }, teams, loop)).toBe("Workspace / B / A");
  });
});

describe("docFolderPath", () => {
  it("walks from the outermost folder to the doc's own", () => {
    expect(docFolderPath({ folderId: "f2" }, folders)).toEqual(["Specs", "Sync"]);
    expect(docFolderPath({}, folders)).toEqual([]);
  });
});

describe("docKeyNumber", () => {
  it("reads every way a member writes a doc key", () => {
    for (const query of ["DOC-3", "doc 3", "doc3", "#3", "3", " doc-3 "]) {
      expect(docKeyNumber(query)).toBe(3);
    }
  });

  it("is nothing for a title query", () => {
    for (const query of ["", "doc", "sync 3", "DOC-3a"]) {
      expect(docKeyNumber(query)).toBeUndefined();
    }
  });
});
