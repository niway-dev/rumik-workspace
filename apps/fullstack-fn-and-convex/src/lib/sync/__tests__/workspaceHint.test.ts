import { describe, expect, it } from "vitest";
import { memoryStorage } from "./webSqliteWorld";
import {
  clearWorkspaceHints,
  forgetWorkspace,
  readWorkspaceHint,
  rememberWorkspaces,
  workspaceHintKey,
} from "../workspace-hint";

const URL = "https://x.convex.cloud";

describe("workspace hints", () => {
  it("returns what the last live answer listed, per member", () => {
    const storage = memoryStorage();
    rememberWorkspaces(storage, URL, "u1", [
      { slug: "acme", workspaceId: "w1" },
      { slug: "beta", workspaceId: "w2" },
    ]);
    expect(readWorkspaceHint(storage, URL, "u1", "acme")).toBe("w1");
    expect(readWorkspaceHint(storage, URL, "u1", "gone")).toBeNull();
    expect(readWorkspaceHint(storage, URL, "u2", "acme")).toBeNull();
  });

  it("replaces the whole map on every live answer, so a removed workspace stops painting", () => {
    const storage = memoryStorage();
    rememberWorkspaces(storage, URL, "u1", [{ slug: "acme", workspaceId: "w1" }]);
    rememberWorkspaces(storage, URL, "u1", [{ slug: "beta", workspaceId: "w2" }]);
    expect(readWorkspaceHint(storage, URL, "u1", "acme")).toBeNull();
    expect(readWorkspaceHint(storage, URL, "u1", "beta")).toBe("w2");
  });

  it("returns the workspace ids the previous answer held that the new one drops", () => {
    const storage = memoryStorage();
    expect(rememberWorkspaces(storage, URL, "u1", [{ slug: "acme", workspaceId: "w1" }])).toEqual(
      [],
    );
    const removed = rememberWorkspaces(storage, URL, "u1", [
      { slug: "beta", workspaceId: "w2" },
      { slug: "acme", workspaceId: "w1" },
    ]);
    expect(removed).toEqual([]);
    expect(rememberWorkspaces(storage, URL, "u1", [{ slug: "beta", workspaceId: "w2" }])).toEqual([
      "w1",
    ]);
    // Another member's hints are never reported, and an empty answer removes everything.
    rememberWorkspaces(storage, URL, "u2", [{ slug: "acme", workspaceId: "w9" }]);
    expect(rememberWorkspaces(storage, URL, "u1", [])).toEqual(["w2"]);
  });

  it("reports a workspace whose slug was renamed as kept, not removed", () => {
    const storage = memoryStorage();
    rememberWorkspaces(storage, URL, "u1", [{ slug: "acme", workspaceId: "w1" }]);
    expect(rememberWorkspaces(storage, URL, "u1", [{ slug: "acme-2", workspaceId: "w1" }])).toEqual(
      [],
    );
  });

  it("forgets one workspace by id and keeps the others", () => {
    const storage = memoryStorage();
    rememberWorkspaces(storage, URL, "u1", [
      { slug: "acme", workspaceId: "w1" },
      { slug: "beta", workspaceId: "w2" },
    ]);
    forgetWorkspace(storage, URL, "u1", "w1");
    expect(readWorkspaceHint(storage, URL, "u1", "acme")).toBeNull();
    expect(readWorkspaceHint(storage, URL, "u1", "beta")).toBe("w2");
  });

  it("clears the member's key on sign-out", () => {
    const storage = memoryStorage();
    rememberWorkspaces(storage, URL, "u1", [{ slug: "acme", workspaceId: "w1" }]);
    clearWorkspaceHints(storage, URL, "u1");
    expect(storage.getItem(workspaceHintKey(URL, "u1"))).toBeNull();
  });

  it("ignores a corrupt value and a storage that throws", () => {
    const storage = memoryStorage();
    storage.setItem(workspaceHintKey(URL, "u1"), "{not json");
    expect(readWorkspaceHint(storage, URL, "u1", "acme")).toBeNull();
    storage.setItem(workspaceHintKey(URL, "u1"), JSON.stringify(["x"]));
    expect(readWorkspaceHint(storage, URL, "u1", "acme")).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readWorkspaceHint(broken, URL, "u1", "acme")).toBeNull();
    expect(() => rememberWorkspaces(broken, URL, "u1", [])).not.toThrow();
  });
});
