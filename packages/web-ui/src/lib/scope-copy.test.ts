import { describe, expect, it } from "vitest";
import { describeDocAudience, scopeCopy, scopeKindOf } from "./scope-copy";

describe("scopeCopy", () => {
  it("names the four places and says who sees each", () => {
    expect(Object.keys(scopeCopy).sort()).toEqual(["grant", "private", "team", "ws"]);
    for (const entry of Object.values(scopeCopy)) {
      expect(entry.name).not.toBe("");
      expect(entry.meaning).not.toBe("");
      expect(entry.whoSees()).not.toBe("");
    }
  });

  it("puts the workspace and team names into the sentence", () => {
    expect(scopeCopy.ws.whoSees({ workspaceName: "Niway" })).toBe(
      "Everyone in Niway reads and writes. Folders: admins.",
    );
    expect(scopeCopy.team.whoSees({ teamName: "Core" })).toContain("Core's issues and docs");
    expect(scopeCopy.private.whoSees()).toBe("Only you. Not even admins.");
  });

  it("maps a scope key to its kind", () => {
    expect(scopeKindOf("ws")).toBe("ws");
    expect(scopeKindOf("team:abc")).toBe("team");
    expect(scopeKindOf("user:abc")).toBe("private");
    expect(scopeKindOf("nope")).toBeNull();
  });
});

describe("describeDocAudience", () => {
  const base = { workspaceName: "Niway", team: null, sharedWith: [] };

  it("words the workspace and Private audiences", () => {
    expect(describeDocAudience({ ...base, kind: "workspace" }).line).toBe("Everyone in Niway");
    expect(describeDocAudience({ ...base, kind: "private" }).line).toBe("Only you");
  });

  it("words a team audience with its grants", () => {
    const team = { key: "CORE", memberCount: 4 };
    expect(describeDocAudience({ ...base, kind: "team", team }).parts).toEqual([
      "Members of CORE (4)",
      "admins can read",
    ]);
    expect(
      describeDocAudience({
        ...base,
        kind: "team",
        team,
        sharedWith: [
          { teamKey: "WEB", role: "view" },
          { teamKey: "OPS", role: "edit" },
        ],
      }).line,
    ).toBe("Members of CORE (4) · admins can read · shared with WEB (view), OPS (edit)");
  });
});
