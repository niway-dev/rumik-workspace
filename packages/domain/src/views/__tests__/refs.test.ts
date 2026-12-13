import { describe, expect, it } from "vitest";
import {
  PRESET_IDS,
  defaultViewRefSchema,
  isRefReadable,
  pinRefSchema,
  visibleRefs,
} from "../refs";
import type { PinRef, ReadableScopes } from "../refs";

const readable = (overrides: Partial<ReadableScopes> = {}): ReadableScopes => ({
  viewIds: new Set(["v1", "v2"]),
  warmTeamIds: new Set(["t1"]),
  isAdminOnWeb: false,
  ...overrides,
});

describe("ref schemas", () => {
  it("lists the closed preset ids", () => {
    expect(PRESET_IDS).toEqual([
      "all-issues",
      "active",
      "needs-attention",
      "agent-leases",
      "my-active-work",
      "today",
      "this-week",
    ]);
  });

  it("accepts the three pin kinds", () => {
    expect(pinRefSchema.safeParse({ kind: "view", id: "v1" }).success).toBe(true);
    expect(pinRefSchema.safeParse({ kind: "team", teamId: "t1" }).success).toBe(true);
    expect(pinRefSchema.safeParse({ kind: "preset", id: "active", teamId: "t1" }).success).toBe(
      true,
    );
    expect(pinRefSchema.safeParse({ kind: "preset", id: "today" }).success).toBe(true);
  });

  it("requires a teamId on team presets and forbids it on personal presets", () => {
    for (const id of ["all-issues", "active", "needs-attention", "agent-leases"]) {
      expect(pinRefSchema.safeParse({ kind: "preset", id }).success).toBe(false);
      expect(pinRefSchema.safeParse({ kind: "preset", id, teamId: "t1" }).success).toBe(true);
    }
    for (const id of ["my-active-work", "today", "this-week"]) {
      expect(pinRefSchema.safeParse({ kind: "preset", id }).success).toBe(true);
      expect(pinRefSchema.safeParse({ kind: "preset", id, teamId: "t1" }).success).toBe(false);
    }
  });

  it("rejects an unknown preset id, an unknown kind and extra keys", () => {
    expect(pinRefSchema.safeParse({ kind: "preset", id: "nope" }).success).toBe(false);
    expect(pinRefSchema.safeParse({ kind: "folder", id: "x" }).success).toBe(false);
    expect(pinRefSchema.safeParse({ kind: "view", id: "v1", extra: 1 }).success).toBe(false);
    expect(pinRefSchema.safeParse({ kind: "view", id: "" }).success).toBe(false);
  });

  it("defaultViewRefSchema excludes the team kind", () => {
    expect(defaultViewRefSchema.safeParse({ kind: "view", id: "v1" }).success).toBe(true);
    expect(defaultViewRefSchema.safeParse({ kind: "preset", id: "today" }).success).toBe(true);
    expect(defaultViewRefSchema.safeParse({ kind: "team", teamId: "t1" }).success).toBe(false);
  });
});

describe("isRefReadable", () => {
  it("a view ref needs its row present", () => {
    expect(isRefReadable({ kind: "view", id: "v1" }, readable())).toBe(true);
    expect(isRefReadable({ kind: "view", id: "gone" }, readable())).toBe(false);
  });

  it("a team ref and a team preset need a warm team", () => {
    expect(isRefReadable({ kind: "team", teamId: "t1" }, readable())).toBe(true);
    expect(isRefReadable({ kind: "team", teamId: "t2" }, readable())).toBe(false);
    expect(isRefReadable({ kind: "preset", id: "active", teamId: "t1" }, readable())).toBe(true);
    expect(isRefReadable({ kind: "preset", id: "active", teamId: "t2" }, readable())).toBe(false);
  });

  it("a personal preset is always readable", () => {
    expect(
      isRefReadable(
        { kind: "preset", id: "today" },
        readable({ viewIds: new Set(), warmTeamIds: new Set() }),
      ),
    ).toBe(true);
  });

  it("a team that is only a row in the ws scope is not warm, so not readable", () => {
    // The ws scope may hold the team row; only warmTeamIds is proof of readability.
    const wsOnlyTeam = readable({ warmTeamIds: new Set() });
    expect(isRefReadable({ kind: "team", teamId: "t1" }, wsOnlyTeam)).toBe(false);
  });

  it("isAdminOnWeb makes any team ref readable but not a missing view", () => {
    const admin = readable({ warmTeamIds: new Set(), isAdminOnWeb: true });
    expect(isRefReadable({ kind: "team", teamId: "t9" }, admin)).toBe(true);
    expect(isRefReadable({ kind: "preset", id: "all-issues", teamId: "t9" }, admin)).toBe(true);
    expect(isRefReadable({ kind: "view", id: "gone" }, admin)).toBe(false);
  });
});

describe("visibleRefs", () => {
  it("keeps readable refs in order and does not mutate the input", () => {
    const refs: PinRef[] = [
      { kind: "team", teamId: "t2" },
      { kind: "view", id: "v2" },
      { kind: "view", id: "gone" },
      { kind: "preset", id: "today" },
      { kind: "team", teamId: "t1" },
      { kind: "view", id: "v1" },
    ];
    const snapshot = structuredClone(refs);

    expect(visibleRefs(refs, readable())).toEqual([
      { kind: "view", id: "v2" },
      { kind: "preset", id: "today" },
      { kind: "team", teamId: "t1" },
      { kind: "view", id: "v1" },
    ]);
    expect(refs).toEqual(snapshot);
  });
});
