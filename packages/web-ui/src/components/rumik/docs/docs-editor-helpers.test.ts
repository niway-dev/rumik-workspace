import { describe, expect, it } from "vitest";
import { buildDocumentLinkInput, docScopeLabel } from "./docs-editor-helpers";

describe("docScopeLabel", () => {
  it("labels workspace and private scopes regardless of explorer state", () => {
    expect(docScopeLabel("ws", { state: "syncing" })).toBe("Workspace");
    expect(docScopeLabel("user:m1", { state: "syncing" })).toBe("Private");
  });

  it("resolves team names from teams, then teamNames, then Team fallback", () => {
    const explorer = {
      state: "ready" as const,
      teams: [{ id: "t1", name: "Core" }],
      teamNames: { t1: "Core", t2: "Design" },
    };
    expect(docScopeLabel("team:t1", explorer)).toBe("Core");
    expect(docScopeLabel("team:t2", explorer)).toBe("Design");
    expect(docScopeLabel("team:t3", explorer)).toBe("Team");
    expect(docScopeLabel("team:t1", { state: "syncing" })).toBe("Team");
  });
});

describe("buildDocumentLinkInput", () => {
  it("returns empty collections while syncing and preserves optional folderId", () => {
    const input = buildDocumentLinkInput(
      { id: "d1", scopeKey: "ws", folderId: "f1" },
      { state: "syncing" },
    );
    expect(input.source).toEqual({ docId: "d1", scopeKey: "ws", folderId: "f1" });
    expect(input.docs).toEqual([]);
    expect(input.folders).toEqual([]);
    expect(input.grants).toEqual([]);
    expect(input.teamIds).toEqual([]);
    expect(input.teamNames).toEqual({});
    expect(input.scopeLabel("team:t1")).toBe("Team");
  });

  it("maps explorer data and derives grantee teamIds and scope labels when ready", () => {
    const input = buildDocumentLinkInput(
      { id: "d1", scopeKey: "team:t1" },
      {
        state: "ready",
        docs: [{ id: "d1", number: 1, scopeKey: "team:t1", title: "Spec" }],
        folders: [{ id: "f1", scopeKey: "team:t1", name: "Specs" }],
        grants: [
          {
            docId: "d2",
            sourceTeamId: "t2",
            granteeTeamId: "t1",
            docNumber: 2,
            docTitle: "Shared",
          },
        ],
        teams: [{ id: "t1", name: "Core" }],
        teamNames: { t1: "Core", t2: "Design" },
      },
    );
    expect(input.source).toEqual({ docId: "d1", scopeKey: "team:t1" });
    expect("folderId" in input.source).toBe(false);
    expect(input.teamIds).toEqual(["t1"]);
    expect(input.scopeLabel("ws")).toBe("Workspace");
    expect(input.scopeLabel("user:m1")).toBe("Private");
    expect(input.scopeLabel("team:t2")).toBe("Design");
  });
});
