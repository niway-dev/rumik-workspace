import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { issueActionsDisabledReason, moveTargetsOf } from "./issue-actions";

const team = (id: string, key: string, extra: Record<string, unknown> = {}): LocalRow => ({
  table: "teams",
  id,
  scopeKey: "ws",
  rev: 1,
  data: { id, name: `Team ${key}`, key, ...extra },
});

describe("issueActionsDisabledReason", () => {
  const free = { readOnly: false, draftMode: false, unsynced: false };

  it("is null when the member can archive and move", () => {
    expect(issueActionsDisabledReason(free)).toBeNull();
  });

  it("names the team membership first, then Draft mode, then syncing", () => {
    expect(issueActionsDisabledReason({ ...free, readOnly: true, draftMode: true })).toBe(
      "You are not in this team.",
    );
    expect(issueActionsDisabledReason({ ...free, draftMode: true, unsynced: true })).toBe(
      "Archive and move are live changes. Turn Draft mode off first.",
    );
    expect(issueActionsDisabledReason({ ...free, unsynced: true })).toBe(
      "This issue is still syncing.",
    );
  });
});

describe("moveTargetsOf", () => {
  const teams = [
    team("t3", "ZED"),
    team("t1", "ALP"),
    team("t2", "BET"),
    team("t4", "OFF"),
    team("t5", "OLD", { archivedAt: 5 }),
  ];

  it("lists the other warm teams sorted by key", () => {
    const warm = ["ws", "team:t1", "team:t2", "team:t3", "team:t5"];
    expect(moveTargetsOf(teams, warm, "t2")).toEqual([
      { id: "t1", name: "Team ALP", key: "ALP" },
      { id: "t3", name: "Team ZED", key: "ZED" },
    ]);
  });

  it("is empty while the replica has not answered", () => {
    expect(moveTargetsOf(undefined, ["team:t1"], "t2")).toEqual([]);
    expect(moveTargetsOf(teams, undefined, "t2")).toEqual([]);
  });
});
