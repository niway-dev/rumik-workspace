import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import {
  issueActionsDisabledReason,
  issueDeleteDisabledReason,
  issuePropertiesDisabledReason,
  moveTargetsOf,
} from "./issue-actions";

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
      "Archive and move are live changes. Turn off My drafts first.",
    );
    expect(issueActionsDisabledReason({ ...free, unsynced: true })).toBe(
      "This issue is still syncing.",
    );
  });
});

describe("issuePropertiesDisabledReason", () => {
  const free = { readOnly: false, unsynced: false, draftCreate: false };

  it("is null when the issue can be edited", () => {
    expect(issuePropertiesDisabledReason(free)).toBeNull();
  });

  it("names the read-only team first, then the draft create, then an unsynced issue in Draft mode", () => {
    expect(
      issuePropertiesDisabledReason({ readOnly: true, unsynced: true, draftCreate: true }),
    ).toBe("You are not in this team.");
    expect(issuePropertiesDisabledReason({ ...free, draftCreate: true, unsynced: true })).toBe(
      "This card is only in your private draft. Publish the draft to edit it.",
    );
    expect(issuePropertiesDisabledReason({ ...free, unsynced: true })).toBeNull();
    expect(issuePropertiesDisabledReason({ ...free, unsynced: true, draftMode: true })).toBe(
      "This issue is still syncing.",
    );
  });

  it("refuses a missing row that is not a draft as still syncing", () => {
    expect(issuePropertiesDisabledReason({ ...free, missing: true })).toBe(
      "This issue is still syncing.",
    );
  });
});

describe("issueDeleteDisabledReason", () => {
  it("keeps Delete off in Draft mode with its own reason", () => {
    expect(issueDeleteDisabledReason({ readOnly: false, draftMode: true, unsynced: false })).toBe(
      "Delete is not part of a draft. Turn off My drafts first.",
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
