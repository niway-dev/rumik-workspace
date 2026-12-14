import { describe, expect, it } from "vitest";
import {
  mirrorFileName,
  mirrorPathOf,
  mirrorScopeDir,
  mirrorSegment,
  mirrorTeamHintPath,
} from "../index";

const TEAM = "0192f3a4-0000-7000-8000-000000000001";

const doc = (over: Partial<Parameters<typeof mirrorPathOf>[0]> = {}) => ({
  number: 7,
  title: "Launch plan",
  scopeKey: "ws",
  ...over,
});

describe("mirrorScopeDir", () => {
  it("keys a team by its immutable id, never by its key", () => {
    expect(mirrorScopeDir(`team:${TEAM}`)).toEqual({
      dir: `teams/${TEAM}`,
      kind: "team",
      teamId: TEAM,
    });
  });

  it("maps the workspace and a member's drafts", () => {
    expect(mirrorScopeDir("ws")?.dir).toBe("workspace");
    expect(mirrorScopeDir("user:anything")?.dir).toBe("drafts");
  });

  it("refuses a scope it does not hold and a team id that is not a UUID", () => {
    expect(mirrorScopeDir("shared")).toBeNull();
    expect(mirrorScopeDir("team:../etc")).toBeNull();
    expect(mirrorTeamHintPath("../etc")).toBeNull();
    expect(mirrorTeamHintPath(TEAM)).toBe(`teams/${TEAM}/.team-name`);
  });
});

describe("mirrorSegment", () => {
  it("replaces separators, traversal and reserved characters", () => {
    expect(mirrorSegment("../../etc/passwd", "x")).toBe("etc-passwd");
    expect(mirrorSegment('a:b*c?"d<e>f|g', "x")).toBe("a-b-c-d-e-f-g");
    expect(mirrorSegment("..", "x")).toBe("x");
    // A Windows device name, with or without an extension, is not a usable folder name there.
    expect(mirrorSegment("CON:", "x")).toBe("_CON");
    expect(mirrorSegment("nul.txt", "x")).toBe("_nul.txt");
    expect(mirrorSegment("nul .txt", "x")).toBe("_nul .txt");
    expect(mirrorSegment("COM1", "x")).toBe("_COM1");
    expect(mirrorSegment("Console", "x")).toBe("Console");
    expect(mirrorSegment("COM0", "x")).toBe("COM0");
    expect(mirrorSegment("   ", "x")).toBe("x");
  });

  it("stays within 80 bytes when it has to prefix a device name", () => {
    const out = mirrorSegment(`nul.${"é".repeat(60)}`, "x");
    expect(out.startsWith("_nul.")).toBe(true);
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(80);
  });

  it("normalizes to NFC and trims trailing dots and spaces", () => {
    expect(mirrorSegment("Café notes. ", "x")).toBe("Café notes");
  });

  it("cuts a long name at 80 bytes without splitting a character", () => {
    const out = mirrorSegment("é".repeat(100), "x");
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(80);
    expect(out).toBe("é".repeat(40));
  });
});

describe("mirrorFileName", () => {
  it("is the doc key and the slug", () => {
    expect(mirrorFileName({ number: 12, title: "Whatever", slug: "launch-plan" })).toBe(
      "DOC-12-launch-plan.md",
    );
  });

  it("falls back to the title, then to the key alone", () => {
    expect(mirrorFileName({ number: 3, title: "Plan B" })).toBe("DOC-3-Plan B.md");
    expect(mirrorFileName({ number: 3, title: "///" })).toBe("DOC-3.md");
  });
});

describe("mirrorPathOf", () => {
  const folders = [
    { id: "a", name: "Specs", parentFolderId: undefined },
    { id: "b", name: "2026/Q4", parentFolderId: "a" },
    { id: "gone", name: "Old", parentFolderId: undefined, archivedAt: 1 },
  ];

  it("places a doc under its folder chain", () => {
    expect(mirrorPathOf(doc({ folderId: "b", slug: "launch" }), folders)).toBe(
      "workspace/Specs/2026-Q4/DOC-7-launch.md",
    );
  });

  it("puts a doc whose folder is archived or unknown at the scope root", () => {
    expect(mirrorPathOf(doc({ folderId: "gone" }), folders)).toBe("workspace/DOC-7-Launch plan.md");
    expect(mirrorPathOf(doc({ folderId: "nope" }), folders)).toBe("workspace/DOC-7-Launch plan.md");
  });

  it("survives a folder cycle", () => {
    const loop = [
      { id: "x", name: "X", parentFolderId: "y" },
      { id: "y", name: "Y", parentFolderId: "x" },
    ];
    expect(mirrorPathOf(doc({ folderId: "x" }), loop)).toBe("workspace/Y/X/DOC-7-Launch plan.md");
  });

  it("returns null for a scope the mirror does not hold", () => {
    expect(mirrorPathOf(doc({ scopeKey: "shared" }), folders)).toBeNull();
  });

  it("is stable when a team is renamed: only the id is in the path", () => {
    expect(mirrorPathOf(doc({ scopeKey: `team:${TEAM}` }), [])).toBe(
      `teams/${TEAM}/DOC-7-Launch plan.md`,
    );
  });
});
